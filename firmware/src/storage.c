/* Record storage - see storage.h */

#include <zephyr/kernel.h>
#include <zephyr/device.h>
#include <zephyr/fs/fs.h>
#include <zephyr/fs/littlefs.h>
#include <zephyr/storage/flash_map.h>
#include <zephyr/logging/log.h>
#include <zephyr/settings/settings.h>
#include <string.h>
#include <stdio.h>

#include "storage.h"
#include "diag.h"
#include "config.h"
#include "timekeeping.h"

LOG_MODULE_REGISTER(storage, CONFIG_LOG_DEFAULT_LEVEL);

#define LFS_MOUNT_POINT "/lfs1"
#define REC_PREFIX      "rec_"
#define REC_SUFFIX      ".bin"

FS_FSTAB_DECLARE_ENTRY(DT_NODELABEL(lfs1));
static struct fs_mount_t *const lfs_mp = &FS_FSTAB_ENTRY(DT_NODELABEL(lfs1));

#define MIRROR_ID DT_FIXED_PARTITION_ID(DT_NODELABEL(mirror_partition))
static const struct flash_area *mirror;
static uint32_t mirror_slots;      /* capacity */
static uint32_t mirror_write_idx;  /* first blank slot */
static uint32_t mirror_valid;      /* valid records found at boot + appended */
static uint32_t mirror_prefix;     /* skip unrelated app bytes in BLE downloads */

static bool fs_mounted, fs_scanned;
static struct record newest;
static bool have_newest;
static uint32_t restore_epoch, timed_seq, mirror_epoch, fs_epoch, external_valid, external_bad;
static struct {
	uint32_t mirror_fails, both_failed, next;
} faults;

static bool mirror_full_warned;
static uint32_t record_count;
static uint32_t next_seq;
static K_MUTEX_DEFINE(lock);

/* ---- append diagnostics (storage.h) ---- */

#define FSSTAT_KEY "sgs/fsfail"
static struct storage_fs_stats fsst;
static bool fsst_loaded;

static int sgs_set(const char *name, size_t len, settings_read_cb read_cb, void *cb_arg)
{
	if (!strcmp(name, "faults") && len == sizeof(faults)) {
		return read_cb(cb_arg, &faults, len) == (ssize_t)len ? 0 : -EIO;
	}
	if (strcmp(name, "fsfail") == 0 && len == sizeof(fsst)) {
		return read_cb(cb_arg, &fsst, len) == (ssize_t)len ? 0 : -EIO;
	}
	return -ENOENT;
}
SETTINGS_STATIC_HANDLER_DEFINE(sgs, "sgs", NULL, sgs_set, NULL, NULL);

void storage_stats_load(void)
{
	int ret = settings_load_subtree("sgs");

	if (ret) {
		LOG_ERR("load sgs: %d", ret);
	}
	next_seq = MAX(next_seq, faults.next);
	fsst_loaded = true;
	if (fsst.fails) {
		LOG_WRN("LittleFS append failures so far: %u (silent %u, retry ok %u, lost %u), "
			"last err %d at seq %u", fsst.fails, fsst.silent, fsst.retry_ok, fsst.lost,
			fsst.last_err, fsst.last_seq);
	}
}

static void fsst_save(void)
{
	if (!fsst_loaded) {
		return;
	}
	int ret = settings_save_one(FSSTAT_KEY, &fsst, sizeof(fsst));

	if (ret) {
		LOG_ERR("save %s: %d", FSSTAT_KEY, ret);
	}
}

void storage_fs_stats_get(struct storage_fs_stats *out)
{
	k_mutex_lock(&lock, K_FOREVER);
	*out = fsst;
	k_mutex_unlock(&lock);
}

/* ---- mirror ---- */

static void note_record(const struct record *r)
{
	if (!have_newest || r->seq > newest.seq) {
		newest = *r;
		have_newest = true;
	}
	if (r->seq >= timed_seq && r->epoch >= TIME_EPOCH_MIN && r->epoch <= TIME_EPOCH_MAX) {
		restore_epoch = r->epoch;
		timed_seq = r->seq;
	}
}

