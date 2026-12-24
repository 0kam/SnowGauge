/* Shared by the field app and the offline USB reader. No network or device access. */
'use strict';
const SGData = (() => {
/* 40-byte record v1, see firmware/src/record.h / docs/record_format.md */
const RECORD_SCHEMA = {
  size: 40, magic: 0x5347, version: 1,
  fields: [
    ['epoch', 'u32', 4], ['seq', 'u32', 8],
    ['dist_cm', 'u16', 12, { none: 0xffff }], ['dist_var_cm2', 'u16', 14, { none: 0xffff }],
    ['strength', 'u16', 16], ['n_frames', 'u16', 18], ['n_valid', 'u16', 20], ['n_out_of_range', 'u16', 22],
    ['tilt_deg', 'i16', 24, { scale: 100 }], ['pitch_deg', 'i16', 26, { scale: 100 }], ['roll_deg', 'i16', 28, { scale: 100 }],
    ['imu_temp_c', 'i16', 30, { scale: 10 }], ['lidar_temp_c', 'i16', 32, { scale: 10 }],
    ['vbat_start_mv', 'u16', 34], ['vbat_end_mv', 'u16', 36],
  ],
  flags: { 0: 'time_synced', 1: 'time_estimated', 2: 'lidar_ok', 3: 'tilt_ok', 4: 'manual', 5: 'first_after_boot', 6: 'sensor_tsd20', 7: 'retried' },
};

/* CSV columns (docs/record_format.md) */
const CSV_COLUMNS = ['device_id', 'site_name', 'lat', 'lon', 'alt_m', 'tz_offset_min', 'time_utc', 'time_local', 'seq', 'flags',
  'dist_cm', 'dist_var_cm2', 'strength', 'n_frames', 'n_valid', 'n_out_of_range', 'tilt_deg', 'pitch_deg', 'roll_deg',
  'imu_temp_c', 'lidar_temp_c', 'vbat_start_mv', 'vbat_end_mv', 'd0_cm', 'theta0_deg', 'snow_depth_cm'];

function crc16ccitt(bytes, seed = 0xffff) { // Zephyr crc16_ccitt: reflected, poly 0x8408
  let crc = seed;
  for (const b of bytes) { crc ^= b; for (let i = 0; i < 8; i++) crc = (crc & 1) ? (crc >> 1) ^ 0x8408 : crc >> 1; }
  return crc;
}
function decodeRecords(bytes, schema = RECORD_SCHEMA) {
  const out = []; const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 0, bad = 0;
  while (i + schema.size <= bytes.length) {
    const ok = dv.getUint16(i, true) === schema.magic && bytes[i + 2] === schema.version &&
      dv.getUint16(i + schema.size - 2, true) === crc16ccitt(bytes.subarray(i, i + schema.size - 2));
    if (!ok) { bad++; let j = i + 1; while (j + 1 < bytes.length && !(bytes[j] === 0x47 && bytes[j + 1] === 0x53)) j++; if (j + 1 >= bytes.length) break; i = j; continue; } // magic 0x5347 LE = 'G','S'
    const r = { bytes: bytes.subarray(i, i + schema.size), flags_raw: bytes[i + 3], flags: [] };
    for (const [b, n] of Object.entries(schema.flags)) if (r.flags_raw & (1 << b)) r.flags.push(n);
    for (const [name, type, off, opt] of schema.fields) {
      let v = type === 'u32' ? dv.getUint32(i + off, true) : type === 'u16' ? dv.getUint16(i + off, true) : dv.getInt16(i + off, true);
      if (opt && opt.none !== undefined && v === opt.none) v = null;
      else if (type === 'i16' && v === -32768) v = null;
      else if (opt && opt.scale) v = v / opt.scale;
      r[name] = v;
    }
    out.push(r); i += schema.size;
  }
  return { records: out, bad, skipped: bytes.length - out.length * schema.size };
}
function isoUTC(epoch) { return epoch ? new Date(epoch * 1000).toISOString().slice(0, 19) + 'Z' : ''; }
function isoLocal(epoch, tzMin) {
  if (!epoch) return '';
  const d = new Date((epoch + tzMin * 60) * 1000);
  const s = d.toISOString().slice(0, 19);
  const sign = tzMin < 0 ? '-' : '+', a = Math.abs(tzMin);
  return s + sign + String(Math.floor(a / 60)).padStart(2, '0') + ':' + String(a % 60).padStart(2, '0');
}
function csvEscape(v) { if (v === null || v === undefined) return ''; const s = String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }

function csvText(records, snapshot) {
  const tz = snapshot.tz, s = snapshot.site || {};
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of records) {
    const d = derived(r, snapshot);
    const row = { device_id: snapshot.deviceId, site_name: /^[\s]*[=+@-]/.test(s.name) ? "'" + s.name : (s.name ?? ''), lat: s.lat ?? '', lon: s.lon ?? '', alt_m: s.alt_m ?? '', tz_offset_min: tz,
      time_utc: isoUTC(r.epoch), time_local: isoLocal(r.epoch, tz), seq: r.seq, flags: r.flags.join('|'),
      dist_cm: r.dist_cm, dist_var_cm2: r.dist_var_cm2, strength: r.strength, n_frames: r.n_frames, n_valid: r.n_valid, n_out_of_range: r.n_out_of_range,
      tilt_deg: r.tilt_deg, pitch_deg: r.pitch_deg, roll_deg: r.roll_deg, imu_temp_c: r.imu_temp_c, lidar_temp_c: r.lidar_temp_c,
      vbat_start_mv: r.vbat_start_mv, vbat_end_mv: r.vbat_end_mv, d0_cm: d.d0, theta0_deg: d.theta0, snow_depth_cm: d.depth };
    lines.push(CSV_COLUMNS.map(c => csvEscape(row[c])).join(','));
  }
  return lines.join('\r\n') + '\r\n';   /* CRLF: what spreadsheet apps expect */
}
const filePattern = /^rec_(?:\d{6}|notime)(?:_[a-f0-9]{8})?\.bin$/;
const hex = b => Array.from(b, n => n.toString(16).padStart(2, '0')).join('');
function derived(r, snapshot) {
  // Apply the reference in force then. Unknown epochs before migration stay blank.
  const c = snapshot.history.find(c => c.first != null && c.first !== 0xffffffff
    ? r.seq >= c.first : c.epoch && r.epoch && r.epoch >= c.epoch);
  const valid = c && c.d0 && Number.isFinite(c.theta0);
  const d = { d0: valid ? c.d0 : null, theta0: valid ? c.theta0 : null, depth: null };
  if (valid && r.dist_cm != null && r.tilt_deg != null && r.flags.includes('tilt_ok') && r.flags.includes('lidar_ok'))
    d.depth = +((c.d0 - r.dist_cm) * Math.cos(r.tilt_deg * Math.PI / 180)).toFixed(1);
  return d;
}
// A record's epoch is the end of its burst. Compare automatic observations
// against the next local window; a manual ZERO cannot fill a scheduled slot.
function scheduleGap(prev, now, snapshot) {
  if (!prev || !now) return false;
  if (now <= prev) return true;
  const { start, end, interval, tz } = snapshot;
  if (!interval || start == null || end == null) return false;
  const local = prev + tz * 60;
  const midnight = local - local % 86400;
  const width = ((end - start + 1440) % 1440 || 1440) * 60;
  const step = interval * 60;
  for (const day of [-1, 0, 1]) {
    const open = midnight + day * 86400 + start * 60;
    const slot = open + Math.max(0, Math.floor((local - open) / step) + 1) * step;
    if (slot < open + width || (start !== end && slot === open + width))
      return now + tz * 60 > slot + Math.min(step / 2, 120);
  }
  return false;
}
function check(raw, snapshot, warnings = []) {
  const { status } = snapshot;
  const unique = new Map(), bySeq = new Map();
  let external = 0, internal = 0, duplicate = 0, overlaps = 0, conflicts = 0;
  for (const [name, bytes] of Object.entries(raw)) {
    const mirror = name === 'mirror.bin';
    if (!mirror && !filePattern.test(name)) continue;
    const { records, skipped } = decodeRecords(bytes);
    if (skipped) warnings.push(name + '  CRC不正・空き枠・端数など ' + skipped + ' バイト');
    for (const r of records) {
      if (mirror) internal++; else external++;
      const id = hex(r.bytes);
      const prev = unique.get(id);
      if (prev) {
        if (prev.sources.some(x => (x === 'mirror.bin') === mirror)) duplicate++;
        else overlaps++;
        prev.sources.push(name);
        continue;
      }
      r.sources = [name];
      if (bySeq.has(r.seq)) {
        bySeq.get(r.seq).conflict = r.conflict = true;
        conflicts++;
      }
      bySeq.set(r.seq, r);
      unique.set(id, r);
    }
  }
  const missing = [];
  let next = 0, last, timing = 0;
  for (const seq of [...bySeq.keys()].sort((a,b) => a-b)) {
    if (seq > next) missing.push([next, seq - 1]);
    next = seq + 1;
    const r = bySeq.get(seq);
    if (r.flags.includes('manual') || !r.epoch) continue;
    if (scheduleGap(last, r.epoch, snapshot)) timing++;
    last = r.epoch;
  }
  if (status) {
    if (status.next > next) missing.push([next, status.next - 1]);
    if (next > status.next) warnings.push('本体の次の通番と記録が矛盾しています');
    if (!status.mounted || status.scanned === 0 || status.mirror === 0) warnings.push('本体の保存先に異常があります');
    if (status.external != null && external !== status.external) warnings.push('外部の有効件数が診断値と一致しません');
    if (status.valid != null && internal !== status.valid) warnings.push('内蔵の有効件数が診断値と一致しません');
    if (status.railErrors) warnings.push('センサー電源の異常を検出しました');
    if (status.halted) warnings.push('自動観測が停止しています');
    if (status.bothFailed || status.readErrors || status.lost || status.mirrorFails || status.bad) warnings.push('保存エラーの履歴があります。診断を確認してください');
    if (status.capacity && status.used >= status.capacity) warnings.push('内蔵の控えが満杯です。保守を手配してください');
  }
  const records = [...unique.values()].sort((a,b) => a.seq - b.seq || a.epoch - b.epoch);
  const mirrorOnly = records.filter(r => r.sources.every(n => n === 'mirror.bin')).length;
  const fileOnly = records.filter(r => !r.sources.includes('mirror.bin')).length;
  if (mirrorOnly || fileOnly) warnings.push('内蔵のみ ' + mirrorOnly + ' 件、外部のみ ' + fileOnly + ' 件。両方の原本を保管してください');
  if (duplicate) warnings.push('同じ保存先内の完全重複 ' + duplicate + ' 件を統合');
  if (conflicts) warnings.push('同じ通番に異なる内容 ' + conflicts + ' 件。両方を残しました');
  if (missing.length) warnings.push('通番の欠落 ' + missing.slice(0, 8).map(([a,b]) => a === b ? a : a + '〜' + b).join(', ') + (missing.length > 8 ? ' ほか' : ''));
  if (timing) warnings.push('自動観測時刻の逆転・間隔超過の候補 ' + timing + ' か所（現在の観測設定で比較）');
  if (!records.length) warnings.push('有効な記録がありません');
  if (records.some(r => !r.flags.includes('time_synced'))) warnings.push('未同期の時刻を含みます');
  if (records.some(r => !r.flags.includes('lidar_ok'))) warnings.push('測距できなかった記録を含みます');
  if (records.some(r => !derived(r, snapshot).d0)) warnings.push('適用できる基準が不明な期間は積雪深を空欄にしました');
  if (snapshot.history.some(c => c.d0 && c.d0 < 50)) warnings.push('50 cm未満の基準があります。設置距離を確認してください');
  const summary = '取得 ' + records.length + ' 件（両方一致 ' + overlaps + ' 件、内蔵のみ ' + mirrorOnly + ' 件、外部のみ ' + fileOnly + ' 件）';
  return { records, report: { summary, warnings, missing, duplicate, conflicts, external, internal, overlaps, mirrorOnly, fileOnly } };
}

// Uncompressed ZIP with standards-based CRC32, so the whole recovery can be
// kept together offline. All entry names are generated by this app.
function zip(files) {
  const enc = new TextEncoder(), parts = [], index = [];
  let pos = 0, size = 0;
  const header = n => new DataView(new ArrayBuffer(n));
  for (const [name, value] of Object.entries(files)) {
    const b = typeof value === 'string' ? enc.encode(value) : value;
    const n = enc.encode(name);
    let crc = -1;
    for (const v of b) {
      crc ^= v;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    const h = header(30), c = header(46);
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true); h.setUint16(6, 0x800, true);
    h.setUint16(12, 33, true); // DOS date 1980-01-01, actual time in metadata
    h.setUint32(14, ~crc, true); h.setUint32(18, b.length, true);
    h.setUint32(22, b.length, true); h.setUint16(26, n.length, true);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true);
    new Uint8Array(c.buffer).set(new Uint8Array(h.buffer, 4), 6);
    c.setUint32(42, pos, true);
    parts.push(h, n, b); index.push(c, n);
    pos += 30 + n.length + b.length; size += 46 + n.length;
  }
  const end = header(22);
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, index.length / 2, true); end.setUint16(10, index.length / 2, true);
  end.setUint32(12, size, true); end.setUint32(16, pos, true);
  return new Blob([...parts, ...index, end], { type: 'application/zip' });
}
function archive(raw, snapshot, result, extra = {}) {
  const { records, report } = result;
  const files = {
    'README.txt': '\ufeff' + [snapshot.deviceId, snapshot.collected, report.summary, ...report.warnings,
      '原本と一緒に保管してください。通番が連続していても予定どおり全回観測した保証はありません。'].join('\r\n'),
    'metadata.json': JSON.stringify({ ...snapshot, report }, null, 2),
    'sources.csv': 'seq,epoch,conflict,source\r\n' + records.map(r => [r.seq, r.epoch, r.conflict ? 1 : 0, r.sources.join('|')].join(',')).join('\r\n'),
    ...extra,
  };
  if (records.length) files['SnowGauge.csv'] = '\ufeff' + csvText(records, snapshot);
  for (const [name, bytes] of Object.entries(raw)) files['raw/' + name] = bytes;
  return zip(files);
}
function fileId(snapshot) {
  return snapshot.deviceId.replace(/[^a-zA-Z0-9_-]/g, '_') + '_' + snapshot.collected.slice(0,19).replace(/[:T]/g, '-') + 'Z';
}
return { crc16ccitt, isoLocal, isoUTC, RECORD_SCHEMA, CSV_COLUMNS, decodeRecords, csvText, derived, filePattern, check, archive, fileId, scheduleGap };
})();
if (typeof module !== 'undefined') module.exports = SGData;
