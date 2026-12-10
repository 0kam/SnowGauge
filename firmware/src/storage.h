/*
 * Record storage (spec section 4.3 step 4 / 12.1).
 *
 *  primary : LittleFS on the 2 MB QSPI flash (P25Q16H), one file per month
 *            "/lfs1/rec_YYYYMM.bin" (or "/lfs1/rec_notime.bin" while the
 *            clock is unset), records appended back to back. These files
 *            are what mcumgr fs download fetches over BLE.
 *  mirror  : raw append-only slots in the internal flash partition
 *            `mirror_partition` (~7,800 records, > 2 years at 8/day).
 *            Survives a corrupt / dead QSPI, seeds the clock and the
 *            sequence counter after a reset, and backs the shell dump.
 *
 * The QSPI driver uses runtime PM (deep power-down between accesses), so
 * nothing here has to manage the flash power state.
 */
#ifndef SNOWGAUGE_STORAGE_H
#define SNOWGAUGE_STORAGE_H

#include <stdint.h>
#include <stdbool.h>
#include <errno.h>

#include "record.h"

/* Mount the file system, scan the mirror, restore clock + sequence. */
int storage_init(void);

/* Append to LittleFS and the mirror. Returns 0 if at least the primary succeeded. */
int storage_append(const struct record *r);

/* Records stored since the last erase (as counted at boot + appended since). */
uint32_t storage_record_count(void);

/* Sequence number the next record will get. */
uint32_t storage_next_seq(void);

/* Mirror access: idx 0 = oldest. Returns -ENOENT past the end, -EBADMSG for a bad slot. */
int storage_mirror_read(uint32_t idx, struct record *r);
uint32_t storage_mirror_count(void);
/*
 * Raw mirror slots for the BLE read-out (smp_mgmt.c): copies up to `n` slots
 * starting at `slot` and returns how many were read (0 past the end), or a
 * negative errno. `*used` (optional) gets the number of written slots.
 */
int storage_mirror_read_raw(uint32_t slot, uint8_t *buf, uint32_t n, uint32_t *used);
uint32_t storage_mirror_capacity(void);

/* Newest stored record (from the mirror). -ENOENT if none. */
int storage_last_record(struct record *r);

/* Whether LittleFS is mounted (primary storage usable). */
bool storage_fs_ok(void);

/* Print the record files ("name size"). */
int storage_list_files(void (*out)(void *ctx, const char *fmt, ...), void *ctx);

/* Delete all record files, boot.log and erase the mirror. Sequence restarts at 0. */
int storage_erase_all(void);

/*
 * LittleFS append diagnostics (field units lost hours of records from the
 * record file while the mirror kept them). Every append is checked: an error
 * code, or a "successful" write that did not grow the file (silent loss),
 * counts as a failure and is retried after 0 ms and 1 s. The counters are
 * persisted in the settings key sgs/fsfail and cleared by storage_erase_all().
 */
struct storage_fs_stats {
	uint32_t fails;      /* appends whose first attempt failed */
	uint32_t silent;     /* ... of which the write reported OK but the file did not grow */
	uint32_t retry_ok;   /* recovered by a retry */
	uint32_t lost;       /* every attempt failed: record is in the mirror only */
	int32_t last_err;    /* error of the latest failed first attempt */
	uint32_t last_seq;   /* record seq of that failure */
	uint32_t last_epoch; /* record time of that failure (0 = clock unset) */
	uint32_t first_seq;  /* seq of the first failure since the counters were cleared */
};

/* Load the persisted counters (after the settings subsystem is up). */
void storage_stats_load(void);
void storage_fs_stats_get(struct storage_fs_stats *out);

/* Distinct error for the silent-loss case (write OK, file size unchanged). */
#define STORAGE_ERR_SILENT (-EILSEQ)

/*
 * Boot log: one text line per boot in "/lfs1/boot.log" (diag.c). Rotated to
 * boot.log.1 past STORAGE_BOOTLOG_MAX bytes. -ENODEV while not mounted.
 */
#define STORAGE_BOOTLOG_PATH "/lfs1/boot.log"
#define STORAGE_BOOTLOG_MAX 8192
int storage_bootlog_append(const char *line);
int storage_bootlog_print(void (*out)(void *ctx, const char *fmt, ...), void *ctx);

#endif /* SNOWGAUGE_STORAGE_H */