static bool slot_blank(const uint8_t *buf)
{
	for (int i = 0; i < RECORD_SIZE; i++) {
		if (buf[i] != 0xFF) {
			return false;
		}
	}
	return true;
}

static int mirror_scan(struct record *last, bool *have_last)
{
	uint8_t buf[RECORD_SIZE];
	struct record r;
	int ret;

	*have_last = false;
	mirror_write_idx = 0;
	mirror_valid = 0;
	mirror_prefix = 0;

	for (uint32_t i = 0; i < mirror_slots; i++) {
		ret = flash_area_read(mirror, (off_t)i * RECORD_SIZE, buf, RECORD_SIZE);
		if (ret) {
			return ret;
		}
		if (slot_blank(buf)) {
			continue;
		}
		/* A torn slot or a gap says nothing about subsequent records. Never
		 * erase on boot, and never program over a partially written slot. */
		mirror_write_idx = i + 1;
		if (record_decode(buf, &r)) {
			mirror_valid++;
			note_record(&r);
			if (!*have_last || r.seq > last->seq) {
				*last = r;
			}
			*have_last = true;
		} else if (!*have_last) {
			mirror_prefix = i + 1;
		}
	}
	return 0;
}

static void checkpoint_faults(void)
{
	faults.next = next_seq;
	if (settings_save_one("sgs/faults", &faults, sizeof(faults))) {
		LOG_ERR("sequence checkpoint failed");
	}
}

static int mirror_append(const uint8_t buf[RECORD_SIZE])
{
	int ret;

	if (!mirror) {
		return -ENODEV;
	}
	if (mirror_write_idx >= mirror_slots) {
		return -ENOSPC;
	}
	ret = flash_area_write(mirror, (off_t)mirror_write_idx * RECORD_SIZE, buf, RECORD_SIZE);
	/* Even a failed write may have programmed some bits. */
	mirror_write_idx++;
	if (ret) {
		return ret;
	}
	uint8_t check[RECORD_SIZE];

	ret = flash_area_read(mirror, (off_t)(mirror_write_idx - 1) * RECORD_SIZE, check,
			      sizeof(check));
	if (ret || memcmp(buf, check, sizeof(check))) {
		return ret ? ret : STORAGE_ERR_SILENT;
	}
	mirror_valid++;
	return 0;
}

/* ---- LittleFS ---- */

/* Zephyr's flash-backed LittleFS keeps &fs->cfg for the entire mount.
 * Install once, before exposing the mount to concurrent clients. This guards
 * reads internal to lfs_file_write(), not just the bytes the app requests.
 * The filesystem serializes callbacks. Keep scratch off the caller's stack. */
static int (*media_read)(const struct lfs_config *, lfs_block_t, lfs_off_t, void *, lfs_size_t);
static atomic_t read_disagreements;

static int checked_read(const struct lfs_config *cfg, lfs_block_t block, lfs_off_t offset,
			void *dest, lfs_size_t size)
{
	static uint8_t check[256] __aligned(4);
	uint8_t *out = dest;

	while (size) {
		lfs_size_t n = MIN(size, sizeof(check));
		int ret = media_read(cfg, block, offset, out, n);

		if (!ret) {
			ret = media_read(cfg, block, offset, check, n);
		}
		if (ret) {
			return ret;
		}
		if (memcmp(check, out, n)) {
			atomic_inc(&read_disagreements);
			/* Require two consecutive matching reads or fail the operation. */
			ret = media_read(cfg, block, offset, out, n);
			if (ret || memcmp(check, out, n)) {
				return LFS_ERR_IO;
			}
		}
		size -= n;
		offset += n;
		out += n;
	}
	return 0;
}

/* Never let an arbitrary mount failure trigger LittleFS formatting. Some
 * unused XIAOs have only this 20-byte factory test result at offset 0. */
