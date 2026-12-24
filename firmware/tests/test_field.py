#!/usr/bin/env python3
"""Host regression tests of field firmware, with modeled time, rail and NVS."""
import re
import subprocess
import tempfile
from pathlib import Path

src = Path(__file__).resolve().parents[1] / 'src'


def function(name, fn):
    return re.search(rf'^(?:static )?\w+ {fn}\(.*?^\}}',
                     (src / (name + '.c')).read_text(), re.M | re.S)[0] + '\n'


code = r'''
#include <stdlib.h>
#include <assert.h>
#include <errno.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <sys/types.h>
#include <math.h>
#include "record.h"
#include "config.h"
#include "sensor_rail.h"
#define LOG_INF(...) ((void)0)
#define LOG_ERR(...) ((void)0)
#define LOG_WRN(...) ((void)0)
#define K_MUTEX_DEFINE(n) int n
#define K_FOREVER 0
#define k_mutex_lock(m,t) ((void)(m))
#define k_mutex_unlock(m) ((void)(m))
#define ARRAY_SIZE(x) (sizeof(x)/sizeof((x)[0]))
#define MIN(a,b) ((a)<(b)?(a):(b))
#define BIT(n) (1U<<(n))
#define K_MSEC(x) (x)
#define IS_ENABLED(n) 1
#define atomic_t int
#define atomic_val_t int
#define atomic_inc(v) (++*(v))
#define atomic_get(v) (*(v))
#define CONFIG_SNOWGAUGE_VBAT_MIN_MV 4400
static int64_t now, wake;
static int feeds;
#define wdt_mon_alive(...) (++feeds)
#define k_uptime_get() now
#define k_sleep(t) ((void)0)
#define k_sem_take(s,t) wait_ms(t)
static int wait_ms(int64_t ms) {
    assert(ms <= 3600000);
    if (wake && wake <= now + ms) { now = wake; return 0; }
    now += ms;
    return -EAGAIN;
}
static int start_error, wake_error, adc_error, gpio_errors, captures, failures;
struct k_mutex { int unused; } sensor_lock;
static bool rail_on, stop_pending, pin;
#define uart_wake() wake_error
#define uart_park() 0
#define gpio_pin_set_dt(p,v) set_pin(v)
static int set_pin(int v) {
    if (!v && gpio_errors) { gpio_errors--; return -EIO; }
    pin = v;
    return 0;
}
#define lidar_start() start_error
#define lidar_capture(...) (++captures)
#define lidar_stop() 0
#define battery_read_mv(p) (adc_error ? -EIO : (*(p) = 5200,0))
#define tilt_read(...) 0
static int lock, save_error, bad_read;
static struct app_config cfg;
static unsigned char nvs[2][256];
static size_t lens[2];
static unsigned seq;
#define storage_next_seq() seq
static int settings_save_one(const char *key, const void *v, size_t n) {
    if (save_error) return save_error;
    int i = key[4] - 'a';
    assert(n < sizeof(nvs[0]) && i >= 0 && i < 2);
    lens[i] = n;
    memcpy(nvs[i], v, n);
    return 0;
}
static int settings_delete(const char *key) { lens[key[4]-'a']=0; return 0; }
static ssize_t settings_load_one(const char *key, void *v, size_t n) {
    int i = key[4] - 'a';
    if (bad_read) return -EIO;
    memcpy(v, nvs[i], MIN(n,lens[i]));
    return lens[i];
}
static uint32_t crc32_ieee(const uint8_t *b, size_t n) {
    uint32_t c = ~0u;
    while (n--) {
        c ^= *b++;
        for (int i=0;i<8;i++) c=(c>>1)^((c&1)?0xedb88320U:0);
    }
    return ~c;
}
static int live_on, live_gen, sample;
static struct record readings[2];
#define ble_adv_is_connected() true
#define cal_live_stop() (++live_gen)
#define live_start() 0
#define time_now(p) (*(p) = 1795000000)
#define config_get(c) (*(c) = cfg)
#define app_measure_and_store(manual,m,r) ((void)(m), *(r)=readings[sample++], seq++, 0)
'''
for file, names in [('main', ['wait_changed']), ('sensor_rail', ['sensor_rail_on', 'sensor_rail_off']),
                    ('measure', ['measure_once'])]:
    for fn in names:
        code += function(file, fn)

