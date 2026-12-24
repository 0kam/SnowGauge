/*
 * mcumgr / SMP over BLE (spec section 12.2, layer 1).
 *
 * Standard groups and a read-only SnowGauge group, usable from the nRF Connect Device Manager app:
 *   fs mgmt : download the record files (/lfs1/rec_*.bin)
 *   os mgmt : echo (liveness), datetime get/set (clock sync), reset
 *
 * The datetime commands talk to the `rtc` alias (rtc-emul). The hooks below
 * keep it in step with the uptime-based application clock (timekeeping.c):
 * on SET the application clock is set from the incoming value and marked
 * SYNCED; before GET the emulated RTC is refreshed from the application
 * clock so the phone reads the accurate value.
 */

#include <zephyr/kernel.h>
#include <zephyr/device.h>
#include <zephyr/drivers/rtc.h>
#include <zephyr/sys/timeutil.h>
#include <zephyr/mgmt/mcumgr/mgmt/callbacks.h>
#include <zephyr/mgmt/mcumgr/grp/os_mgmt/os_mgmt_callbacks.h>
#include <zephyr/logging/log.h>

#include "timekeeping.h"
#include "config.h"
#include "diag.h"
#include "sensor_rail.h"
#include <zephyr/mgmt/mcumgr/grp/settings_mgmt/settings_mgmt_callbacks.h>
#include "storage.h"
#include <zephyr/mgmt/mcumgr/mgmt/mgmt.h>
#include <zephyr/mgmt/mcumgr/smp/smp.h>
#include <zephyr/mgmt/mcumgr/mgmt/handlers.h>
#include <zcbor_common.h>
#include <zcbor_decode.h>
#include <zcbor_encode.h>
#include <mgmt/mcumgr/util/zcbor_bulk.h>
#include <limits.h>
#include <zephyr/mgmt/mcumgr/grp/fs_mgmt/fs_mgmt_callbacks.h>
#include <string.h>

LOG_MODULE_REGISTER(smp_mgmt, CONFIG_LOG_DEFAULT_LEVEL);

static enum mgmt_cb_return datetime_cb(uint32_t event, enum mgmt_cb_return prev_status,
				       int32_t *rc, uint16_t *group, bool *abort_more,
				       void *data, size_t data_size)
{
	ARG_UNUSED(prev_status);
	ARG_UNUSED(rc);
	ARG_UNUSED(group);
	ARG_UNUSED(abort_more);

	if (event == MGMT_EVT_OP_OS_MGMT_DATETIME_SET && data_size == sizeof(struct rtc_time)) {
		struct rtc_time *t = data;
		uint32_t epoch = (uint32_t)timeutil_timegm(rtc_time_to_tm(t));
		char ts[24];

		int ret = time_set(epoch, true);

		time_format(epoch, ts, sizeof(ts));
		if (ret) {
			LOG_WRN("clock set over SMP rejected (%s): %d", ts, ret);
			*rc = MGMT_ERR_EINVAL;
			return MGMT_CB_ERROR_RC;
		}
		LOG_INF("clock set over SMP: %s", ts);
	} else if (event == MGMT_EVT_OP_OS_MGMT_DATETIME_GET) {
		/* Copy the accurate clock into rtc-emul right before it is read. */
		(void)time_refresh_rtc();
	}
	return MGMT_CB_OK;
}

/* Site metadata is the only file that a field client needs to modify. */
static enum mgmt_cb_return fs_access_cb(uint32_t event, enum mgmt_cb_return prev_status,
					int32_t *rc, uint16_t *group, bool *abort_more,
					void *data, size_t data_size)
{
	ARG_UNUSED(prev_status);
	ARG_UNUSED(rc);
	ARG_UNUSED(group);
	ARG_UNUSED(abort_more);
	if (event == MGMT_EVT_OP_FS_MGMT_FILE_ACCESS &&
	    data_size == sizeof(struct fs_mgmt_file_access)) {
		const struct fs_mgmt_file_access *a = data;

		if (!a->filename || strncmp(a->filename, "/lfs1/", 6) ||
		    strchr(a->filename + 6, '/') ||
		    (a->access == FS_MGMT_FILE_ACCESS_WRITE &&
		     strcmp(a->filename, "/lfs1/site.json"))) {
			*rc = MGMT_ERR_EACCESSDENIED;
			return MGMT_CB_ERROR_RC;
		}
	}
	return MGMT_CB_OK;
}