static int mount_records(void)
{
	static const uint8_t factory_pass[] = "Overall Test: PASS\0";
	const struct flash_area *area;
	uint8_t buf[256] __aligned(4);
	int ret = fs_mount(lfs_mp); /* no-format in the fstab */

	if (ret == 0) {
		return 0;
	}
	bool maybe_empty = ret == -EFAULT; /* LFS_ERR_CORRUPT on blank media */

	k_sleep(K_MSEC(100)); /* let runtime PM cycle the chip before retry */
	ret = fs_mount(lfs_mp);
	if (!maybe_empty || ret != -EFAULT || !mirror || mirror_valid) {
		return ret;
	}
	ret = flash_area_open(DT_FIXED_PARTITION_ID(DT_NODELABEL(lfs1_part)), &area);
	if (ret) {
		return ret;
	}
	for (size_t off = 0; off < area->fa_size; off += sizeof(buf)) {
		size_t n = MIN(sizeof(buf), area->fa_size - off);

		ret = flash_area_read(area, off, buf, n);
		if (ret) {
			goto out;
		}
		size_t start = 0;

		if (off == 0 && n >= sizeof(factory_pass) &&
		    !memcmp(buf, factory_pass, sizeof(factory_pass))) {
			start = sizeof(factory_pass);
		}
		for (size_t i = start; i < n; i++) {
			if (buf[i] != 0xff) {
				ret = -EFAULT;
				goto out;
			}
		}
	}
	LOG_INF("provisioning unused QSPI flash");
	lfs_mp->flags &= ~FS_MOUNT_FLAG_NO_FORMAT;
	ret = fs_mount(lfs_mp);
	lfs_mp->flags |= FS_MOUNT_FLAG_NO_FORMAT;
out:
	flash_area_close(area);
	return ret;
}

static bool is_record_file(const char *name)
{
	size_t n = strlen(name);
	size_t p = strlen(REC_PREFIX), s = strlen(REC_SUFFIX);

	return n > p + s && strncmp(name, REC_PREFIX, p) == 0 &&
	       strcmp(name + n - s, REC_SUFFIX) == 0;
}

/* Old and new files are scanned independently of the internal partition.
 * A bad record is reported and skipped. An incomplete scan disables writes
 * to that store, but leaves all readable files available for recovery. */
static int scan_file(const struct fs_dirent *ent, uint32_t *best)
{
	char path[sizeof(LFS_MOUNT_POINT) + MAX_FILE_NAME + 2];
	struct fs_file_t file;
	uint8_t data[8 * RECORD_SIZE];
	size_t left = ent->size;
	int ret;

	snprintf(path, sizeof(path), LFS_MOUNT_POINT "/%s", ent->name);
	fs_file_t_init(&file);
	ret = fs_open(&file, path, FS_O_READ);
	if (ret) {
		return ret;
	}
	while (left) {
		size_t want = MIN(left, sizeof(data));
		ssize_t n = fs_read(&file, data, want);

		if (n != (ssize_t)want) {
			ret = n < 0 ? n : -EIO;
			break;
		}
		for (size_t i = 0; i < want; i += RECORD_SIZE) {
			struct record r;

			if (want - i < RECORD_SIZE || !record_decode(data + i, &r)) {
				external_bad++;
				continue;
			}
			note_record(&r);
			if (!external_valid || r.seq > *best) {
				fs_epoch = r.epoch;
				*best = r.seq;
			}
			external_valid++;
		}
		left -= want;
	}
	int err = fs_close(&file);

	return ret ? ret : err;
}

static int scan_external(void)
{
	struct fs_dir_t dir;
	struct fs_dirent ent;
	uint32_t best = 0;
	int error = 0;

	fs_dir_t_init(&dir);
	int ret = fs_opendir(&dir, LFS_MOUNT_POINT);

	if (ret) {
		return ret;
	}
	while (!(ret = fs_readdir(&dir, &ent)) && ent.name[0]) {
		if (ent.type == FS_DIR_ENTRY_FILE && is_record_file(ent.name)) {
			int err = scan_file(&ent, &best);

			if (err) {
				error = err;
			}
		}
	}
	int close_err = fs_closedir(&dir);

	return ret ? ret : (error ? error : close_err);
}

