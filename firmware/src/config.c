/* Persistent configuration - see config.h */

#include <zephyr/kernel.h>
#include <zephyr/settings/settings.h>
#include <zephyr/logging/log.h>
#include <string.h>
#include <stdlib.h>

#include "config.h"
#include "storage.h"
#include <zephyr/sys/crc.h>

LOG_MODULE_REGISTER(config, CONFIG_LOG_DEFAULT_LEVEL);

static struct app_config cfg = {
	.sched_start_min = 0,
	.sched_end_min = 0,
	.sched_interval_min = CONFIG_SNOWGAUGE_SCHED_DEFAULT_INTERVAL_MIN,
	.tz_min = CONFIG_SNOWGAUGE_SCHED_DEFAULT_TZ_MIN,
};
static K_MUTEX_DEFINE(lock);
static void (*change_cb)(void);

struct key_map {
	const char *name;
	void *ptr;
	size_t size;
};

#define KEY(n, f) { n, &cfg.f, sizeof(cfg.f) }
static const struct key_map keys[] = {
	KEY("sched/start_min", sched_start_min),
	KEY("sched/end_min", sched_end_min),
	KEY("sched/interval_min", sched_interval_min),
	KEY("sched/tz_min", tz_min),
	KEY("cal/d0_cm", cal_d0_cm),
	KEY("cal/theta0_cdeg", cal_theta0_cdeg),
	KEY("cal/set_epoch", cal_set_epoch),
};

static const struct key_map *find_key(const char *name)
{
	for (size_t i = 0; i < ARRAY_SIZE(keys); i++) {
		if (strcmp(keys[i].name, name) == 0) {
			return &keys[i];
		}
	}
	return NULL;
}

static bool validate(void)
{
	return cfg.sched_start_min < 1440 && cfg.sched_end_min < 1440 &&
	       cfg.sched_interval_min <= 1440 &&
	       cfg.tz_min >= -14 * 60 && cfg.tz_min <= 14 * 60;
}

static int sg_set(const char *name, size_t len, settings_read_cb read_cb, void *cb_arg)
{
	const struct key_map *k = find_key(name);
	uint8_t tmp[8];

	if (!k) {
		return -ENOENT;
	}
	if (len != k->size) {
		LOG_WRN("setting %s: bad length %u (want %u)", name, (unsigned int)len,
			(unsigned int)k->size);
		return -EINVAL;
	}
	if (read_cb(cb_arg, tmp, len) != (ssize_t)len) {
		return -EIO;
	}
	k_mutex_lock(&lock, K_FOREVER);
	struct app_config saved = cfg;

	memcpy(k->ptr, tmp, len);
	if (!validate()) {
		cfg = saved;
		k_mutex_unlock(&lock);
		LOG_WRN("setting %s: value out of range, rejected", name);
		return -EINVAL;
	}
	k_mutex_unlock(&lock);
	if (change_cb) {
		change_cb();
	}
	return 0;
}

static int sg_get(const char *name, char *val, int val_len_max)
{
	const struct key_map *k = find_key(name);

	if (!k) {
		return -ENOENT;
	}
	if (val_len_max < (int)k->size) {
		return -ENOMEM;
	}
	k_mutex_lock(&lock, K_FOREVER);
	memcpy(val, k->ptr, k->size);
	k_mutex_unlock(&lock);
	return (int)k->size;
}

static int sg_export(int (*cb)(const char *name, const void *value, size_t val_len))
{
	char name[40];

	for (size_t i = 0; i < ARRAY_SIZE(keys); i++) {
		if (!strncmp(keys[i].name, "cal/", 4)) {
			continue; /* legacy keys are read only */
		}
		snprintk(name, sizeof(name), "sg/%s", keys[i].name);
		int ret = cb(name, keys[i].ptr, keys[i].size);

		if (ret) {
			return ret;
		}
	}
	return 0;
}

SETTINGS_STATIC_HANDLER_DEFINE(sg, "sg", sg_get, sg_set, NULL, sg_export);

/* Alternating keys: one complete previous generation survives a torn write.
 * Never hold the config mutex while calling settings (opposite load order). */
struct cal_log {
	uint32_t generation;
	uint16_t version;
	uint16_t count;
	struct cal_entry entries[CAL_HISTORY_COUNT];
	uint32_t crc;
};
static struct cal_log history;
static K_MUTEX_DEFINE(cal_writer);
static const char *const cal_keys[] = {"sgz/a", "sgz/b"};

static void apply_history(void)
{
	cfg.cal_d0_cm = history.entries[0].d0;
	cfg.cal_theta0_cdeg = history.entries[0].tilt;
	cfg.cal_set_epoch = history.entries[0].epoch;
}

static uint32_t cal_crc(const struct cal_log *log)
{
	return crc32_ieee((const uint8_t *)log, offsetof(struct cal_log, crc));
}