static enum mgmt_cb_return settings_cb(uint32_t event, enum mgmt_cb_return prev_status,
				       int32_t *rc, uint16_t *group, bool *abort_more,
				       void *data, size_t data_size)
{
	const struct settings_mgmt_access *a = data;

	if (data_size == sizeof(*a) &&
	    ((a->access == SETTINGS_ACCESS_SAVE && (!a->name || !strcmp(a->name, "sg"))) ||
	     (a->name && a->access == SETTINGS_ACCESS_READ && !strncmp(a->name, "sg/", 3)) ||
	     (a->name && a->access == SETTINGS_ACCESS_WRITE && !strncmp(a->name, "sg/sched/", 9)))) {
		return MGMT_CB_OK;
	}
	*rc = MGMT_ERR_EACCESSDENIED;
	return MGMT_CB_ERROR_RC;
}

static struct mgmt_callback settings_hook = {
	.callback = settings_cb,
	.event_id = MGMT_EVT_OP_SETTINGS_MGMT_ACCESS,
};

static struct mgmt_callback fs_hook = {
	.callback = fs_access_cb,
	.event_id = MGMT_EVT_OP_FS_MGMT_FILE_ACCESS,
};

static struct mgmt_callback datetime_hook = {
	.callback = datetime_cb,
	.event_id = MGMT_EVT_OP_OS_MGMT_DATETIME_GET | MGMT_EVT_OP_OS_MGMT_DATETIME_SET,
};

/*
 * Application group 64, command 0 (read): record mirror read-out.
 *
 * The internal mirror and LittleFS may each contain records absent from
 * the other, so the page downloads both and merges by seq.
 *   request  {"off": <slot>}
 *   response {"off": <slot>, "total": <used slots>, "data": <bstr, whole 40-byte slots>}
 * No command in this group can change or delete records.
 */
#define SG_MGMT_GROUP_ID      64
#define SG_MGMT_ID_MIRROR     0
#define SG_MIRROR_CHUNK_SLOTS 8

static int sg_mirror_read(struct smp_streamer *ctxt)
{
	uint8_t data[SG_MIRROR_CHUNK_SLOTS * RECORD_SIZE];
	zcbor_state_t *zse = ctxt->writer->zs;
	zcbor_state_t *zsd = ctxt->reader->zs;
	uint64_t off = ULLONG_MAX;
	uint32_t used = 0;
	size_t decoded;
	int n;
	bool ok;

	struct zcbor_map_decode_key_val dec[] = {
		ZCBOR_MAP_DECODE_KEY_DECODER("off", zcbor_uint64_decode, &off),
	};

	if (zcbor_map_decode_bulk(zsd, dec, ARRAY_SIZE(dec), &decoded) != 0 || off > UINT32_MAX) {
		return MGMT_ERR_EINVAL;
	}
	n = storage_mirror_read_raw((uint32_t)off, data, SG_MIRROR_CHUNK_SLOTS, &used);
	if (n < 0) {
		LOG_ERR("mirror read at slot %u: %d", (uint32_t)off, n);
		return MGMT_ERR_EUNKNOWN;
	}
	ok = zcbor_tstr_put_lit(zse, "off") && zcbor_uint64_put(zse, off) &&
	     zcbor_tstr_put_lit(zse, "total") && zcbor_uint32_put(zse, used) &&
	     zcbor_tstr_put_lit(zse, "data") &&
	     zcbor_bstr_encode_ptr(zse, data, (size_t)n * RECORD_SIZE);
	return ok ? MGMT_ERR_EOK : MGMT_ERR_EMSGSIZE;
}