int storage_file_at(uint32_t index, char *name, size_t len, uint32_t *size)
{
	struct fs_dir_t dir;
	struct fs_dirent ent;
	int ret = -ENODEV;

	k_mutex_lock(&lock, K_FOREVER);
	fs_dir_t_init(&dir);
	if (fs_mounted && !(ret = fs_opendir(&dir, LFS_MOUNT_POINT))) {
		while (!(ret = fs_readdir(&dir, &ent)) && ent.name[0]) {
			if (ent.type != FS_DIR_ENTRY_FILE || !is_record_file(ent.name) || index--) {
				continue;
			}
			if (strlen(ent.name) >= len) {
				ret = -ENAMETOOLONG;
				break;
			}
			strcpy(name, ent.name);
			*size = ent.size;
			ret = 1;
			break;
		}
		int err = fs_closedir(&dir);

		if (err) {
			ret = err;
		}
	}
	k_mutex_unlock(&lock);
	return ret;
}

static void record_file_name(const struct record *r, char *buf, size_t len)
{
	char month[12] = "notime";

	if (r->epoch) {
		snprintf(month, sizeof(month), "%06u", time_yyyymm(r->epoch));
	}
	snprintf(buf, len, LFS_MOUNT_POINT "/rec_%s_%08x.bin", month,
		 r->seq / STORAGE_SEGMENT_SLOTS);
}

static int file_size(const char *name, size_t *size)
{
	struct fs_dirent st;
	int ret = fs_stat(name, &st);

	if (ret == -ENOENT) {
		*size = 0;
		return 0;
	}
	if (ret == 0) {
		*size = st.size;
	}
	return ret;
}

/* LittleFS copies the last data block during an append. Compare every byte
 * of the segment, including the copied prefix, even on a retry after close.
 * Shared scratch is used under lock, never on the measurement thread stack. */
static uint8_t segment[STORAGE_SEGMENT_SLOTS * RECORD_SIZE];

static int check_segment(const char *name, size_t size, bool capture)
{
	struct fs_file_t f;
	uint8_t block[8 * RECORD_SIZE];

	fs_file_t_init(&f);
	int ret = fs_open(&f, name, FS_O_READ);

	if (ret) {
		return ret;
	}
	for (size_t pos = 0; pos < size; pos += sizeof(block)) {
		size_t n = MIN(size - pos, sizeof(block));
		ssize_t got = fs_read(&f, block, n);

		if (got != (ssize_t)n) {
			ret = got < 0 ? got : STORAGE_ERR_SILENT;
			break;
		}
		if (!capture && memcmp(segment + pos, block, n)) {
			ret = STORAGE_ERR_SILENT;
			break;
		}
		if (capture) {
			for (size_t i = 0; i < n; i += RECORD_SIZE) {
				struct record r;

				if (!record_decode(block + i, &r)) {
					ret = STORAGE_ERR_SILENT;
					break;
				}
			}
			if (ret) {
				break;
			}
			memcpy(segment + pos, block, n);
		}
	}
	if (!ret && fs_read(&f, block, 1) != 0) {
		ret = STORAGE_ERR_SILENT;
	}
	int err = fs_close(&f);

	return ret ? ret : err;
}

/* Don't accept a rollback even if stat and open both see the same older
 * commit. Only one segment is being appended at a time. */
static char verified_name[40];
static size_t verified_size;

/* Keep the initial size across retries. A failed close/stat/read can still
 * leave a committed record. Never append a second copy in that case. */
