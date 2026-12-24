# SnowGauge firmware

Zephyr / nRF Connect SDK application for the Seeed XIAO nRF52840 Sense on
SnowGauge PCB v1.2 (or the equivalent breadboard, `docs/breadboard_guide.html`).

- SDK: **nRF Connect SDK v3.4.0** (installed with `nrfutil sdk-manager`)
- Board target: `xiao_ble/nrf52840/sense`
- Pin map source of truth: [`pcb/README.md`](../pcb/README.md)
- User-facing docs (Japanese): [`docs/03_firmware.md`](../docs/03_firmware.md) (flashing), [`docs/04_app.md`](../docs/04_app.md) (field app), [`docs/05_data.md`](../docs/05_data.md) (data)

## Status: step 5 verified (2026-09-07) — TSD20 sensor variant runs on the breadboard; steps 1–4d complete and verified (32 µA sleep incl. adv)

| Module | File | Purpose |
|---|---|---|
| Sensor rail | `src/sensor_rail.c` | D10 = SENSOR_EN. Parks the sensor UART (pins Hi-Z) *before* cutting the rail (ghost-power countermeasure); calls `lidar_start()` once the rail is up |
| LiDAR | `src/lidar.h`, `src/lidar.c` | Sensor abstraction: interrupt-driven UART receiver, N-sample burst → median / variance / quality counters. Sets the baud rate at run time from the backend. Backend chosen by the Kconfig choice `SNOWGAUGE_SENSOR` |
| TFmini Plus | `src/tfmini.c` | Default backend: 9-byte frames, cm, strength + chip temperature, 115200 baud, frame-rate / save commands |
| TSD20 | `src/tsd20.c` | `overlay-tsd20.conf` backend: 4-byte frames, mm → cm, sentinel 50000, no strength / temperature, 460800 baud, "start ranging" after the rail settles, frame-rate command. Protocol: `docs/tsd20_protocol.md` |
| Battery | `src/battery.c` | A0 via SAADC (gain 1/6, 40 µs acquisition for the 500 kΩ source). Valid only while the rail is on; Vbat = node × 2 |
| Tilt | `src/tilt.h`, `src/tilt_lsm6dsl.c` | `TiltSensor` abstraction; LSM6DS3TR-C implementation (accel only, 52 Hz burst, powered down between reads). Deferred init: the board's regulator delay is too short for the chip. Tilt = angle between gravity and the LiDAR axis in the IMU frame: **−Y** (PCB vertical in the enclosure: USB left, sensor terminal J2 up; default since 2026-09-11), +Y (the 2026-09-07 mount, USB right) or ±Z (flat board, `overlay-flat.conf`); definitions and figure in `docs/coordinate_system.md` |
| Measure | `src/measure.c` | tilt → rail on → Vbat → N frames → Vbat → rail off; `sensor_lock` mutex shared with the calibration live mode. 0 frames → one power-cycle retry (`CONFIG_SNOWGAUGE_LIDAR_RETRY`, 1 s off, TSD20 gets stop → start), record flag RETRIED |
| Power | `src/power.c` | Green LED pulse; checks that the QSPI flash runs under runtime PM (deep power-down between accesses) |
| USB PM | `src/usb_pm.c` | USB device enabled only while VBUS is present (board default keeps HFXO+USBD on: 1.8 mA) |
| Record | `src/record.c` | 40-byte record v1 encode/decode with CRC-16 (`docs/record_format.md`); flag bit 6 marks records from the TSD20 build |
| Storage | `src/storage.c` | Internal mirror first, then a checked QSPI append (up to 96 slots per segment). Both stores seed the sequence counter and clock. |
| Clock | `src/timekeeping.c` | Emulated RTC behind the `rtc` alias; UNSET / ESTIMATED / SYNCED state. Checkpoint in NVS (`sgt/epoch`) every `CONFIG_SNOWGAUGE_TIME_SAVE_MIN` (60) and 2 s after every external sync; at boot the later of the newest record and the checkpoint seeds the estimate |
| Config | `src/config.c` | Schedule and time zone in `sg/sched/*`. Calibration history alternates between `sgz/a` and `sgz/b`. Legacy `sg/cal/*` is read-only over SMP. |
| BLE adv | `src/ble_adv.c` | Connectable advertising 1–2 s, name `SG-TFM-XXXX` (TSD20 build: `SG-TSD-XXXX`), Manufacturer Data with Vbat / record count / last distance / flags (layout in `ble_adv.h`); restarts advertising after a disconnect |
| SMP | `src/smp_mgmt.c` | Clock, read-only record files, site.json upload and schedule settings. Read group 64 over BLE or USB for mirror, diagnostics and record manifest. |
| Calibration GATT | `src/cal_gatt.c` | Custom service (UUIDs in `cal_gatt.h`): live notify (dist/strength/tilt/vbat/quality, 5 min timeout, stops on disconnect), control write (live on/off, ZERO, reference from probed depth, checked preview), status read (d0/θ0/set epoch/live/busy/seq) on its own work queue |
| Diag | `src/diag.c` | Reset cause (hwinfo, cleared after reading), consecutive-reset counter in NVS (`sgd/boots`; GPREGRET2 is wiped by a watchdog reset, measured 2026-09-07), fatal reason in GPREGRET2 (soft reset only), hold-off, measurement halt past `CONFIG_SNOWGAUGE_BOOT_MAX_RESETS` resets, one line per boot in `/lfs1/boot.log`; `k_sys_fatal_error_handler` reboots on exceptions/panics instead of halting |
| Watchdog | `src/wdt_mon.c` | nRF52 WDT (`CONFIG_SNOWGAUGE_WDT_TIMEOUT_S` = 120 s, runs in sleep) fed by a supervisor on the system work queue only while the scheduler loop (2 h), a running measurement (60 s) and BLE advertising are all alive |
| Shell | `src/shell_cmds.c` | Bench commands over USB CDC ACM (table below) |