/* Group 64/1. Read the status on both sides of a collection. */
static int sg_status(struct smp_streamer *ctxt)
{
	zcbor_state_t *z = ctxt->writer->zs;
	struct storage_health h;
	struct storage_fs_stats stats;
	struct cal_entry cal[CAL_HISTORY_COUNT];
	const struct diag_boot *boot = diag_boot_info();
	uint32_t now = 0;

	storage_health_get(&h);
	storage_fs_stats_get(&stats);
	int count = config_cal_history(cal);

	(void)time_now(&now);
	uint32_t uptime = k_uptime_get() / 1000;
	uint32_t holdoff = diag_holdoff_until_s();
	uint32_t earliest = now + (holdoff > uptime ? holdoff - uptime : 0);
	uint32_t scheduled = now && !diag_measure_halted() ? config_next_measurement(earliest) : 0;

#define FIELD(key, value) (zcbor_tstr_put_lit(z, key) && zcbor_uint32_put(z, (value)))
	bool ok = FIELD("version", 20261224) && FIELD("next", h.next) &&
		  FIELD("used", h.used) && FIELD("capacity", h.capacity) &&
		  FIELD("valid", h.valid) && FIELD("external", h.external) &&
		  FIELD("bad", h.bad) && FIELD("mounted", h.mounted) &&
		  FIELD("scanned", h.scanned) && FIELD("mirror", h.mirror_ready) &&
		  FIELD("freeKiB", h.free_kib) && FIELD("fsTime", h.fs_epoch) &&
		  FIELD("mirrorTime", h.mirror_epoch) && FIELD("mirrorFails", h.mirror_fails) &&
		  FIELD("bothFailed", h.both_failed) && FIELD("fails", stats.fails) &&
		  FIELD("lost", stats.lost) && FIELD("retry", stats.retry_ok) &&
		  FIELD("reset", boot->reset) && FIELD("boots", boot->boot_count) &&
		  FIELD("halted", diag_measure_halted()) && FIELD("clock", time_get_state()) &&
		  FIELD("now", now) && FIELD("uptime", uptime) && FIELD("holdoff", holdoff) &&
		  FIELD("scheduled", scheduled) && FIELD("readErrors", h.read_disagreements) &&
		  FIELD("railErrors", sensor_rail_failures()) &&
		  zcbor_tstr_put_lit(z, "cal") &&
		  zcbor_bstr_encode_ptr(z, (const uint8_t *)cal, count * sizeof(cal[0]));
#undef FIELD
	return ok ? MGMT_ERR_EOK : MGMT_ERR_EMSGSIZE;
}

/* Group 64/2. An empty name is an explicit end-of-list marker. */
static int sg_file(struct smp_streamer *ctxt)
{
	zcbor_state_t *z = ctxt->writer->zs;
	uint64_t off = ULLONG_MAX;
	uint32_t size = 0;
	size_t decoded;
	char name[40] = "";
	struct zcbor_map_decode_key_val dec[] = {
		ZCBOR_MAP_DECODE_KEY_DECODER("off", zcbor_uint64_decode, &off),
	};

	if (zcbor_map_decode_bulk(ctxt->reader->zs, dec, ARRAY_SIZE(dec), &decoded) ||
	    off > UINT32_MAX) {
		return MGMT_ERR_EINVAL;
	}
	if (storage_file_at((uint32_t)off, name, sizeof(name), &size) < 0) {
		return MGMT_ERR_EUNKNOWN;
	}
	bool ok = zcbor_tstr_put_lit(z, "off") && zcbor_uint64_put(z, off) &&
		  zcbor_tstr_put_lit(z, "name") && zcbor_tstr_encode_ptr(z, name, strlen(name)) &&
		  zcbor_tstr_put_lit(z, "len") && zcbor_uint32_put(z, size);

	return ok ? MGMT_ERR_EOK : MGMT_ERR_EMSGSIZE;
}

static const struct mgmt_handler sg_mgmt_handlers[] = {
	[1] = { .mh_read = sg_status },
	[2] = { .mh_read = sg_file },
	[SG_MGMT_ID_MIRROR] = { .mh_read = sg_mirror_read, .mh_write = NULL },
};

static struct mgmt_group sg_mgmt_group = {
	.mg_handlers = sg_mgmt_handlers,
	.mg_handlers_count = ARRAY_SIZE(sg_mgmt_handlers),
	.mg_group_id = SG_MGMT_GROUP_ID,
};

static int smp_mgmt_init(void)
{
	mgmt_callback_register(&datetime_hook);
	mgmt_callback_register(&fs_hook);
	mgmt_callback_register(&settings_hook);
	mgmt_register_group(&sg_mgmt_group);
	return 0;
}

SYS_INIT(smp_mgmt_init, APPLICATION, CONFIG_APPLICATION_INIT_PRIORITY);
