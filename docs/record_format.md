---
layout: guide
---
# SnowGauge record format (v1) and storage layout

Source of truth: `firmware/src/record.h` (layout), `firmware/src/storage.h`
(where records live). Decoder: `tools/decode_records.py`.

## One record = 40 bytes, little-endian

| off | size | field | unit / meaning |
|---:|---:|---|---|
| 0 | 2 | magic | `0x5347` (`"SG"` as bytes) |
| 2 | 1 | version | 1 |
| 3 | 1 | flags | see below |
| 4 | 4 | epoch | UTC seconds; 0 = clock was unset |
| 8 | 4 | seq | zero-based sequence since provisioning or the last maintenance erase |
| 12 | 2 | dist_median_cm | median of valid LiDAR samples (TSD20: mm rounded to cm); 65535 = none valid |
| 14 | 2 | dist_var_cm2 | variance (clamped to 65535); 65535 = none valid |
| 16 | 2 | strength | TFmini signal-strength median; **0 on the TSD20** (no strength output) |
| 18 | 2 | n_frames | checksum-good frames in the burst (N=100 nominal) |
| 20 | 2 | n_valid | frames used for the distance statistics |
| 22 | 2 | n_out_of_range | sentinel (TFmini 0/65535 cm, TSD20 50000 mm) + saturated + weak-signal frames |
| 24 | 2 | tilt | 0.01°, angle between gravity and the LiDAR optical axis (deviation from nadir; definitions and figure: [取付姿勢と座標系](coordinate_system.md)); -32768 = IMU failed. Optical axis in the IMU frame = build option `SNOWGAUGE_SENSOR_AXIS`: **−Y** for the vertical PCB in the enclosure (USB left, sensor terminal J2 up; firmware from 2026-09-11 on), +Y for the 2026-09-07…09-11 mount (USB right), ±Z (board normal) for a flat board and for all earlier firmware |
| 26 | 2 | pitch | 0.01°, signed component of the deviation toward IMU +X (in the PCB plane, toward the USB side) |
| 28 | 2 | roll | 0.01°, signed component toward IMU +Z (out of the PCB plane, component side) in the ±Y builds; toward +Y in the Z build |
| 30 | 2 | imu_temp | 0.1 °C, signed (environment proxy) |
| 32 | 2 | lidar_temp | 0.1 °C, signed; TFmini *chip* temperature (50–75 °C is normal); **-32768 on the TSD20** |
| 34 | 2 | vbat_start_mv | battery right after the sensor rail settled |
| 36 | 2 | vbat_end_mv | battery under sensor load, just before the rail is cut |
| 38 | 2 | crc16 | Zephyr `crc16_ccitt()`: reflected CCITT (poly 0x8408, i.e. 0x1021 bit-reversed), init 0xFFFF, no final XOR, over bytes 0–37 |

Flags (bit set = true):

| bit | name | meaning |
|---:|---|---|
| 0 | TIME_SYNCED | clock had been set from outside (shell / BLE) since boot |
| 1 | TIME_ESTIMATED | clock was restored from the newest record at boot; timestamps are *monotonic but offset* until the next sync |
| 2 | LIDAR_OK | at least one valid distance sample |
| 3 | TILT_OK | IMU read succeeded |
| 4 | MANUAL | triggered from the shell / BLE, not the schedule |
| 5 | FIRST_AFTER_BOOT | first record after a reset (a reset marker for the analysis) |
| 6 | SENSOR_TSD20 | written by the TSD20 firmware variant (`overlay-tsd20.conf`); clear = TFmini Plus. `strength` and `lidar_temp` carry no information when set |
| 7 | RETRIED | the sensor gave no frames at all; it was power-cycled once (1 s off, TSD20: explicit stop → start) and the capture repeated. The statistics are from the second attempt |

Neither time flag set and epoch = 0: the clock had never been set and there
was no previous record to restore from.

Snow depth is *not* stored; it is computed offline from the ZERO reference
(spec §4.5): `depth = (d0 - dist_median) * cos(tilt)`.

## Where records live

1. **Primary: LittleFS on the 2 MB QSPI flash**, mounted at `/lfs1` (the path nRF Connect Device Manager hard-codes).
   Record files use `rec_YYYYMM_NNNNNNNN.bin` or `rec_notime_NNNNNNNN.bin`.
   The suffix is the lowercase hexadecimal sequence number divided by 96
   (integer division). The month is UTC. A segment holds at most 96 fixed
   40-byte records. Old `rec_YYYYMM.bin` and `rec_notime.bin` files remain
   readable and are never appended to by new builds. List both with SMP
   group 64, command 2, then use the standard file download. The application
   verifies the whole active segment before accepting each append.