config = (src / 'config.c').read_text()
code += config[config.index('struct cal_log {'):config.index('int config_init(void)')]
code += function('config', 'config_set_cal')
code += function('cal_gatt', 'reference_ok') + function('cal_gatt', 'take_reference')
code += r'''
int main(void) {
    for (int hours=1; hours<=24; hours++) {
        now = 0; feeds = 0;
        assert(!wait_changed(hours*3600));
        assert(now == hours*3600000 && feeds == hours);
    }
    now=0; wake=900000;
    assert(wait_changed(10800) && now == 900000);
    struct measurement m;
    wake_error=-EIO;
    assert(measure_once(&m) && !pin && !rail_on);
    wake_error=0; start_error=-EIO;
    assert(measure_once(&m) && !pin);
    start_error=0; adc_error=1;
    assert(!measure_once(&m) && !pin && !captures && m.lidar_ret == -ENOTSUP);
    adc_error=0; gpio_errors=2;
    assert(!measure_once(&m) && !pin && captures == 1);
    gpio_errors=3;
    assert(measure_once(&m) && pin && rail_on && stop_pending);
    assert(!sensor_rail_off() && !pin);
    puts("PASS bounded 1-24h waits, sync interrupt, UART/start/ADC/GPIO failures");

    cfg.cal_d0_cm=11; cfg.cal_theta0_cdeg=153;
    load_history();
    assert(history.count == 1 && history.entries[0].first_seq == UINT32_MAX);
    save_error=-ENOSPC;
    assert(config_set_cal(318,247,100) == -ENOSPC && cfg.cal_d0_cm == 11);
    save_error=0;
    assert(!config_set_cal(318,247,100));
    bad_read=1;
    assert(config_set_cal(777,0,123) == -EIO && cfg.cal_d0_cm == 318);
    bad_read=0;
    memset(&history,0,sizeof(history)); load_history();
    assert(cfg.cal_d0_cm==318 && cfg.cal_theta0_cdeg==247 && cfg.cal_set_epoch==100);
    assert(!config_set_cal(319,248,101));
    nvs[0][10] ^= 1; memset(&history,0,sizeof(history)); load_history();
    assert(cfg.cal_d0_cm==318);
    struct record good = {.flags=12,.n_valid=95,.n_frames=100,.dist_median_cm=321,.tilt_cdeg=221};
    readings[0]=readings[1]=good;
    readings[1].dist_median_cm=11; sample=0;
    assert(take_reference(0,321,NULL,NULL)==-ERANGE && cfg.cal_d0_cm==318);
    readings[0]=readings[1]; sample=0;
    assert(take_reference(0,0,NULL,NULL)==-ERANGE && cfg.cal_d0_cm==318);
    readings[0]=readings[1]=good; sample=0;
    readings[0].n_valid=4;
    assert(take_reference(0,321,NULL,NULL)==-ENODATA && cfg.cal_d0_cm==318);
    readings[0]=good; readings[1].dist_median_cm=324; sample=0;
    assert(take_reference(0,321,NULL,NULL)==-ERANGE && cfg.cal_d0_cm==318);
    readings[1]=good; sample=0;
    assert(!take_reference(0,321,NULL,NULL) && sample==2 && cfg.cal_d0_cm==321);
    assert(history.entries[0].first_seq==seq && history.entries[1].d0==318);
    puts("PASS legacy ZERO, NVS fail/readback/restart/CRC rollback, preview and double-capture guards");
}
'''
with tempfile.TemporaryDirectory() as tmp:
    d = Path(tmp)
    (d / 'zephyr').mkdir()
    (d / 'zephyr/kernel.h').write_text('#pragma once\ntypedef int k_timeout_t;\n')
    (d / 'field.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-Wall', '-Werror', '-O2', '-I', d, '-I', src,
                    d / 'field.c', '-lm', '-o', d / 'field'], check=True)
    subprocess.run([d / 'field'], check=True)