Phone / PC UI: the Web Bluetooth page at **https://0kam.github.io/SnowGauge/app/** (source `docs/app/`, see `docs/app/README.md`). Bench SMP from the Mac: `tools/smp_datetime.py` (pip install smpclient); shell scripting: `tools/sgshell.py` (pyserial). Sleep-current results: `../docs/measurements/2026-09-03_breadboard_current.md`. The TSD20 variant (step 5) was verified on the breadboard on 2026-09-07 (U2 = NJU7223F33, `docs/breadboard_guide_tsd20.html`): 100 frames / 499 ms, 0 checksum errors, records flagged SENSOR_TSD20, one measurement = 0.0098 mAh, sleep 36 µA (`docs/measurements/2026-09-07_tsd20_breadboard_current.md`). The TFmini build after the lidar refactor was re-verified the same day (100 frames / 1010 ms, name `SG-TFM-XXXX`). Details in `docs/tsd20_protocol.md`.

## Prebuilt binaries

[fw-2026-12-24](https://github.com/0kam/SnowGauge/releases/tag/fw-2026-12-24) contains normal builds for both sensors. Update the [field app](https://0kam.github.io/SnowGauge/app/) to **2026-12-24a** or later before upgrading any board. Older clients cannot enumerate segmented files. Save and inspect an archive from the existing firmware first.

| Sensor | UF2 (drag and drop) | Serial DFU (macOS 26) | Application HEX (0x27000) |
|---|---|---|---|
| TFmini Plus (`SG-TFM`) | `snowgauge_fw_2026-12-24.uf2` | `snowgauge_fw_2026-12-24_dfu.zip` | `snowgauge_fw_2026-12-24.hex` |
| TSD20 (`SG-TSD`) | `snowgauge_fw_2026-12-24_tsd20.uf2` | `snowgauge_fw_2026-12-24_tsd20_dfu.zip` | `snowgauge_fw_2026-12-24_tsd20.hex` |

DFU packages use `--sd-req 0xFFFE`. Both builds have `CONFIG_SNOWGAUGE_MAINTENANCE` disabled. See [flashing instructions](../docs/03_firmware.md) and [read-only recovery](../docs/06_usb_recovery.md). `SHA256SUMS` covers all six firmware assets and the standalone `SnowGauge-USB.html`.

## Build

One-time: install nrfutil and the SDK (already done on the dev Mac; `~/.local/bin/nrfutil`).

```bash
nrfutil sdk-manager install v3.4.0
```

Build inside the SDK toolchain environment. `west` must be started from the SDK workspace (`/opt/nordic/ncs/v3.4.0`), so pass absolute paths:

```bash
cd /opt/nordic/ncs/v3.4.0 && nrfutil sdk-manager toolchain launch --ncs-version v3.4.0 -- west build -d "$REPO/firmware/build" -b xiao_ble/nrf52840/sense "$REPO/firmware"
```

Add `-p` after `west build` for a pristine rebuild; `-- -DEXTRA_CONF_FILE=overlay-auto60.conf` builds the bench variant that measures every 60 s. Output: `firmware/build/firmware/zephyr/zephyr.uf2` and `zephyr.hex` (sysbuild layout).

Host regression check: run `python3 firmware/tests/test_regressions.py` from the repository root (Python 3 and `cc` required). It runs the firmware functions with stubbed hardware/settings to check reset backoff, BLE wakeups, measurement success and settings errors; it does not validate hardware timing or brown-outs.

The [storage fault tests](../docs/measurements/2026-12-24_qspi_storage.md) use the SDK's LittleFS sources on a RAM-backed flash model. Run `python3 firmware/tests/test_storage.py /opt/nordic/ncs/v3.4.0/modules/fs/littlefs` or add `--compare feaf308` to compare the December 10 firmware.

**Sensor variants** (Kconfig choice `SNOWGAUGE_SENSOR`, same board overlay, same pins):

| Build | Sensor / U2 | Extra args | BLE name |
|---|---|---|---|
| default | TFmini Plus / NJU7223F50 (5 V) | none | `SG-TFM-XXXX` |
| TSD20 | PONO TSD20 / NJU7223F33 (3.3 V) | `-- -DEXTRA_CONF_FILE=overlay-tsd20.conf` (use a separate build dir, e.g. `-d firmware/build-tsd20`) | `SG-TSD-XXXX` |

`overlay-flat.conf` selects the flat-board tilt axis (IMU Z) for a breadboard lying on the bench; without it a flat board reads tilt ≈ 90°. The previous vertical mount (USB right) is `CONFIG_SNOWGAUGE_SENSOR_AXIS_POS_Y=y` in a conf fragment of its own. Both overlays can be combined: `-DEXTRA_CONF_FILE="overlay-tsd20.conf;overlay-auto60.conf"`. A TSD20 build on a TFmini board (or vice versa) is harmless but reads no distance (`lidar info` shows which variant is running).

## Flash (stock Adafruit bootloader, no debugger needed)

The app is linked at 0x27000, after the Adafruit bootloader, so the bootloader is preserved and the board can always be re-flashed.

**UF2 (Windows / Linux / older macOS):** disconnect the battery (**never USB and battery at the same time** unless jumper ⑩ is pulled — see the breadboard guide), connect USB-C, double-tap reset, copy `firmware/build/firmware/zephyr/zephyr.uf2` onto the `XIAO-SENSE` drive.

**Serial DFU (needed on macOS 26, which cannot mount the XIAO's UF2 drive):**

```bash
pip install adafruit-nrfutil
adafruit-nrfutil dfu genpkg --dev-type 0x0052 --sd-req 0xFFFE --application firmware/build/firmware/zephyr/zephyr.hex snowgauge.zip
```

Put the board in the bootloader (double-tap reset, or type `dfu` in the firmware shell), then:

```bash
adafruit-nrfutil dfu serial --package snowgauge.zip -p /dev/cu.usbmodem* -b 115200 --singlebank
```

`--sd-req 0xFFFE` (any SoftDevice) matters: with `0x00` the bootloader rejects the package and resets mid-transfer.

Release assets are produced from the same build: `zephyr.uf2` and `zephyr.hex` renamed, plus the `genpkg` zip above. The TSD20 build goes into the same release tag as `snowgauge_fw_<date>_tsd20.uf2` / `_tsd20_dfu.zip` / `_tsd20.hex`.

## Shell (USB CDC ACM, prompt `sg:~$ `, 115200)

At startup, LittleFS gets two mount attempts with formatting disabled. Provisioning requires two corruption results, no valid mirror records and an erased flash area (the exact 20-byte factory PASS marker is also accepted). Other failures leave existing media alone and recording continues on the mirror if it has space. Check `rec count` for mount state, used mirror slots and retry counters. If a unit shows missing records, save `rec hex 0`, the monthly and segmented files, `cfg show` and `diag log` before changing firmware or erasing anything. Record erase is excluded from standard builds. An earlier application may occupy part of the mirror region on a reused board.

Open the USB serial port (`/dev/cu.usbmodem*`, `COMx`, `/dev/ttyACM0`) with e.g. `screen`, Tera Term or `tools/sgshell.py`, press Enter for the prompt.

| Command | Purpose |
|---|---|
| `help` | list commands (`cal` and `cfg` present = step 4d firmware) |
| `rail on` / `rail off` / `rail status` | sensor rail (boots OFF; `rail off` parks the UART first) |
| `lidar raw [ms]` | live frames for `ms` (needs `rail on`); TSD20 build prints mm |
| `lidar read [n] [timeout_ms]` | n-frame burst: median / variance (+ strength / temperature on the TFmini) |
| `lidar rate <hz>` / `lidar save` | sensor frame rate (TFmini: volatile until saved; TSD20: no save command) |
| `lidar info` | sensor variant, baud, capture parameters, Vbat guard |
| `lidar bytes [ms]` / `lidar baud <rate>` / `lidar start` / `lidar tx <hex…>` | debug: raw RX hex dump, run-time baud change, send the start-streaming command, send arbitrary bytes |
| `tfmini …` / `tsd20 …` | alias of `lidar` in the matching build (old scripts keep working) |
| `batt` | battery voltage (pulses the rail if it is off) |
| `tilt [n]` | IMU tilt / pitch / roll from n averaged samples |
| `measure` | one full cycle, stored as a record (flag MANUAL), printed as CSV |
| `auto [s]` | bench auto-measurement period (0 = off); overrides the schedule |
| `rec count` / `rec ls` / `rec dump [n]` / `rec hex [n]` | record count + storage state / files on `/lfs1` / newest n records as CSV (0 = all) / raw hex for `tools/decode_records.py --hex` |
| `rec erase ERASE <next-seq>` | Only a dedicated `CONFIG_SNOWGAUGE_MAINTENANCE=y` build accepts this USB shell command. Verify the saved archive and inspect hardware first. Requires both stores ready and the exact next sequence under the write lock. Deletes records and clears the reference. Keeps boot logs. |
| `time [set <epoch>]` | show / set the clock (UTC seconds, `date +%s`); shows synced / estimated / unset |
| `cfg show` | schedule, tz, calibration reference, next scheduled measurement |
| `cfg sched <HH:MM> <HH:MM> <interval_min> [tz_min]` | set the schedule (start == end: all day; start > end: spans midnight; interval 0: off) |
| `cal zero [depth_cm]` | take two measurements (ZERO on bare ground, or from a probed snow depth: `d0 = d + depth/cos(tilt)`) |
| `cal clear` | clear the reference |
| `cal live [off]` | live-mode state; `off` stops it (start only from the BLE page) |
| `ble [adv <min_ms> [max_ms]]` | advertising status / interval (`ble adv 0` stops) |
| `diag [log]` | reset cause / boot counter / last fatal reason; `log` also prints `/lfs1/boot.log` |
| `wdt [stall main\|measure\|ble]` | watchdog supervisor status; `stall` simulates a stuck subsystem (reset within ~150 s) |
| `hang` / `fault` / `panic` | TEST: lock the CPU (watchdog reset after 120 s) / CPU exception / `k_panic()` (both reboot through the fatal handler; `diag` on the next boot shows `fatal=…`) |
| `reboot` | warm reset into the application |
| `dfu` | reboot into the Adafruit bootloader (then run `adafruit-nrfutil dfu serial`) |
| `device list`, `sensor get lsm6ds3tr-c@6a` | Zephyr built-ins (debug) |

Bench test (breadboard STEP 5 / PCB bring-up): `rail status` → `rail on` (sensor node = 5 V with the TFmini LED on / 3.3 V for the TSD20) → `lidar raw 500` → `lidar read 100` → `batt` → `rail off` (sensor node = 0 V) → `measure`. Measured on the breadboard (2026-09-03, 6 V bench supply): `vbat = 5624 mV`, 100 frames / 997 ms, `cksum_err=0`, median 197 cm, strength ~6830, chip temp 65 °C. If the TFmini stays dimly alive with the rail off, the UART is not parked — check that `rail off` returned 0.

Boot behaviour worth knowing on the bench: the first *scheduled* measurement is held off for 10 min × consecutive-reset count (`CONFIG_SNOWGAUGE_BOOT_HOLDOFF_MIN`, multiplier capped at 12); `measure` and `auto` bypass this hold-off. The NVS counter clears after the first attempted sensor rail burst whose record is successfully stored (manual or scheduled), or on BLE connection; elapsed time alone never clears it. This proves the board survived the rail load, not that the sensor returned a valid distance: zero valid frames or capture errors still clear the counter when the record is stored. Bursts skipped by the low-battery guard (`lidar_ret == -ENOTSUP`), measurement-cycle errors and storage failures retain the counter. At `CONFIG_SNOWGAUGE_BOOT_MAX_RESETS` (12), scheduled measurements (including `auto`) halt while BLE keeps advertising (flag MEAS_HALTED). **Rebooting or power-cycling alone does not recover a halted unit.** Connect over BLE to drop the halt and multiplier immediately (the base 10 min hold-off remains), or run a manual `measure` with a non-skipped burst and successfully store its record, then reboot. Counter-clear write failures are logged and retried on the next stored, non-skipped burst or BLE connection. Vbat < 4600 mV skips the TFmini burst. Every boot appends a line to `/lfs1/boot.log` (`diag log`), e.g. `~2026-09-07T10:00:00Z boot=2 cause=watchdog fatal=none hw=0x2 fw=TFmini Plus`.

## Shell output fields

`weak` = strength < 100 (Benewake: unreliable), `sat` = strength 65535 (over-exposed), `invalid` = distance sentinel (TFmini 0 / 65535 cm, TSD20 50000 mm) with acceptable strength, `cksum_err` = frames dropped by checksum. The TSD20 build has no `weak` / `sat` / strength / chip-temperature lines. `var` is the sample variance in cm² over the valid frames.

## Notes / decisions pending

- **No MCUboot / BLE DFU in v1 (decided 2026-09-02, spec v0.11)**: the XIAO ships with the Adafruit UF2 bootloader at 0x0 and installing MCUboot would overwrite it, which needs an SWD probe. The firmware is flashed over USB as UF2 / serial DFU; field updates mean opening the enclosure and plugging in USB (battery disconnected).
- Build reproducibility: the SDK version is pinned here (v3.4.0) and the build uses the SDK's own workspace. There is **no `west.yml` manifest in this repo**; add one for a self-contained workspace when the build moves to CI.
- BLE has no pairing requirement. Nearby clients can change settings. Record erasure is unavailable in normal builds.
- WDT on since 2026-09-07 (120 s). The nRF52 WDT keeps running across a soft reset into the Adafruit bootloader; the bootloader (0.6.1 and later, `lib/sdk11/.../bootloader.c` `wait_for_events()`) feeds a running WDT in its DFU wait loop, so `dfu` + serial DFU keep working. Verify the bootloader version on a new board (it is the USB `bcdDevice` while in bootloader mode: `system_profiler SPUSBDataType`).

## Field reliability changes (2026-12-24)

Deploy the matching [collection app](../docs/app/README.md) first. Preserve the original files before upgrades. Older apps cannot enumerate the new segments. Group 64 is read-only. Command 0 reads slots, command 1 returns storage, time and boot diagnostics with calibration history, command 2 takes `off` (file index) and returns `off`, `name` and `len`. Empty name marks the end. Older settings clients can read the current ZERO via the legacy three keys. The current reference and last seven changes are stored as alternating versioned NVS values with CRC32. Downgrading loses access to that history.

[Storage protocol](../docs/record_format.md) · [USB recovery](../docs/06_usb_recovery.md) · [Tests and limitations](../docs/measurements/2026-12-24_field_reliability.md).