static int lfs_append_once(const char *name, const uint8_t buf[RECORD_SIZE], size_t *base)
{
	struct fs_file_t f;
	size_t before, after;
	int ret, ret_close;

	ret = file_size(name, &before);
	if (ret) {
		LOG_ERR("stat %s: %d", name, ret);
		return ret;
	}
	if (before < verified_size && strcmp(name, verified_name) == 0) {
		return STORAGE_ERR_SILENT;
	}
	if (*base != SIZE_MAX && before != *base) {
		return before == *base + RECORD_SIZE ? check_segment(name, before, false)
						     : STORAGE_ERR_SILENT;
	}
	if (before % RECORD_SIZE || before > sizeof(segment) - RECORD_SIZE) {
		return STORAGE_ERR_SILENT;
	}
	if (before) {
		ret = check_segment(name, before, *base == SIZE_MAX);
		if (ret) {
			return ret;
		}
	}
	memcpy(segment + before, buf, RECORD_SIZE);
	/* A bad metadata read during open can select an older commit. CREATE
	 * could even replace an existing file before the first write. */
	fs_file_t_init(&f);
	ret = fs_open(&f, name, FS_O_WRITE | FS_O_APPEND | (before ? 0 : FS_O_CREATE));
	if (ret) {
		LOG_ERR("open %s: %d", name, ret);
		return ret;
	}
	ret = fs_seek(&f, 0, FS_SEEK_END);
	if (!ret) {
		off_t end = fs_tell(&f);

		if (end < 0 || (size_t)end != before) {
			ret = end < 0 ? (int)end : STORAGE_ERR_SILENT;
		}
	}
	if (ret) {
		(void)fs_close(&f);
		return ret;
	}
	*base = before;
	ret = fs_write(&f, buf, RECORD_SIZE);
	if (ret < 0) {
		LOG_ERR("write %s: %d", name, ret);
	} else if (ret != RECORD_SIZE) {
		LOG_ERR("short write %s: %d", name, ret);
		ret = -EIO;
	} else {
		ret = 0;
	}
	ret_close = fs_close(&f);
	if (ret_close) {
		/* close = sync: the data is committed here, so its error counts */
		LOG_ERR("close %s: %d", name, ret_close);
		ret = ret ? ret : ret_close;
	}
	if (ret) {
		return ret;
	}
	ret = file_size(name, &after);
	if (ret) {
		LOG_ERR("stat after write %s: %d", name, ret);
		return ret;
	}
	if (after != before + RECORD_SIZE) {
		LOG_ERR("silent loss %s: size %u -> %u after a successful write", name,
			(unsigned int)before, (unsigned int)after);
		return STORAGE_ERR_SILENT;
	}
	return check_segment(name, after, false);
}

/* Called with `lock` held. */
static int lfs_append(const struct record *r, const uint8_t buf[RECORD_SIZE])
{
	static const uint16_t retry_delay_ms[] = {0, 1000};
	char name[sizeof(verified_name)];
	size_t base = SIZE_MAX;
	int first, ret;

	record_file_name(r, name, sizeof(name));
	first = lfs_append_once(name, buf, &base);
	if (first == 0) {
		goto verified;
	}

	if (fsst.fails == 0) {
		fsst.first_seq = r->seq;
	}
	fsst.fails++;
	if (first == STORAGE_ERR_SILENT) {
		fsst.silent++;
	}
	fsst.last_err = first;
	fsst.last_seq = r->seq;
	fsst.last_epoch = r->epoch;

	ret = first;
	for (size_t i = 0; i < ARRAY_SIZE(retry_delay_ms) && ret; i++) {
		k_sleep(K_MSEC(retry_delay_ms[i]));
		ret = lfs_append_once(name, buf, &base);
	}
	if (ret == 0) {
		fsst.retry_ok++;
		LOG_WRN("record %u: LittleFS append recovered on retry (first error %d)", r->seq,
			first);
	} else {
		fsst.lost++;
		LOG_ERR("record %u: LittleFS append failed (%d, then %d) - mirror only", r->seq,
			first, ret);
	}
	fsst_save();
	if (ret) {
		return ret;
	}
verified:
	strcpy(verified_name, name);
	verified_size = base + RECORD_SIZE;
	return 0;
}

/* ---- public ---- */