2. **Mirror: internal flash partition `mirror_partition`** (0x9F000–0xEC000,
   308 kB = 7,884 records ≈ 2.7 years at 8/day). Raw append-only 40-byte
   slots, written and read back before the LittleFS append. Used to restore the
   clock estimate and the sequence counter after a reset, for the shell
   `rec dump`, and as the fallback if the QSPI file system is unusable.
   When it is full, records keep going to LittleFS only.
3. **Boot log `/lfs1/boot.log`** (text, one line per boot, rotated to
   `boot.log.1` at 8 kB, retained across maintenance): `[~]<time> boot=<n> cause=<power/brownout|pin|software|watchdog|lockup|fatal> fatal=<none|cpu-exception|stack-overflow|oops|panic|…> hw=<hwinfo flags> fw=<sensor>[ HALTED]`.
   `~` marks an estimated clock, `boot=n` the consecutive-reset count (1 = clean start).
   Download it with the record files when a device has been misbehaving.

Internal flash layout (overrides the board's UF2 default; the bootloader
regions are untouched):

| address | size | use |
|---|---:|---|
| 0x00000 | 156 kB | Adafruit bootloader / SoftDevice area |
| 0x27000 | 480 kB | application |
| 0x9F000 | 308 kB | `mirror_partition` |
| 0xEC000 | 32 kB | `storage_partition` (settings; calibration data later) |
| 0xF4000 | 48 kB | bootloader UF2 area |

## Clock

The nRF52840 has no calendar RTC. Zephyr's emulated RTC (`rtc-emul`,
ticking from the 32.768 kHz crystal) sits behind the `rtc` alias; it is what
the shell `time` command and, later, the mcumgr `datetime` command set.
The clock is lost on reset: at boot the firmware re-seeds it from the newest
record and marks records TIME_ESTIMATED until the next external sync.

## Shell

Bench shell commands (`rec`, `time`, `cfg`, `cal`, …) are listed in [firmware/README.md](https://github.com/0kam/SnowGauge/blob/main/firmware/README.md).

## Offline decoding

```bash
python3 tools/decode_records.py rec_202612.bin rec_202701.bin > records.csv
```

Bad or torn records are skipped with a message on stderr; the decoder
re-synchronises on the next magic word.

## CSV export (Web Bluetooth page, `docs/app/`)

One row per record, one header row, UTF-8, no comment lines (`pandas.read_csv`
ready). Site columns repeat on every row so files from several loggers can be
concatenated. Missing values are empty.

```
device_id, site_name, lat, lon, alt_m, tz_offset_min,
time_utc, time_local, seq, flags,
dist_cm, dist_var_cm2, strength, n_frames, n_valid, n_out_of_range,
tilt_deg, pitch_deg, roll_deg, imu_temp_c, lidar_temp_c,
vbat_start_mv, vbat_end_mv,
d0_cm, theta0_deg, snow_depth_cm
```

- `time_utc` = `YYYY-MM-DDTHH:MM:SSZ`; `time_local` = ISO 8601 with the site
  offset (`+09:00`), offset from the device setting `sg/sched/tz_min`.
- `flags` = `|`-joined names (see the flag table above).
- `d0_cm`, `theta0_deg` = applicable reference from the downloaded history, taken either on bare ground (ZERO) or from a probed snow depth at installation (`d0 = d + depth / cos(tilt)`);
  `snow_depth_cm = (d0 - dist_cm) * cos(tilt_deg)` (spec §4.5), empty when
  no reference or no valid distance. Raw `dist_cm` stays, so the depth can be
  recomputed with another reference later.
- Site info comes from `/lfs1/site.json` (written by the page: lat, lon,
  alt_m, accuracy_m, source gps/manual, tz_min, tz_name, set_at, name,
  device_id, history[]).

### Reference history

The group 64/1 `cal` byte string contains up to eight little-endian entries,
newest first. Each consists of d0 (u16 cm), tilt (i16 centidegrees), epoch
(u32) and first applicable sequence (u32). A zero d0 clears the reference.
A migrated entry uses 0xffffffff for the sequence, so it can be applied only
to known times at or after the recorded calibration date. Never backfill
older rows with a later reference. The ZIP keeps the download-time settings,
original files, source of each CSV row and reconciliation report.
