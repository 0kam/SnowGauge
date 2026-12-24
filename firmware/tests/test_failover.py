#!/usr/bin/env python3
"""Faults in either store, independent sequence/time recovery, maintenance guard."""
from pathlib import Path
import re
import subprocess
import tempfile

src = Path(__file__).resolve().parents[1] / 'src'
text = (src / 'storage.c').read_text()


def fn(name):
    return re.search(rf'^(?:static )?\w+ {name}\(.*?^\}}', text, re.M | re.S)[0] + '\n'


code = r'''
#include <assert.h>
#include <string.h>
#include <stdio.h>
#include <sys/types.h>
#include "storage.h"
#include "diag.h"
#include "timekeeping.h"
#define LOG_INF(...) ((void)0)
#define LOG_WRN(...) ((void)0)
#define LOG_ERR(...) ((void)0)
#define MAX(a,b) ((a)>(b)?(a):(b))
#define K_MUTEX_DEFINE(n) int n
#define k_mutex_lock(m,t) ((void)(m))
#define k_mutex_unlock(m) ((void)(m))
#define K_FOREVER 0
#define LFS_MOUNT_POINT "/lfs1"
#define MAX_FILE_NAME 32
#define FS_DIR_ENTRY_FILE 1
#define fsst_save() ((void)0)
#define settings_save_one(k,v,n) 0
#define config_set_cal(a,b,c) 0
#define flash_area_open(id,p) (*(p)=area_error?NULL:&area,area_error)
#define flash_area_erase(...) (++erased,0)
#define record_encode(r,b) memcpy((b),(r),RECORD_SIZE)
#define fs_dir_t_init(p) ((void)(p))
#define fs_opendir(d,p) 0
#define fs_closedir(d) 0
#define fs_readdir(d,e) ((e)->name[0]=0,0)
#define fs_unlink(f) 0
#define is_record_file(f) true
#define fs_statvfs(p,s) ((void)(s),0)
#define time_get_state() TIME_UNSET
#define time_set(t,f) (restored=(t))
#define diag_boot_info() (&test_boot)
#define mount_records() (++mounts,mount_error)
#define lfs_append(r,b) (++writes,fs_error)
struct fs_dir_t { int z; };
struct fs_dirent { char name[32]; int type; };
struct fs_statvfs { unsigned long f_frsize,f_blocks,f_bfree; };
struct fs_littlefs { struct { int read; } cfg; };
static struct fs_littlefs fs;
static struct {void *fs_data;} mp={&fs},*lfs_mp=&mp;
static int media_read,checked_read;
static struct diag_boot test_boot;
static struct flash_area {size_t fa_size;} area={0x4d000};
static int mounts,writes,erased,programs,area_error,mount_error,fs_error,scan_error;
static uint32_t restored,external_max;
static size_t verified_size;
static struct storage_fs_stats fsst;
static uint8_t flash[0x4d000];
static int flash_area_read(const struct flash_area *a,size_t off,void *dst,size_t len) {
    if (scan_error && off==5*RECORD_SIZE) return -EIO;
    assert(a && off+len<=a->fa_size);
    memcpy(dst,flash+off,len);return 0;
}
static int flash_area_write(const struct flash_area *a,size_t off,const void *buf,size_t n) {
    assert(a && off+n<=a->fa_size && flash[off]==255);
    memcpy(flash+off,buf,n);programs++;return 0;
}
bool record_decode(const uint8_t *b,struct record *r) {
    if (*b!=0x47) return false;
    memset(r,0,sizeof(*r)); memcpy(&r->seq,b+8,4); return true;
}
'''
code += text[text.index('static const struct flash_area *mirror;'):text.index('/* ---- append diagnostics')]
for name in ['note_record', 'slot_blank', 'mirror_scan', 'checkpoint_faults', 'mirror_append']:
    code += fn(name)
code += r'''
static int scan_external(void) {
    struct record r={.seq=external_max,.epoch=1795000000};
    note_record(&r);
    r.seq--;r.epoch=1794900000;note_record(&r);
    external_valid=2;
    return 0;
}
'''
code += fn('storage_init') + fn('storage_append') + fn('storage_erase_all')
code += r'''
static void setup(int n) {
    mount_error=area_error=scan_error=fs_error=programs=mounts=writes=0;
    fs_mounted=fs_scanned=have_newest=false;
    restored=restore_epoch=timed_seq=next_seq=external_valid=0;
    memset(flash,255,sizeof(flash));
    for (int i=0;i<n;i++) {
        flash[40*i]=0x47;memcpy(flash+40*i+8,&i,4);
    }
}
int main(void){
    struct record r={0};
    setup(7884);external_max=7893;
    assert(!storage_init() && next_seq==7894 && restored==1795000000);
    assert(!storage_append(&r) && !programs && writes==1 && r.seq==7894 && faults.next==7895);
    setup(10);external_max=10;
    assert(!storage_init() && next_seq==11);
    assert(!storage_append(&r) && programs==1 && r.seq==11);
    assert(storage_erase_all(11)==-EACCES && !erased);
    for(int i=0;i<2;i++) {
        setup(10);area_error=i?-EIO:0;scan_error=!i;
        assert(!storage_init() && mounts==1 && !mirror);
        assert(!storage_append(&r) && !programs && writes==1 && r.seq==11);
        assert(storage_erase_all(12)==-EACCES && !erased);
    }
    setup(10);mount_error=-EIO;
    assert(!storage_init() && !fs_scanned);
    assert(!storage_append(&r) && programs==1 && !writes && r.seq==10);
    assert(storage_erase_all(11)==-EACCES && !erased);
    setup(10);test_boot.reset=DIAG_RESET_WATCHDOG;test_boot.boot_count=3;
    assert(!storage_init() && !mounts && !fs_scanned);
    setup(0);area_error=mount_error=-EIO;
    assert(storage_init()==-EIO && storage_append(&r) && faults.both_failed==1);
    puts("PASS mirror full, older tail, scan/open/mount failure, watchdog fallback, dual failure, erase guards");
}
'''
with tempfile.TemporaryDirectory() as tmp:
    d = Path(tmp)
    (d / 'zephyr').mkdir()
    (d / 'zephyr/kernel.h').write_text('#pragma once\ntypedef int k_timeout_t;\n')
    (d / 'failover.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-Wall', '-Werror', '-O2', '-I', d, '-I', src,
                    d / 'failover.c', '-o', d / 'failover'], check=True)
    subprocess.run([d / 'failover'], check=True)
