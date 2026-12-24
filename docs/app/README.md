# SnowGauge Web Bluetooth page

Single-page app for site visits: sync time / timezone / location, download
records (CSV + raw), change the observation schedule, aim and ZERO the sensor.
Talks SMP (mcumgr) over Web Bluetooth plus the small calibration GATT service.

- **Public URL: https://0kam.github.io/SnowGauge/app/** (GitHub Pages from `docs/`).
- **Full diagnostics and calibration history require `fw-2026-12-24`.**
  The schedule and calibration services date back to `fw-2026-09-04`.
  Recovery from earlier versions depends on the available commands.
- Version string: `APP_VERSION` in `app.js`, shown in the first panel as
  「アプリ版 YYYY-MM-DDx」. Update it together with the script versions in both HTML pages and the version and cache name in `sw.js` on every release.
- Usage instructions for field staff (Japanese): [`../04_app.md`](../04_app.md).
- Works in Chrome on Android and on PC (Windows/macOS/Linux). iPhone Safari has
  no Web Bluetooth; use a Web-Bluetooth browser app (e.g. Bluefy).
- Must be served over HTTPS (GitHub Pages) or from `localhost`. Installs as a
  PWA and caches itself for offline use in the field (offline-first; a new
  version is picked up on the next online load and applied on the next start).
- Local test: `python3 -m http.server 8787 --directory docs/app` then open
  http://localhost:8787/ in Chrome.

Files: `cbor.js` (CBOR), `smp.js` (generic SMP client: os / fs / settings
groups), `records.js` (decoder, reconciliation, CSV, ZIP), `app.js` (field workflow, settings and calibration), `usb.html` and `usb.js` (read-only USB recovery), `index.html`, `sw.js` + `manifest.webmanifest` (PWA).

Saving files: `saveFiles()` clicks an `<a download>` (Android / PC) and, on iOS,
also offers `navigator.share({files})` plus a copy / new-tab view — WKWebView
browsers such as Bluefy ignore the download attribute silently, so the anchor
alone saves nothing there. The share call needs live user activation, hence the
separate 「共有して保存」 button. CSV is UTF-8 with a BOM and CRLF; the 文字コード picker
(`CSV_ENCODINGS`) also writes Shift_JIS (CP932 table built at run time from
`TextDecoder`, since there is no `TextEncoder` for legacy encodings) because
Excel for Mac reads CSV as Shift_JIS whatever the BOM says. Sheets on Android
reads Latin-1 whatever the file is - no encoding fixes that one.

Reusing for another logger: keep `cbor.js` / `smp.js`, adapt the record schema in
`records.js` and the settings schema and calibration panel in `app.js`.

Demo mode: append `?demo=1` to the URL to populate the page with sample data without a device (used for the README screenshots and for training).

### Recovery and deployment

Use version 2026-12-24a or later **before** installing the segmented firmware.
Earlier pages cannot list the new files. For old firmware the BLE fallback
checks 36 months plus unclocked files. Use USB to read the actual directory.
The normal firmware and both pages have no record erase command.

Run `python3 tools/build_usb.py` at repository root to create the standalone
`SnowGauge-USB.html` for students. Distribute that single file. No local server,
internet connection or Python installation is needed by the student. Tests
run with `node firmware/tests/test_recovery.cjs`.
