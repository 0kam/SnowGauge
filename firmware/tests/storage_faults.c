/* Host-only LittleFS transport and Zephyr adapters for test_storage.py. */
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <sys/types.h>
#include "lfs.h"
#include "storage.h"

#define atomic_t int
#define atomic_inc(v) (++*(v))
#define TIME_EPOCH_MIN 1767225600U
#define TIME_EPOCH_MAX 4102444800U
static uint32_t timed_seq, restore_epoch;
static bool have_newest;
static struct record newest;

#define NAME "rec_202612.bin"
#define BLOCK 4096
#define ARRAY_SIZE(a) (sizeof(a) / sizeof((a)[0]))
#define MIN(a,b) ((a) < (b) ? (a) : (b))
#define LOG_INF(...) ((void)0)
#define LOG_WRN(...) ((void)0)
#define LOG_ERR(...) ((void)0)
#define k_sleep(...) ((void)0)
#define fsst_save() ((void)0)
#define record_file_name(epoch,b,n) ((void)(epoch), snprintf(b,n,"%s",NAME))
#define __aligned(n) __attribute__((aligned(n)))
#define FS_MOUNT_FLAG_NO_FORMAT 2
#define FS_O_READ LFS_O_RDONLY
#define FS_O_CREATE LFS_O_CREAT
#define FS_O_APPEND LFS_O_APPEND
#define FS_O_WRITE LFS_O_WRONLY
#define FS_SEEK_END LFS_SEEK_END
#define fs_file_t lfs_file
#define fs_dirent lfs_info
#define fs_file_t_init(f) memset(f, 0, sizeof(*f))
#define fs_stat(name,info) lfs_stat(&fs, name, info)
static lfs_t fs;
static int copying, target = -1, hits, reads, repeated;
static int fs_write(lfs_file_t *f, const uint8_t *data, size_t n)
{
	copying = 1;
	int result = lfs_file_write(&fs, f, data, n);
	copying = 0;
	return result;
}
#define fs_seek(f,o,w) ((int)min_zero(lfs_file_seek(&fs, f, o, w)))
#define fs_tell(f) lfs_file_tell(&fs, f)

static struct storage_fs_stats fsst;
static uint8_t media[512 * BLOCK], saved[sizeof(media)], slots[5 * RECORD_SIZE];
static struct flash_area { size_t fa_size; uint8_t *data; } external = {sizeof(media), media},
	internal = {sizeof(slots), slots};
static const struct flash_area *mirror = &internal;
static uint32_t mirror_valid, mirror_slots = 5, mirror_write_idx, mirror_prefix;
static struct mount { int flags; } mp = {FS_MOUNT_FLAG_NO_FORMAT}, *lfs_mp = &mp;
static int during_open, flip = -1, calls, flipped, mount_err, format_count, fail_close, wrong_read;
static int min_zero(int n) { return n < 0 ? n : 0; }

#define flash_area_open(id,ptr) (*(ptr) = &external, 0)
#define flash_area_close(area) ((void)0)
static int flash_area_read(const struct flash_area *area, size_t off, void *buf, size_t n)
{
	assert(off + n <= area->fa_size);
	memcpy(buf, area->data + off, n);
	return 0;
}

/* Stand-in for the record decoder. Only the slot validity pattern matters here. */
bool record_decode(const uint8_t *buf, struct record *r)
{
	r->epoch = 0;
	r->seq = buf[1];
	return buf[0] == 0x47;
}

static int rd(const struct lfs_config *c, lfs_block_t b, lfs_off_t off, void *buf, lfs_size_t n)
{
	flash_area_read(&external, b * c->block_size + off, buf, n);
	if (copying && b >= 2 && (reads++ == target || (repeated && target >= 0 && reads == target + 2))) {
		((uint8_t *)buf)[0] ^= 1;
		hits++;
	}
	/* Corrupt only the returned bytes of one metadata read during an append open. */
	if (during_open && calls++ == flip && b < 2) {
		((uint8_t *)buf)[0] ^= 1;
		flipped = 1;
	}
	return 0;
}