int storage_init(void)
{
	struct record last = {0};
	bool have_last;
	int ret = flash_area_open(MIRROR_ID, &mirror);

	if (!ret) {
		mirror_slots = mirror->fa_size / RECORD_SIZE;
		ret = mirror_scan(&last, &have_last);
		if (!ret && have_last) {
			mirror_epoch = last.epoch;
		}
	}
	if (ret) {
		LOG_ERR("mirror unavailable: %d", ret);
		mirror = NULL;
		mirror_slots = mirror_write_idx = mirror_valid = mirror_prefix = 0;
	}
	const struct diag_boot *boot = diag_boot_info();

	if (mirror && boot->reset == DIAG_RESET_WATCHDOG && boot->boot_count >= 3) {
		LOG_ERR("repeated watchdog resets: skipping QSPI until a normal reboot");
		ret = -EAGAIN;
	} else {
		ret = mount_records();
	}
	if (ret) {
		LOG_ERR("LittleFS mount %s: %d (records go to the mirror only)",
			lfs_mp->mnt_point, ret);
		fs_mounted = false;
	} else {
		struct fs_statvfs st;
		struct fs_littlefs *fs = lfs_mp->fs_data;

		media_read = fs->cfg.read;
		fs->cfg.read = checked_read;
		fs_mounted = true;
		if (fs_statvfs(lfs_mp->mnt_point, &st) == 0) {
			LOG_INF("LittleFS: block %lu x %lu, free %lu", st.f_frsize, st.f_blocks,
				st.f_bfree);
		}
	}

	if (fs_mounted) {
		fs_scanned = scan_external() == 0;
	}
	record_count = MAX(external_valid, mirror_valid);
	next_seq = have_newest ? newest.seq + 1 : 0;
	if (restore_epoch && time_get_state() == TIME_UNSET) {
		(void)time_set(restore_epoch, false);
	}
	if (fs_mounted && !fs_scanned) {
		LOG_ERR("external scan incomplete, writes disabled");
	}
	LOG_INF("records: fs %u, internal %u, next seq %u", external_valid, mirror_valid, next_seq);
	return mirror || fs_scanned ? 0 : -EIO;
}

int storage_append(struct record *r)
{
	uint8_t buf[RECORD_SIZE];
	int ret_fs = -ENODEV, ret_mirror;

	k_mutex_lock(&lock, K_FOREVER);
	r->seq = next_seq++;
	record_encode(r, buf);
	ret_mirror = mirror_append(buf);
	if (!ret_mirror) {
		mirror_epoch = r->epoch;
	}
	if (ret_mirror) {
		faults.mirror_fails++;
		/* A QSPI stall may reset us without a recoverable internal tail. */
		checkpoint_faults();
	}
	if (ret_mirror == -ENOSPC) {
		if (!mirror_full_warned) {
			LOG_WRN("mirror partition full - records go to LittleFS only");
			mirror_full_warned = true;
		}
	} else if (ret_mirror) {
		LOG_WRN("mirror append: %d", ret_mirror);
	}
	if (fs_scanned) {
		ret_fs = lfs_append(r, buf);
		if (!ret_fs) {
			external_valid++;
			fs_epoch = r->epoch;
		}
	}
	if (ret_fs && !ret_mirror) {
		checkpoint_faults();
	}
	if (ret_fs == 0 || ret_mirror == 0) {
		record_count++;
		note_record(r);
	} else {
		faults.both_failed++;
		checkpoint_faults();
	}
	k_mutex_unlock(&lock);

	/* Primary result when the file system is up; the mirror is best effort. */
	return fs_mounted ? ret_fs : ret_mirror;
}

uint32_t storage_record_count(void)
{
	return record_count;
}

uint32_t storage_next_seq(void)
{
	return next_seq;
}

int storage_mirror_read_raw(uint32_t slot, uint8_t *buf, uint32_t n, uint32_t *used)
{
	int ret = 0;

	k_mutex_lock(&lock, K_FOREVER);
	if (used) {
		*used = mirror_write_idx;
	}
	if (!mirror) {
		ret = -ENODEV;
	} else if (slot >= mirror_write_idx) {
		n = 0;
	} else {
		n = MIN(n, mirror_write_idx - slot);
		ret = flash_area_read(mirror, (off_t)slot * RECORD_SIZE, buf, n * RECORD_SIZE);
		if (!ret && slot < mirror_prefix) {
			memset(buf, 0xff, MIN(n, mirror_prefix - slot) * RECORD_SIZE);
		}
	}
	k_mutex_unlock(&lock);
	return ret ? ret : (int)n;
}