static void load_history(void)
{
	struct cal_log log;
	bool found = false;

	for (int i = 0; i < ARRAY_SIZE(cal_keys); i++) {
		ssize_t n = settings_load_one(cal_keys[i], &log, sizeof(log));

		if (!n || n == -ENOENT) {
			continue;
		}
		found = true;
		if (n != sizeof(log) || log.version != 1 || !log.count ||
		    log.count > CAL_HISTORY_COUNT || log.crc != cal_crc(&log)) {
			LOG_ERR("invalid calibration bank %d", i);
			continue;
		}
		if (log.generation > history.generation) {
			history = log;
		}
	}
	if (found) {
		apply_history(); /* no valid bank: fail closed, never revive stale legacy keys */
	} else if (cfg.cal_d0_cm) {
		history.entries[0] = (struct cal_entry){cfg.cal_d0_cm, cfg.cal_theta0_cdeg,
						       cfg.cal_set_epoch, UINT32_MAX};
		history.count = 1;
	}
}

int config_cal_history(struct cal_entry out[CAL_HISTORY_COUNT])
{
	k_mutex_lock(&lock, K_FOREVER);
	memcpy(out, history.entries, sizeof(history.entries));
	int count = history.count;

	k_mutex_unlock(&lock);
	return count;
}

int config_init(void)
{
	int ret = settings_subsys_init();

	if (ret) {
		LOG_ERR("settings init: %d", ret);
		return ret;
	}
	ret = settings_load_subtree("sg");
	if (ret) {
		LOG_ERR("settings load: %d", ret);
		return ret;
	}
	load_history();
	LOG_INF("schedule %02u:%02u-%02u:%02u every %u min (tz %+d min); d0=%u cm theta0=%d.%02d deg",
		cfg.sched_start_min / 60, cfg.sched_start_min % 60, cfg.sched_end_min / 60,
		cfg.sched_end_min % 60, cfg.sched_interval_min, cfg.tz_min, cfg.cal_d0_cm,
		cfg.cal_theta0_cdeg / 100, abs(cfg.cal_theta0_cdeg % 100));
	return 0;
}

void config_get(struct app_config *out)
{
	k_mutex_lock(&lock, K_FOREVER);
	*out = cfg;
	k_mutex_unlock(&lock);
}

int config_set(const struct app_config *in)
{
	int ret;

	k_mutex_lock(&lock, K_FOREVER);
	struct app_config saved = cfg;

	cfg.sched_start_min = in->sched_start_min;
	cfg.sched_end_min = in->sched_end_min;
	cfg.sched_interval_min = in->sched_interval_min;
	cfg.tz_min = in->tz_min;
	if (!validate()) {
		cfg = saved;
		k_mutex_unlock(&lock);
		return -EINVAL;
	}
	k_mutex_unlock(&lock);
	ret = settings_save_subtree("sg");
	if (change_cb) {
		change_cb();
	}
	return ret;
}

int config_set_cal(uint16_t d0_cm, int16_t theta0_cdeg, uint32_t epoch)
{
	struct cal_log next, check;

	k_mutex_lock(&cal_writer, K_FOREVER);
	next = history;
	next.version = 1;
	next.generation++;
	next.count = MIN(next.count + 1, CAL_HISTORY_COUNT);
	memmove(next.entries + 1, next.entries, (next.count - 1) * sizeof(struct cal_entry));
	next.entries[0] = (struct cal_entry){d0_cm, theta0_cdeg, epoch, storage_next_seq()};
	next.crc = cal_crc(&next);

	const char *key = cal_keys[next.generation & 1];
	int ret = settings_save_one(key, &next, sizeof(next));

	if (!ret && (settings_load_one(key, &check, sizeof(check)) != sizeof(check) ||
		     memcmp(&check, &next, sizeof(next)))) {
		/* Do not leave an unverified generation selected on reboot. */
		if (settings_delete(key)) {
			LOG_ERR("cannot discard unverified calibration, recheck after restart");
		}
		ret = -EIO;
	}
	if (!ret) {
		k_mutex_lock(&lock, K_FOREVER);
		history = check;
		apply_history();
		k_mutex_unlock(&lock);
	}
	k_mutex_unlock(&cal_writer);
	return ret;
}

uint32_t config_next_measurement(uint32_t now_epoch)
{
	struct app_config c;

	config_get(&c);
	if (c.sched_interval_min == 0) {
		return 0;
	}

	uint32_t iv = (uint32_t)c.sched_interval_min * 60U;
	int64_t local = (int64_t)now_epoch + (int64_t)c.tz_min * 60;
	int64_t day0 = local - (local % 86400); /* local midnight, as a local timestamp */
	uint32_t start = (uint32_t)c.sched_start_min * 60U;
	uint32_t end = (uint32_t)c.sched_end_min * 60U;

	/*
	 * Candidate windows: the one that opened today and, if it spans
	 * midnight, the one that opened yesterday; pick the earliest slot >= now.
	 */
	for (int d = -1; d <= 1; d++) {
		int64_t w_start = day0 + d * 86400 + start;
		int64_t w_end;

		if (start == end) {
			w_end = w_start + 86400; /* all day */
		} else if (end > start) {
			w_end = day0 + d * 86400 + end;
		} else {
			w_end = day0 + (d + 1) * 86400 + end; /* spans midnight */
		}
		int64_t slot;

		if (local < w_start) {
			slot = w_start;
		} else {
			slot = w_start + ((local - w_start + iv - 1) / iv) * iv;
		}
		if (slot < w_end || (slot == w_end && start != end)) {
			return (uint32_t)(slot - (int64_t)c.tz_min * 60);
		}
	}
	return 0; /* cannot happen: the d = +1 window always yields a slot */
}

void config_set_change_cb(void (*cb)(void))
{
	change_cb = cb;
}