static int prog(const struct lfs_config *c, lfs_block_t b, lfs_off_t off,
		const void *buf, lfs_size_t n)
{
	for (unsigned i = 0; i < n; i++) {
		media[b * c->block_size + off + i] &= ((const uint8_t *)buf)[i];
	}
	return 0;
}

static int erase(const struct lfs_config *c, lfs_block_t b)
{
	memset(media + b * c->block_size, 255, c->block_size);
	return 0;
}

static int sync_fs(const struct lfs_config *c) { (void)c; return 0; }
static struct lfs_config cfg = {
	.read = rd, .prog = prog, .erase = erase, .sync = sync_fs,
	.read_size = 16, .prog_size = 16, .block_size = BLOCK, .block_count = 512,
	.block_cycles = 512, .cache_size = 64, .lookahead_size = 32,
};

static int fs_mount(struct mount *m)
{
	if (mount_err) {
		return mount_err;
	}
	int rc = lfs_mount(&fs, &cfg);
	if (rc && !(m->flags & FS_MOUNT_FLAG_NO_FORMAT)) {
		format_count++;
		assert(!lfs_format(&fs, &cfg));
		rc = lfs_mount(&fs, &cfg);
	}
	return rc == LFS_ERR_CORRUPT ? -EFAULT : rc;
}

static int fs_open(lfs_file_t *f, const char *name, int mode)
{
	calls = 0;
	during_open = (mode & LFS_O_APPEND) != 0;
	int rc = lfs_file_open(&fs, f, name, mode);
	if (during_open) {
		flip = -1;
	}
	during_open = 0;
	return rc;
}

static int fs_close(lfs_file_t *f)
{
	int rc = lfs_file_close(&fs, f);
	if (fail_close) {
		fail_close = 0;
		return -EIO;
	}
	return rc;
}

static int fs_read(lfs_file_t *f, void *buf, size_t n)
{
	int rc = lfs_file_read(&fs, f, buf, n);
	if (wrong_read && rc > 0) {
		((uint8_t *)buf)[0] ^= 1;
		wrong_read--;
	}
	return rc;
}

#include "storage.inc"

typedef int (*append_fn)(const struct record *, const uint8_t *);
static int append(append_fn fn, uint32_t seq)
{
	struct record r = {.seq = seq};
	uint8_t data[RECORD_SIZE] = {0x47, 0x53, 1, 0x4d};

	memcpy(data + 8, &seq, sizeof(seq));
	return fn(&r, data);
}

static int verify(unsigned count)
{
	lfs_file_t f;
	assert(!lfs_file_open(&fs, &f, NAME, LFS_O_RDONLY));
	int ok = lfs_file_size(&fs, &f) == (int)(count * RECORD_SIZE);
	for (unsigned i = 0; ok && i < count; i++) {
		uint8_t expected[RECORD_SIZE] = {0x47, 0x53, 1, 0x4d}, got[RECORD_SIZE];
		memcpy(expected + 8, &i, sizeof(i));
		ok = lfs_file_read(&fs, &f, got, sizeof(got)) == RECORD_SIZE &&
		     !memcmp(got, expected, sizeof(got));
	}
	assert(!lfs_file_close(&fs, &f));
	return ok;
}

static int sweep(append_fn fn, unsigned count)
{
	int injected = 0, bad = 0, silent = 0, shorter = 0, longer = 0;
	for (int i = 0; i < 128; i++) {
		memcpy(media, saved, sizeof(media));
		assert(!lfs_mount(&fs, &cfg));
		verified_size = count * RECORD_SIZE;
		flipped = 0;
		flip = i;
		int rc = append(fn, count);
		injected += flipped;
		assert(!lfs_unmount(&fs));
		assert(!lfs_mount(&fs, &cfg));
		if (!verify(count + 1)) {
			struct lfs_info info;
			assert(!lfs_stat(&fs, NAME, &info));
			shorter += info.size < (count + 1) * RECORD_SIZE;
			longer += info.size > (count + 1) * RECORD_SIZE;
			bad++;
			silent += !rc;
		} else {
			assert(!rc);
		}
		assert(!lfs_unmount(&fs));
	}
	printf("start=%u injected=%d mismatches=%d shorter=%d longer=%d false_success=%d\n",
	       count, injected, bad, shorter, longer, silent);
	assert(injected > 0);
	return bad;
}