int storage_mirror_read(uint32_t idx, struct record *r)
{
	uint8_t buf[RECORD_SIZE];
	int ret;

	if (idx >= mirror_write_idx) {
		return -ENOENT;
	}
	ret = flash_area_read(mirror, (off_t)idx * RECORD_SIZE, buf, RECORD_SIZE);
	if (ret) {
		return ret;
	}
	return record_decode(buf, r) ? 0 : -EBADMSG;
}

uint32_t storage_mirror_count(void)
{
	return mirror_write_idx;
}

uint32_t storage_mirror_capacity(void)
{
	return mirror_slots;
}

int storage_last_record(struct record *r)
{
	k_mutex_lock(&lock, K_FOREVER);
	int ret = have_newest ? 0 : -ENOENT;

	*r = newest;
	k_mutex_unlock(&lock);
	return ret;
}

void storage_health_get(struct storage_health *out)
{
	struct fs_statvfs st;

	k_mutex_lock(&lock, K_FOREVER);
	*out = (struct storage_health){
		.next = next_seq, .used = mirror_write_idx, .capacity = mirror_slots,
		.valid = mirror_valid, .external = external_valid, .bad = external_bad,
		.fs_epoch = fs_epoch, .mirror_epoch = mirror_epoch,
		.mounted = fs_mounted, .scanned = fs_scanned, .mirror_ready = !!mirror,
		.mirror_fails = faults.mirror_fails, .both_failed = faults.both_failed,
		.read_disagreements = atomic_get(&read_disagreements), .free_kib = UINT32_MAX,
	};
	if (fs_mounted && !fs_statvfs(LFS_MOUNT_POINT, &st)) {
		out->free_kib = st.f_bfree * st.f_frsize / 1024;
	}
	k_mutex_unlock(&lock);
}

bool storage_fs_mounted(void)
{
	return fs_mounted;
}

bool storage_fs_ok(void)
{
	return fs_scanned && !external_bad && !fsst.lost;
}

int storage_list_files(void (*out)(void *ctx, const char *fmt, ...), void *ctx)
{
	struct fs_dir_t dir;
	struct fs_dirent ent;
	int ret;

	if (!fs_mounted) {
		return -ENODEV;
	}
	fs_dir_t_init(&dir);
	ret = fs_opendir(&dir, LFS_MOUNT_POINT);
	if (ret) {
		return ret;
	}
	while ((ret = fs_readdir(&dir, &ent)) == 0 && ent.name[0] != '\0') {
		out(ctx, "%s/%s %u", LFS_MOUNT_POINT, ent.name, (unsigned int)ent.size);
	}
	(void)fs_closedir(&dir);
	return ret;
}