static void copy_faults(unsigned count, int mode)
{
	media_read = rd;
	cfg.read = mode ? checked_read : rd;
	repeated = mode == 2;
	int injected = 0, mismatch = 0, detected = 0;
	for (int i = 0; i < 512; i++) {
		memcpy(media, saved, sizeof(media));
		assert(!lfs_mount(&fs, &cfg));
		verified_size = count * RECORD_SIZE;
		hits = reads = 0;
		target = i;
		int rc = append(lfs_append, count);
		target = -1;
		assert(!lfs_unmount(&fs));
		if (!hits) {
			break;
		}
		injected++;
		assert(!lfs_mount(&fs, &cfg));
		if (!verify(count + 1)) {
			mismatch++;
			detected += rc != 0;
		}
		assert(!lfs_unmount(&fs));
	}
	printf("COW start=%u injected=%d mismatches=%d detected=%d\n",
	       count, injected, mismatch, detected);
	assert(injected && mismatch == detected);
	if (mode == 1) {
		assert(read_disagreements && !mismatch);
	}
	cfg.read = rd;
	repeated = 0;
}

int main(void)
{
	struct record last;
	bool have;
	memset(slots, 255, sizeof(slots));
	slots[0] = 0; /* torn first slot, then a hole, then a valid record */
	slots[80] = 0x47;
	slots[81] = 42;
	assert(!mirror_scan(&last, &have) && have && last.seq == 42);
	assert(mirror_valid == 1 && mirror_write_idx == 3 && mirror_prefix == 1);
	memset(media, 255, sizeof(media));
	assert(mount_records() == -EFAULT && !format_count);
	mirror_valid = 0;
	media[sizeof(media)-1] = 0;
	assert(mount_records() == -EFAULT && !format_count);
	media[sizeof(media)-1] = 255;
	mount_err = -EIO;
	assert(mount_records() == -EIO && !format_count);
	mount_err = 0;
	assert(!mount_records() && format_count == 1 && mp.flags == FS_MOUNT_FLAG_NO_FORMAT);
	assert(!lfs_unmount(&fs));
	memset(media, 255, sizeof(media));
	memcpy(media, "Overall Test: PASS\0", 20);
	media[20] = 0;
	assert(mount_records() == -EFAULT && format_count == 1);
	media[20] = 255;
	assert(!mount_records() && format_count == 2);
	fail_close = 1;
	assert(!append(lfs_append, 0) && verify(1) && fsst.retry_ok == 1);
	wrong_read = 1;
	assert(!append(lfs_append, 1) && verify(2) && fsst.retry_ok == 2);
	wrong_read = 3;
	assert(append(lfs_append, 2) && verify(2) && fsst.lost == 1);
	assert(!lfs_unmount(&fs));
	puts("PASS mirror gap, blank-only mount, late close error, transient and persistent read errors");
	memset(media, 255, sizeof(media));
	assert(!lfs_format(&fs, &cfg) && !lfs_mount(&fs, &cfg));
	assert(append(lfs_append, 3) == STORAGE_ERR_SILENT);
	assert(!lfs_unmount(&fs));
	unsigned counts[] = {40, 75, STORAGE_SEGMENT_SLOTS - 1};
	for (unsigned j = 0; j < ARRAY_SIZE(counts); j++) {
		verified_size = 0;
		memset(media, 255, sizeof(media));
		assert(!lfs_format(&fs, &cfg) && !lfs_mount(&fs, &cfg));
		for (unsigned i = 0; i < counts[j]; i++) {
			assert(!append(lfs_append, i));
		}
		assert(!lfs_unmount(&fs));
		memcpy(saved, media, sizeof(media));
#ifdef COMPARE
		printf("previous ");
		assert(sweep(old_append, counts[j]) > 0);
#endif
		printf("current  ");
		assert(!sweep(lfs_append, counts[j]));
		for (int mode = 0; mode <= 2; mode++) {
			printf("mode=%d ", mode);
			copy_faults(counts[j], mode);
		}
	}
}