#ifdef CONFIG_SNOWGAUGE_MAINTENANCE
int storage_erase_all(uint32_t expected_next)
{
	struct fs_dir_t dir;
	struct fs_dirent ent;
	char path[sizeof(LFS_MOUNT_POINT) + 1 + MAX_FILE_NAME + 1];
	int ret = 0;

	k_mutex_lock(&lock, K_FOREVER);
	if (!fs_scanned || !mirror || expected_next != next_seq) {
		ret = -EACCES;
		goto out;
	}
	if (fs_mounted) {
		fs_dir_t_init(&dir);
		ret = fs_opendir(&dir, LFS_MOUNT_POINT);
		if (ret == 0) {
			/* Collect-and-delete one at a time: unlinking while iterating is unsafe. */
			for (;;) {
				ret = fs_readdir(&dir, &ent);
				if (ret || ent.name[0] == '\0') {
					break;
				}
				if (ent.type == FS_DIR_ENTRY_FILE && is_record_file(ent.name)) {
					snprintf(path, sizeof(path), LFS_MOUNT_POINT "/%s", ent.name);
					(void)fs_closedir(&dir);
					ret = fs_unlink(path);
					if (ret) {
						LOG_ERR("unlink %s: %d", path, ret);
						goto out;
					}
					fs_dir_t_init(&dir);
					ret = fs_opendir(&dir, LFS_MOUNT_POINT);
					if (ret) {
						goto out;
					}
				}
			}
			(void)fs_closedir(&dir);
		}
	}
	if (ret) {
		goto out;
	}
	ret = flash_area_erase(mirror, 0, mirror->fa_size);

	if (ret) {
		LOG_ERR("mirror erase: %d", ret);
		goto out;
	}
	have_newest = false;
	external_bad = external_valid = fs_epoch = mirror_epoch = timed_seq = restore_epoch = 0;
	memset(&faults, 0, sizeof(faults));
	ret = settings_save_one("sgs/faults", &faults, sizeof(faults));
	verified_size = 0;
	mirror_prefix = 0;
	mirror_write_idx = 0;
	mirror_valid = 0;
	mirror_full_warned = false;
	record_count = 0;
	next_seq = 0;
	/* A previous generation's reference must not apply to reused sequences. */
	if (config_set_cal(0, 0, 0)) {
		ret = -EIO;
	}
	memset(&fsst, 0, sizeof(fsst));
	fsst_save();
out:
	k_mutex_unlock(&lock);
	return ret;
}

#endif

/* ---- boot log ---- */

int storage_bootlog_append(const char *line)
{
	struct fs_file_t f;
	struct fs_dirent st;
	int ret;

	if (!fs_mounted) {
		return -ENODEV;
	}
	k_mutex_lock(&lock, K_FOREVER);
	if (fs_stat(STORAGE_BOOTLOG_PATH, &st) == 0 && st.size >= STORAGE_BOOTLOG_MAX) {
		(void)fs_unlink(STORAGE_BOOTLOG_PATH ".1");
		(void)fs_rename(STORAGE_BOOTLOG_PATH, STORAGE_BOOTLOG_PATH ".1");
	}
	fs_file_t_init(&f);
	ret = fs_open(&f, STORAGE_BOOTLOG_PATH, FS_O_CREATE | FS_O_WRITE | FS_O_APPEND);
	if (ret == 0) {
		ret = fs_write(&f, line, strlen(line));
		ret = ret < 0 ? ret : 0;
		(void)fs_close(&f);
	}
	if (ret) {
		LOG_ERR("boot.log append: %d", ret);
	}
	k_mutex_unlock(&lock);
	return ret;
}

int storage_bootlog_print(void (*out)(void *ctx, const char *fmt, ...), void *ctx)
{
	struct fs_file_t f;
	char buf[128];
	size_t fill = 0;
	int ret;

	if (!fs_mounted) {
		return -ENODEV;
	}
	k_mutex_lock(&lock, K_FOREVER);
	fs_file_t_init(&f);
	ret = fs_open(&f, STORAGE_BOOTLOG_PATH, FS_O_READ);
	if (ret) {
		k_mutex_unlock(&lock);
		return ret;
	}
	for (;;) {
		ssize_t n = fs_read(&f, &buf[fill], sizeof(buf) - 1 - fill);

		if (n < 0) {
			ret = (int)n;
			break;
		}
		fill += n;
		buf[fill] = '\0';
		if (fill == 0) {
			break;
		}
		char *nl = strchr(buf, '\n');

		if (nl == NULL && n > 0 && fill < sizeof(buf) - 1) {
			continue; /* partial line: read more */
		}
		if (nl) {
			*nl = '\0';
		}
		out(ctx, "%s", buf);
		size_t used = nl ? (size_t)(nl - buf) + 1 : fill;

		memmove(buf, &buf[used], fill - used);
		fill -= used;
		if (n == 0 && fill == 0) {
			break;
		}
	}
	(void)fs_close(&f);
	k_mutex_unlock(&lock);
	return ret;
}
