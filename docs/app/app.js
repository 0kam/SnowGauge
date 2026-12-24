/* SnowGauge Web Bluetooth page: project-specific part.
 * Generic pieces (reuse for other loggers): cbor.js, smp.js, the panels below
 * driven by RECORD_SCHEMA / SETTINGS_SCHEMA. Project-specific: the two
 * schemas, the calibration panel (custom GATT) and the derived snow depth.
 */
'use strict';

const APP_VERSION = '2026-12-24a';
const dataTools = typeof module !== 'undefined' ? require('./records.js') : SGData;
const { decodeRecords, crc16ccitt, isoLocal, RECORD_SCHEMA, CSV_COLUMNS } = dataTools;

/* ---------- project schemas ---------- */

const DEVICE_NAME_PREFIX = 'SG-'; // SG-TFM-XXXX = TFmini Plus build, SG-TSD-XXXX = TSD20 build (older FW: SG-XXXX)
const FS_DIR = '/lfs1/';
const SITE_FILE = FS_DIR + 'site.json';

/* Settings exposed over SMP settings mgmt (firmware/src/config.h). */
/* kind: 'hhmm' = 30-min picker, 'choice' = fixed list, 'auto' = set by the page (no UI),
 * 'display' = read-only text. Big pickers only: nothing is typed on the phone. */
const INTERVAL_CHOICES = [[0, '自動観測しない'], [5, '5 分'], [10, '10 分'], [30, '30 分'], [60, '1 時間'], [90, '1 時間 30 分'], [120, '2 時間'], [180, '3 時間'], [240, '4 時間'], [360, '6 時間'], [720, '12 時間'], [1440, '24 時間']];
const SETTINGS_SCHEMA = [
  { key: 'sg/sched/start_min', type: 'u16', kind: 'hhmm', label: '観測開始' },
  { key: 'sg/sched/end_min', type: 'u16', kind: 'hhmm', label: '観測終了', help: '開始と同じなら終日。開始より前なら夜をまたぐ（例 17:00 → 05:00）' },
  { key: 'sg/sched/interval_min', type: 'u16', kind: 'choice', choices: INTERVAL_CHOICES, label: '観測間隔' },
  { key: 'sg/sched/tz_min', type: 'i16', kind: 'auto', label: 'タイムゾーン' },
  { key: 'sg/cal/d0_cm', type: 'u16', kind: 'display', label: '基準斜距離 d0', unit: ' cm' },
  { key: 'sg/cal/theta0_cdeg', type: 'i16', kind: 'display', label: '基準傾斜 θ0', scale: 100, unit: '°' },
  { key: 'sg/cal/set_epoch', type: 'u32', kind: 'display', label: '基準設定日時', epoch: true },
];

/* Calibration GATT (firmware/src/cal_gatt.h) */
const CAL_SVC = '53470001-6e63-4d61-8b0c-7a8e9f0b1c2d';
const CAL_LIVE = '53470002-6e63-4d61-8b0c-7a8e9f0b1c2d';
const CAL_CTRL = '53470003-6e63-4d61-8b0c-7a8e9f0b1c2d';
const CAL_STATUS = '53470004-6e63-4d61-8b0c-7a8e9f0b1c2d';

/* ---------- generic helpers ---------- */

const $ = id => document.getElementById(id);
const logEl = () => $('log');
function log(msg, cls = '') {
  const line = document.createElement('div');
  line.textContent = new Date().toLocaleTimeString() + '  ' + msg;
  if (cls) line.className = cls;
  logEl().prepend(line);
  while (logEl().children.length > 200) logEl().lastChild.remove();
}
function hhmm(min) { return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0'); }
function parseHHMM(s) { const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim()); if (!m) return null; const v = +m[1] * 60 + +m[2]; return v < 1440 ? v : null; }
/* ---------- saving files ----------
 * Android / PC Chrome: <a download>. iOS (Bluefy and every other WKWebView
 * browser) silently ignores the download attribute - nothing is saved and no
 * error is raised - so there the file goes through the share sheet ("ファイルに保存")
 * with a copy-to-clipboard view as the last resort.
 */
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  /^Mac/.test(navigator.platform || '') && navigator.maxTouchPoints > 1 &&   /* iPadOS says "Macintosh" */
  !/Android|Windows|CrOS|Linux x86/.test(navigator.userAgent);
function anchorSave(name, blob) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url; a.download = name; a.style.display = 'none';
  /* Detached on iOS on purpose: there the click must stay a no-op. An anchor in
   * the document could make WKWebView navigate to the blob instead of saving
   * it, which would drop the BLE session in the middle of a site visit. */
  if (!IS_IOS) document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function asFiles(list) { return list.map(f => new File([f.blob], f.name, { type: f.blob.type || 'application/octet-stream' })); }
async function shareFiles(list) {
  const files = asFiles(list);
  if (!(navigator.canShare && navigator.canShare({ files }))) throw new Error('この端末は共有に対応していません（下の「共有できないとき」からコピー／別タブで開いてください）');
  await navigator.share({ files, title: files[0].name });
}
/* Returns 'download' | 'share' | 'pending' | 'abort'. The anchor is always
 * clicked (it is a no-op on iOS, and keeps working if the detection is wrong);
 * on iOS the share sheet is offered on top of it. */
async function saveFiles(list, textForCopy) {
  state.pending = { list, text: textForCopy || null };
  renderSaveFallback();
  for (const f of list) anchorSave(f.name, f.blob);
  if (!IS_IOS) return 'download';
  if (navigator.userActivation && navigator.userActivation.isActive) {
    try { await shareFiles(list); return 'share'; }
    catch (e) { if (e && e.name === 'AbortError') return 'abort'; log(e.message, 'warn'); }
  }
  return 'pending';
}
function renderSaveFallback() {
  const box = $('save-fallback'), p = state.pending;
  if (!box) return;
  box.hidden = !(IS_IOS && p && p.list.length);
  $('btn-share').disabled = !(p && p.list.length);
  $('btn-copy').disabled = !(p && p.text);
  $('btn-open').disabled = !(p && p.list.length);
  $('save-text').value = p && p.text ? p.text : '';
  $('save-files').textContent = p ? p.list.map(f => f.name).join('\n') : '';
}
/* Button feedback: disable + "処理中…" while the async action runs, toast at the end. */
function toast(msg, cls = '') {
  const t = $('toast'); t.textContent = msg; t.className = 'show ' + cls;
  clearTimeout(toast._timer); toast._timer = setTimeout(() => { t.className = ''; }, 2500);
}
let busyDepth = 0;
function setAllEnabled(on) { document.querySelectorAll('button.needs-conn, select.needs-conn').forEach(el => { if (el.dataset.keep !== '1') el.disabled = !on; }); }
function busy(btn, fn) {
  return async () => {
    if (btn.disabled || busyDepth) return;
    busyDepth++;
    const label = btn.textContent; setAllEnabled(false); btn.textContent = '処理中…';
    try { const r = await fn(); if (r !== false) toast('完了'); }
    catch (e) { log(e.message, 'err'); toast('失敗: ' + e.message, 'err'); }
    finally {
      busyDepth--; btn.textContent = label;
      setAllEnabled(!!state.smp?.connected);
      if (!state.smp) clearSession();
      updateExports();
    }
  };
}
function updateExports() {
  $('btn-csv').disabled = !state.records.length;
  $('btn-raw').disabled = !state.result;
}

function freshState() {
  return { device: null, smp: null, cal: null, site: null, settings: {}, records: [], rawFiles: {},
    deviceId: '', timeOk: false, pending: null, result: null, snapshot: null, status: null, sample: null };
}
let state = freshState();
function clearSession() {
  if (state.cal) state.cal.live.removeEventListener('characteristicvaluechanged', state.cal.listener);
  state = freshState();
  for (const id of ['site-name','m-lat','m-lon','m-alt']) $(id).value = '';
  for (const id of ['health','history','dl-progress','data-summary','data-body','log','tz-info']) $(id).textContent = '';
  for (const id of ['dev-time','site-info','cal-ref','live-dist','live-vert','live-depth','live-tilt','live-str','live-vbat','live-q']) $(id).textContent = '---';
  for (const id of ['btn-zero','btn-ref-depth','btn-disconnect']) {
    const b = $(id);
    if (b.dataset.armed) { delete b.dataset.armed; b.textContent = b.dataset.label; }
  }
  $('depth-sel').value = '0';
  $('btn-showall').hidden = true;
  $('live-state').textContent = '停止';
  renderSettingsForm(); renderSaveFallback(); updateExports(); drawChart();
}
function guard(session) {
  if (session !== state || !session.smp?.connected) throw new Error('接続が切れました。再接続して再取得してください');
}

async function connect() {
  if (busyDepth) return;
  clearSession();
  const session = state;
  const b = $('btn-connect'); b.disabled = true; b.textContent = '接続中…';
  try {
    const device = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: DEVICE_NAME_PREFIX }],
      optionalServices: [SMP_SERVICE, CAL_SVC],
    });
    state.device = device; state.deviceId = device.name || '';
    device.addEventListener('gattserverdisconnected', () => {
      if (session === state) setConnected(false);
    }, { once: true });
    state.smp = new SMPClient(log);
    await state.smp.connect(device);
    guard(session);
    setConnected(true); setAllEnabled(false);
    log('接続: ' + device.name); toast('接続しました');
    await refreshStatus();
    guard(session);
    setAllEnabled(true);
  } catch (e) {
    session.smp?.disconnect();
    if (session === state) setConnected(false);
    log('接続失敗: ' + e.message, 'err'); toast('接続失敗', 'err'); }
  b.disabled = false; b.textContent = '接続';
}
function setConnected(on) {
  $('btn-connect').hidden = on; $('btn-disconnect').hidden = !on;
  $('conn-state').textContent = on ? state.deviceId : '未接続';
  document.querySelectorAll('.needs-conn').forEach(el => el.disabled = !on);
  if (!on) clearSession();
}
function showHealth(s) {
  const el = $('health');
  if (!s) { el.textContent = '詳細診断は未取得（旧版または通信エラー）'; el.className = 'warn'; return; }
  const date = v => v ? isoLocal(v, tzMin()).slice(0,19).replace('T',' ') : '不明';
  const reset = ['電源投入・電圧低下','リセット端子','ソフトウェア','監視タイマー','ロックアップ','致命的エラー','その他'];
  const left = s.capacity - s.used, mins = state.settings['sg/sched/interval_min'];
  const days = mins && LE.getU16(mins) ? Math.floor(left * LE.getU16(mins) / 1440) : null;
  el.className = !s.scanned || !s.mirror || !left || s.halted || s.clock !== 2 ||
    s.fails || s.bad || s.readErrors || s.railErrors || s.mirrorFails || s.bothFailed || (days != null && days < 30) ? 'warn' : 'status';
  el.textContent = [
    'FW ' + s.version + '　次の通番 ' + s.next + '　時計 ' + ['未設定','推定','同期済み'][s.clock],
    '内蔵 ' + (s.mirror ? '残り ' + left + ' 枠' + (days == null ? '' : '（終日・定時のみで約 ' + days + ' 日）') : '利用不可'),
    '外部 ' + (s.scanned ? (s.freeKiB === 0xffffffff ? '残量不明' : '残り ' + s.freeKiB + ' KiB') : '書込不可') + '　不正 ' + s.bad + ' 件',
    '起動後の読取不一致 ' + (s.readErrors ?? 0) + '　センサー電源エラー ' + (s.railErrors ?? 0),
    '外部失敗 ' + s.fails + '（再試行成功 ' + s.retry + '、未確認 ' + s.lost + '） 内蔵失敗 ' + s.mirrorFails + '　両方失敗 ' + s.bothFailed,
    '最終保存　外部 ' + date(s.fsTime) + ' / 内蔵 ' + date(s.mirrorTime),
    '直近起動 ' + reset[s.reset] + '　連続 ' + s.boots + ' 回　次の定時観測 ' + (s.halted ? '停止中' : date(s.scheduled)),
  ].join('\n');
}
async function diagnostics() {
  const session = state;
  try { session.status = await session.smp.mirror.status(); }
  catch (e) { session.status = null; log('診断 ' + e.message, 'warn'); }
  guard(session);
  showHealth(session.status);
  const history = (session.status?.cal || []).map(c => '基準 ' + c.d0 + ' cm　' + c.theta0 +
    '°　' + (c.epoch ? isoLocal(c.epoch, tzMin()) : '日時不明'));
  try {
    const bytes = await session.smp.fs.download(FS_DIR + 'boot.log');
    guard(session);
    session.bootLog = bytes;
    history.push(new TextDecoder().decode(bytes).trim().split('\n').slice(-8).join('\n'));
  } catch (_) { history.push('起動ログ未取得'); }
  guard(session);
  $('history').textContent = history.join('\n');
}
async function refreshStatus() {
  try {
    const dt = await state.smp.os.getDateTime();
    const dev = new Date(dt + 'Z'), diff = Math.round((dev - Date.now()) / 1000);
    state.timeOk = Math.abs(diff) <= 60;
    $('dev-time').textContent = `${dt}Z（スマホとの差 ${diff >= 0 ? '+' : ''}${diff} 秒）`;
    $('dev-time').className = state.timeOk ? 'ok' : 'warn';
  } catch (e) { state.timeOk = false; $('dev-time').textContent = '時刻未設定または取得失敗 (' + e.message + ')'; $('dev-time').className = 'warn'; }
  await loadSettings();
  await loadSite();
  await diagnostics();
}

/* ---------- sync: time + tz + location ---------- */

async function syncTime() {
  const iso = await state.smp.os.setDateTime(new Date());
  log('時刻設定: ' + iso + 'Z');
}
function getPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('位置情報 API なし'));
    navigator.geolocation.getCurrentPosition(p => resolve(p.coords), e => reject(new Error(e.message)), { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 });
  });
}
function phoneTzMin() { return -new Date().getTimezoneOffset(); }
async function loadSite() {
  const session = state;
  try {
    session.siteBytes = null;
    const bytes = await state.smp.fs.download(SITE_FILE);
    session.siteBytes = bytes;
    session.site = JSON.parse(new TextDecoder().decode(bytes));
    if (session.site?.device_id && session.site.device_id !== session.deviceId) throw new Error('サイトの機器名が不一致');
  } catch (e) { session.site = null; if (e.rc !== 5) log('位置情報を取得できません ' + e.message, 'warn'); }
  guard(session); renderSite();
}
function renderSite() {
  const s = state.site;
  $('site-info').textContent = s ? `${s.name || '(名称なし)'}  lat ${s.lat} lon ${s.lon} alt ${s.alt_m ?? '-'} m (±${s.accuracy_m ?? '-'} m, ${s.source})  tz ${s.tz_min} min  設定 ${s.set_at}` : 'サイト情報なし';
}
async function syncAll() {
  const problems = [];
  try { await syncTime(); } catch (e) { problems.push('時刻: ' + e.message); }
  let coords = null;
  try { coords = await getPosition(); log(`位置取得: ${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)} ±${Math.round(coords.accuracy)} m`); }
  catch (e) { problems.push('位置: ' + e.message + '（手動入力可）'); }
  const tz = phoneTzMin();
  try {
    if (coords) await writeSite({ lat: +coords.latitude.toFixed(6), lon: +coords.longitude.toFixed(6), alt_m: coords.altitude == null ? null : Math.round(coords.altitude), accuracy_m: Math.round(coords.accuracy), source: 'gps' }, tz);
    else await writeTz(tz);
  } catch (e) { problems.push('サイト/タイムゾーン: ' + e.message); }
  await refreshStatus();
  if (problems.length) { problems.forEach(m => log(m, 'warn')); throw new Error(problems.length + ' 件の問題（ログ参照）'); }
  log('同期完了');
}
async function writeTz(tz) {
  await state.smp.settings.write('sg/sched/tz_min', LE.i16(tz));
  await state.smp.settings.save();
  log('タイムゾーン設定: ' + tz + ' 分');
}
async function writeSite(pos, tz) {
  const prev = state.site;
  let tzErr = null;
  const entry = { ...pos, name: $('site-name').value.trim() || (prev && prev.name) || '', tz_min: tz, tz_name: Intl.DateTimeFormat().resolvedOptions().timeZone, set_at: new Date().toISOString(), device_id: state.deviceId };
  const history = (prev && prev.history) ? prev.history.slice(-20) : [];
  if (prev) { const { history: _h, ...old } = prev; history.push(old); }
  const site = { ...entry, history };
  await state.smp.fs.upload(SITE_FILE, new TextEncoder().encode(JSON.stringify(site)));
  state.site = site; renderSite();
  log('サイト情報を保存');
  try { await writeTz(tz); } catch (e) { tzErr = e; }
  if (tzErr) throw new Error('タイムゾーン設定失敗: ' + tzErr.message);
}
async function manualSite() {
  const lat = parseFloat($('m-lat').value), lon = parseFloat($('m-lon').value), alt = parseFloat($('m-alt').value);
  if (isNaN(lat) || isNaN(lon)) throw new Error('緯度経度を入力してください');
  await writeSite({ lat, lon, alt_m: isNaN(alt) ? null : alt, accuracy_m: null, source: 'manual' }, phoneTzMin());
  await refreshStatus();
}

/* ---------- settings ---------- */

function settingValue(def, bytes) { return def.type === 'u32' ? LE.getU32(bytes) : def.type === 'i16' ? LE.getI16(bytes) : LE.getU16(bytes); }
function settingDisplay(def, v) {
  if (def.epoch) return v ? isoLocal(v, tzMin()).slice(0, 16).replace('T', ' ') : '未設定';
  if (def.scale) return (v / def.scale).toFixed(2) + (def.unit || '');
  return (v || v === 0 ? v : '-') + (def.unit || '');
}
function settingBytes(def, v) { return def.type === 'u32' ? LE.u32(v) : def.type === 'i16' ? LE.i16(v) : LE.u16(v); }
function setSelectValue(sel, v, labelFn) {
  if (![...sel.options].some(o => +o.value === v)) { const o = document.createElement('option'); o.value = v; o.textContent = labelFn(v); sel.appendChild(o); }
  sel.value = String(v);
}
function renderSettingsForm() {
  const tb = $('settings-body'); tb.innerHTML = '';
  for (const def of SETTINGS_SCHEMA) {
    if (def.kind === 'auto') continue;
    const tr = document.createElement('tr');
    let ctl;
    if (def.kind === 'hhmm') {
      ctl = `<select id="set-${def.key}" class="needs-conn big" disabled>` + Array.from({ length: 48 }, (_, i) => `<option value="${i * 30}">${hhmm(i * 30)}</option>`).join('') + '</select>';
    } else if (def.kind === 'choice') {
      ctl = `<select id="set-${def.key}" class="needs-conn big" disabled>` + def.choices.map(([v, l]) => `<option value="${v}">${l}</option>`).join('') + '</select>';
    } else {
      ctl = `<span id="set-${def.key}" class="value">-</span>`;
    }
    tr.innerHTML = `<td>${def.label}<div class="help">${def.help || ''}</div></td><td>${ctl}</td>`;
    tb.appendChild(tr);
  }
}
async function loadSettings() {
  const session = state;
  session.settings = {};
  for (const def of SETTINGS_SCHEMA) {
    if (def.kind === 'display') $('set-' + def.key).textContent = '未取得';
    if (def.kind === 'choice' || def.kind === 'hhmm') $('set-' + def.key).selectedIndex = -1;
  }
  for (const def of SETTINGS_SCHEMA) {
    try {
      const bytes = await state.smp.settings.read(def.key);
      guard(session);
      if (bytes?.length !== (def.type === 'u32' ? 4 : 2)) throw new Error('長さ不正');
      session.settings[def.key] = bytes;
      const v = settingValue(def, bytes);
      if (def.kind === 'hhmm') setSelectValue($('set-' + def.key), v, hhmm);
      else if (def.kind === 'choice') setSelectValue($('set-' + def.key), v, x => x + ' 分');
      else if (def.kind === 'display') $('set-' + def.key).textContent = settingDisplay(def, v);
    } catch (e) {
      guard(session);
      log('設定読込失敗 ' + def.key + ': ' + e.message + (e.rc === 8 ? '（本体 FW が設定グループ未対応: 4d 版が必要）' : ''), 'warn');
      if (e.rc === 8) break;
    }
  }
  const tz = tzMin(); $('tz-info').textContent = !state.settings['sg/sched/tz_min'] ? '時差未取得・UTC表示' : `UTC${tz >= 0 ? '+' : '-'}${hhmm(Math.abs(tz))}（同期時にスマホから自動設定）`;
  $('cal-ref').textContent = calRef() ? `d0 = ${calRef().d0} cm, θ0 = ${calRef().theta0.toFixed(2)}°` : '未設定（無雪 ZERO か積雪深入力で設定）';
}
async function saveSettings() {
  if (SETTINGS_SCHEMA.some(d => ['choice','hhmm'].includes(d.kind) && $('set-' + d.key).value === ''))
    throw new Error('設定が未取得です。再読込してください');
  for (const def of SETTINGS_SCHEMA) {
    if (def.kind !== 'hhmm' && def.kind !== 'choice') continue;
    const bytes = settingBytes(def, parseInt($('set-' + def.key).value, 10));
    await state.smp.settings.write(def.key, bytes);
  }
  await state.smp.settings.save();
  log('設定を保存');
  await loadSettings();
}
function tzMin() { const b = state.settings['sg/sched/tz_min']; return b ? LE.getI16(b) : 0; }
function calRef() {
  if (!state.settings['sg/cal/theta0_cdeg'] || !state.settings['sg/cal/set_epoch']) return null;
  const d0 = state.settings['sg/cal/d0_cm'] ? LE.getU16(state.settings['sg/cal/d0_cm']) : 0;
  const th = state.settings['sg/cal/theta0_cdeg'] ? LE.getI16(state.settings['sg/cal/theta0_cdeg']) / 100 : 0;
  return d0 ? { d0, theta0: th, epoch: LE.getU32(state.settings['sg/cal/set_epoch']) } : null;
}

/* ---------- data ---------- */

function snapshotAtRead() {
  const val = name => state.settings['sg/sched/' + name] ? LE.getU16(state.settings['sg/sched/' + name]) : null;
  return {
    deviceId: state.deviceId, collected: new Date().toISOString(), transport: 'BLE', version: APP_VERSION,
    status: state.status, history: state.status?.cal ?? (calRef() ? [calRef()] : []),
    site: state.site, tz: tzMin(), start: val('start_min'), end: val('end_min'), interval: val('interval_min'),
  };
}
async function listRecordFiles(session, warnings) {
  const files = [];
  if (session.status) {
    if (!session.status.mounted) return files;
    for (let off = 0; off < 2048; off++) {
      guard(session);
      try {
        const f = await session.smp.mirror.file(off);
        if (!f.name) return files;
        if (!dataTools.filePattern.test(f.name) || files.some(x => x.name === f.name)) throw new Error('ファイル名不正・重複');
        files.push(f);
      } catch (e) { warnings.push('一覧が途中で終了 ' + e.message); return files; }
    }
    warnings.push('ファイル一覧の上限です');
  } else {
    warnings.push('詳細診断なし。旧版用に直近36か月と時刻なしだけを検索します。全件確認にはUSB回収を使ってください');
    const d = new Date();
    for (let i = -1; i < 36; i++) {
      guard(session);
      const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
      const name = 'rec_' + (i < 0 ? 'notime' : date.toISOString().slice(0,7).replace('-', '')) + '.bin';
      try {
        const st = await session.smp.fs.stat(FS_DIR + name);
        if (!Number.isSafeInteger(st.len) || st.len < 0) throw new Error('長さ不正');
        files.push({ name, len: st.len });
      } catch (e) {
        if (e.rc !== 5) { warnings.push('外部の照会中断 ' + name + ' ' + e.message); break; }
      }
    }
  }
  return files;
}
async function downloadAll() {
  const session = state, warnings = [], raw = {};
  const progress = s => { guard(session); $('dl-progress').textContent = s; };
  Object.assign(session, { pending:null, records:[], rawFiles:{}, result:null, snapshot:null, bootLog:null });
  renderSaveFallback(); renderData();
  progress('設定・診断を取得中');
  await loadSettings(); await loadSite(); await diagnostics(); guard(session);
  const snapshot = snapshotAtRead();
  if (!session.settings['sg/sched/tz_min']) warnings.push('時差未取得のためUTC表示です');
  if (Object.keys(session.settings).length !== SETTINGS_SCHEMA.length) warnings.push('一部の設定が未取得です');
  if (session.siteBytes) raw['site.json'] = session.siteBytes;
  if (session.bootLog) raw['boot.log'] = session.bootLog;
  if (snapshot.status?.mounted) {
    try { raw['boot.log.1'] = await session.smp.fs.download(FS_DIR + 'boot.log.1'); }
    catch (e) { if (e.rc !== 5) warnings.push('旧起動ログ未取得 ' + e.message); }
  }
  progress('記録一覧を取得中');
  const files = await listRecordFiles(session, warnings);
  async function fetchOne(name, read) {
    guard(session);
    try { raw[name] = await read(); }
    catch (e) {
      if (e.partial) raw[name] = e.partial;
      warnings.push(name + ' 取得不完全 ' + e.message);
    }
  }
  await fetchOne('mirror.bin', () => session.smp.mirror.download((n,t) => progress('内蔵 ' + n + '/' + t + ' 件'), snapshot.status?.used));
  for (const f of files) {
    await fetchOne(f.name, () => session.smp.fs.download(FS_DIR + f.name, (n,t) => progress(f.name + ' ' + n + '/' + t + ' B'), f.len));
  }
  if (snapshot.status) {
    try {
      const after = await session.smp.mirror.status();
      if (['next','used','valid','external','mounted','scanned','mirror'].some(k => after[k] !== snapshot.status[k]) ||
          after.uptime < snapshot.status.uptime || JSON.stringify(snapshot.history) !== JSON.stringify(after.cal))
        warnings.push('回収中に記録または基準が変化しました。もう一度取得してください');
    } catch (e) { warnings.push('終了時の件数未確認 ' + e.message); }
  }
  guard(session);
  const result = dataTools.check(raw, snapshot, warnings);
  Object.assign(session, { records:result.records, rawFiles:raw, snapshot, result });
  renderData();
  $('dl-progress').className = warnings.length ? 'warn' : 'help';
  progress([result.report.summary, ...warnings].join('\n'));
  warnings.forEach(w => log(w, 'warn'));
  if (session.records.length) {
    const how = await exportCSV();
    guard(session);
    toast(saveMessage(how));
  } else toast('CSV対象なし。取得した原本と診断をZIPで保管してください', 'err');
  return false;
}
function qualityFlags(r, prev) {
  const q = [];
  if (r.conflict) q.push('通番競合');
  if (r.dist_cm === null) q.push('測距なし');
  if (r.n_frames && r.n_valid < r.n_frames * 0.5) q.push('有効率低');
  if (r.dist_var_cm2 !== null && r.dist_var_cm2 > 4) q.push('ばらつき大');
  if (r.n_frames && r.n_out_of_range > r.n_frames * 0.5) q.push('レンジ外多');
  if (!r.flags.includes('time_synced')) q.push(r.flags.includes('time_estimated') ? '時刻推定' : '時刻なし');
  if (prev && !r.flags.includes('manual') && dataTools.scheduleGap(prev.epoch, r.epoch, state.snapshot)) q.push('時刻逆転・欠測候補');
  if (r.vbat_end_mv && r.vbat_end_mv < 4400) q.push('電池低');
  return q;
}
function derived(r) { return dataTools.derived(r, state.snapshot); }
function renderData() {
  const tz = state.snapshot?.tz ?? 0;
  const tb = $('data-body'); tb.innerHTML = '';
  let prev = null, nWarn = 0;
  const limit = state.showAll ? 5000 : 30;
  const rows = [];
  for (const r of state.records) {
    const q = qualityFlags(r, prev);
    if (q.length) nWarn++;
    rows.push([r, q]);
    if (r.epoch && !r.flags.includes('manual')) prev = r;
  }
  for (const [r, q] of rows.slice(-limit)) {
    const d = derived(r);
    const tr = document.createElement('tr'); if (q.length) tr.className = 'warnrow';
    const t = r.epoch ? isoLocal(r.epoch, tz).slice(5, 16).replace('T', ' ') : '(時刻なし) #' + r.seq;
    tr.innerHTML = `<td>${t}</td><td>${r.dist_cm ?? '-'}</td><td>${d.depth ?? '-'}</td><td>${r.tilt_deg ?? '-'}</td><td>${r.vbat_end_mv ?? '-'}</td><td>${r.n_valid}/${r.n_frames}</td>`;
    tb.appendChild(tr);
    if (q.length) { const tq = document.createElement('tr'); tq.className = 'warnrow flagrow'; tq.innerHTML = `<td colspan="6">要確認: ${q.join('、')}</td>`; tb.appendChild(tq); }
  }
  $('data-summary').textContent = `${state.records.length} 件、要確認 ${nWarn} 件（一覧は新しい ${Math.min(limit, rows.length)} 件、現地時刻 月-日 時:分）`;
  $('btn-showall').hidden = state.records.length <= 30; $('btn-showall').textContent = state.showAll ? '新しい 30 件だけ表示' : (state.records.length > 5000 ? '新しい 5000 件を表示' : 'すべて表示');
  drawChart();
  updateExports();
}
function drawChart() {
  const cv = $('chart'), ctx = cv.getContext('2d');
  const W = cv.width = cv.clientWidth * devicePixelRatio, H = cv.height = 220 * devicePixelRatio;
  ctx.clearRect(0, 0, W, H);
  const rs = state.records.filter(r => r.epoch && r.dist_cm !== null).sort((a,b) => a.epoch - b.epoch);
  if (rs.length < 2) return;
  const t0 = rs[0].epoch, t1 = rs[rs.length - 1].epoch || t0 + 1;
  const pad = 40 * devicePixelRatio;
  const c = rs.every(r => derived(r).depth !== null);
  const ys = rs.map(r => c ? derived(r).depth : r.dist_cm);
  const ymin = Math.min(...ys), ymax = Math.max(...ys), yr = (ymax - ymin) || 1;
  const X = e => pad + (e - t0) / (t1 - t0 || 1) * (W - 2 * pad), Y = v => H - pad - (v - ymin) / yr * (H - 2 * pad);
  ctx.font = `${12 * devicePixelRatio}px sans-serif`; ctx.fillStyle = '#666';
  ctx.fillText(c ? '積雪深 cm' : '斜距離 cm', 4, 14 * devicePixelRatio);
  ctx.fillText(String(ymax), 4, Y(ymax) + 4); ctx.fillText(String(ymin), 4, Y(ymin) + 4);
  ctx.strokeStyle = '#1976d2'; ctx.lineWidth = 2 * devicePixelRatio; ctx.beginPath();
  rs.forEach((r, i) => { const x = X(r.epoch), y = Y(ys[i]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.stroke();
  ctx.fillStyle = '#d32f2f';
  let lastAuto;
  for (const r of rs) {
    if (r.flags.includes('manual')) continue;
    if (lastAuto && dataTools.scheduleGap(lastAuto.epoch, r.epoch, state.snapshot))
      ctx.fillRect(X(lastAuto.epoch), pad, Math.max(2, X(r.epoch) - X(lastAuto.epoch)), 4 * devicePixelRatio);
    lastAuto = r;
  }
  ctx.fillStyle = '#666';
  ctx.fillText(isoLocal(t0, state.snapshot.tz).slice(0, 16), pad, H - 8); ctx.fillText(isoLocal(t1, state.snapshot.tz).slice(0, 16), W - pad - 130 * devicePixelRatio, H - 8);
}
/* CSV text encoding. UTF-8 with a BOM is the default; some Japanese apps on the
 * phone ignore the BOM and show mojibake, so Shift_JIS (CP932) can be picked in
 * the UI. The encoding table is built at run time from TextDecoder (which every
 * browser has) - there is no TextEncoder for legacy encodings. */
let sjisTable = null;
function sjisMap() {
  if (sjisTable) return sjisTable;
  sjisTable = new Map();
  const dec = new TextDecoder('shift_jis');
  const buf = new Uint8Array(2);
  for (let hi = 0x81; hi <= 0xfc; hi++) {
    if (hi >= 0xa0 && hi <= 0xdf) continue;   /* single-byte half-width kana */
    for (let lo = 0x40; lo <= 0xfc; lo++) {
      if (lo === 0x7f) continue;
      buf[0] = hi; buf[1] = lo;
      const ch = dec.decode(buf);
      if (ch.length === 1 && ch !== '\ufffd' && !sjisTable.has(ch)) sjisTable.set(ch, (hi << 8) | lo);
    }
  }
  return sjisTable;
}
function encodeSJIS(str) {
  const map = sjisMap(), out = [];
  for (const ch of str) {
    const c = ch.codePointAt(0);
    if (c < 0x80) { out.push(c); continue; }
    if (c === 0xa5) { out.push(0x5c); continue; }          /* yen sign */
    if (c >= 0xff61 && c <= 0xff9f) { out.push(c - 0xfec0); continue; }  /* half-width kana */
    const w = map.get(ch);
    if (w) out.push(w >> 8, w & 0xff); else out.push(0x3f); /* '?' */
  }
  return new Uint8Array(out);
}
/* Measured 2026-09-11 with site name "テスト": Google Sheets on the desktop reads
 * the UTF-8 file correctly, Excel for Mac reads CSV as Shift_JIS whatever the
 * BOM says (shows 繝せ繝), and Sheets on Android reads Latin-1 no matter what
 * the file contains (ãƒ†ã‚¹ãƒˆ) - no encoding fixes that one, open it elsewhere. */
const CSV_ENCODINGS = {
  utf8bom: { label: 'UTF-8 (BOM)', blob: t => new Blob(['\ufeff' + t], { type: 'text/csv;charset=utf-8' }) },
  sjis: { label: 'Shift_JIS', blob: t => new Blob([encodeSJIS(t)], { type: 'text/csv;charset=shift_jis' }) },
};
function csvEncoding() { const v = $('csv-enc') && $('csv-enc').value; return CSV_ENCODINGS[v] ? v : 'utf8bom'; }
function csvBlob(text) { return CSV_ENCODINGS[csvEncoding()].blob(text); }
function saveMessage(how) {
  if (how === 'abort') return '保存をキャンセルしました';
  return how === 'pending' ? '「共有して保存」から保存してください' : '保存先でファイルを開いて確認してください';
}
function csvText() { return dataTools.csvText(state.records, state.snapshot); }
async function exportCSV() {
  const text = csvText();
  return saveFiles([{ name: dataTools.fileId(state.snapshot) + '.csv', blob: csvBlob(text) }], text);
}
async function exportRaw() {
  const blob = dataTools.archive(state.rawFiles, state.snapshot, state.result);
  return saveFiles([{ name: dataTools.fileId(state.snapshot) + '.zip', blob }]);
}

/* ---------- calibration (custom GATT) ---------- */

async function calConnect() {
  if (state.cal) return state.cal;
  const session = state;
  let svc;
  try { svc = await state.device.gatt.getPrimaryService(CAL_SVC); }
  catch (e) { throw new Error('キャリブレーション用サービスが本体にありません（FW 4d 版が必要）'); }
  const live = await svc.getCharacteristic(CAL_LIVE);
  const ctrl = await svc.getCharacteristic(CAL_CTRL);
  const status = await svc.getCharacteristic(CAL_STATUS);
  const listener = ev => {
    if (session !== state) return;
    const dv = ev.target.value;
    const dist = dv.getUint16(0, true), str = dv.getUint16(2, true), tilt = dv.getInt16(4, true) / 100, vbat = dv.getUint16(6, true), nv = dv.getUint8(8), nf = dv.getUint8(9), v = dv.getUint16(10, true);
    state.sample = { dist, tilt, nv, nf, v, at:Date.now() };
    $('live-dist').textContent = dist === 0xffff ? '---' : dist;
    $('live-vert').textContent = dist === 0xffff || tilt === -327.68 ? '---' : (dist * Math.cos(tilt * Math.PI / 180)).toFixed(0);
    $('live-tilt').textContent = tilt === -327.68 ? '---' : tilt.toFixed(2); $('live-str').textContent = state.deviceId.startsWith('SG-TSD-') ? '対象外' : str; $('live-vbat').textContent = vbat; $('live-q').textContent = `${nv}/${nf}, var ${v}`;
    const c = calRef();
    $('live-depth').textContent = (c && dist !== 0xffff && tilt !== -327.68) ? ((c.d0 - dist) * Math.cos(tilt * Math.PI / 180)).toFixed(1) : '---';
  };
  await live.startNotifications();
  guard(session);
  live.addEventListener('characteristicvaluechanged', listener);
  state.cal = { live, ctrl, status, listener };
  return state.cal;
}
async function calCmd(bytes) { const c = await calConnect(); await c.ctrl.writeValue(new Uint8Array(bytes)); }
async function calStatus() {
  const c = await calConnect(); const dv = await c.status.readValue();
  const d0 = dv.getUint16(0, true), th = dv.getInt16(2, true) / 100, ep = dv.getUint32(4, true), live = dv.getUint8(8), res = dv.getInt8(9), busyFlag = dv.getUint8(10), seq = dv.getUint8(11);
  $('live-state').textContent = live ? '動作中（センサ通電中、5 分で自動停止）' : '停止';
  $('cal-ref').textContent = d0 ? `d0 = ${d0} cm, θ0 = ${th.toFixed(2)}°` : '未設定（無雪 ZERO か積雪深入力で設定）';
  return { d0, th, ep, live, res, busy: busyFlag, seq };
}
/* Send a control command and wait for the device to finish it (busy flag + seq). */
async function calRun(bytes, timeoutMs = 15000) {
  const before = await calStatus();
  if (before.busy) throw new Error('本体が前のコマンドを処理中です');
  await calCmd(bytes);
  const want = (before.seq + 1) & 0xff, end = Date.now() + timeoutMs;
  let st;
  do { await new Promise(r => setTimeout(r, 500)); st = await calStatus(); }
  while ((st.busy || st.seq !== want) && Date.now() < end);
  if (st.busy || st.seq !== want) throw new Error('本体の応答がありません（タイムアウト）');
  if (st.res) {
    const msg = { '-34': '距離・傾斜が不安定または基準範囲外です。設置を再確認してください', '-61': '測距か傾斜が取れていません', '-5': '本体 I/O エラー' }[String(st.res)] || ('本体エラー ' + st.res);
    throw new Error(msg);
  }
  return st;
}
async function liveOn() { await calRun([0x01], 5000); }
async function liveOff() { await calRun([0x00], 5000); state.sample = null; }
/* Reference: ZERO on bare ground (depth 0) or from a probed snow depth. */
async function setReference(depthCm) {
  const s = state.sample;
  if (!s || Date.now() - s.at > 3000 || s.dist === 0xffff || s.nv < 5 ||
      s.nv * 2 < s.nf || s.v > 4 || Math.abs(s.tilt) >= 60)
    throw new Error('ライブ開始後、距離・傾斜・有効数が安定してから操作してください');
  const d0 = Math.round(s.dist + depthCm / Math.cos(s.tilt * Math.PI / 180)), old = calRef();
  const unusual = d0 < 50 || (old && Math.abs(d0 - old.d0) > 30);
  const note = unusual ? '警告　近距離の反射または大幅な変更です。実測した設置距離と照合してください。\n' : '';
  if (!confirm(note + '距離 ' + s.dist + ' cm、傾斜 ' + s.tilt + '°、有効 ' + s.nv + '/' + s.nf +
      '\n現在の積雪深 ' + depthCm + ' cm、基準 ' + (old?.d0 ?? '未設定') + ' → 約 ' + d0 + ' cm\nこの値で基準を設定しますか？')) return false;
  const checked = !!state.status;
  if (!checked && unusual) throw new Error('旧版または診断未取得のため大幅な基準変更は保留します');
  const cmd = checked ? [0x12, ...LE.u16(depthCm), ...LE.u16(s.dist)]
    : depthCm ? [0x11, ...LE.u16(depthCm)] : [0x10];
  const after = await calRun(cmd, 35000);
  await loadSettings();
  const saved = calRef();
  if (!saved || saved.d0 !== after.d0 || saved.theta0 !== after.th || saved.epoch !== after.ep ||
      Math.abs(saved.d0 - d0) > 5) throw new Error('基準の照合に失敗しました。再接続して確認してください');
  await diagnostics();
  log('基準の読み戻しを確認しました');
}
/* Two taps at least 1.5 s apart (glove bounce / impatient re-taps do not count), within 6 s. */
function twoTap(btn, label, action) {
  const now = Date.now();
  if (btn.dataset.armed) {
    if (now - +btn.dataset.armed < 1500) return;
    delete btn.dataset.armed; btn.textContent = label; action(); return;
  }
  btn.dataset.label = label; btn.dataset.armed = String(now); btn.textContent = '確認: 1.5 秒後にもう一度押すと実行';
  toast('もう一度押すと実行します（1.5 秒後から有効）');
  setTimeout(() => { if (btn.dataset.armed === String(now)) { delete btn.dataset.armed; btn.textContent = label; } }, 6000);
}

/* ---------- demo mode (?demo=1): sample data without a device, for docs/training ---------- */

function demoRecords(days = 12) {
  const out = []; const t0 = Math.floor(Date.now() / 1000 / 86400) * 86400 - days * 86400 + 8 * 3600;
  let seq = 0;
  for (let d = 0; d < days; d++) {
    for (let k = 0; k < 8; k++) {
      const epoch = t0 + d * 86400 + k * 10800;
      if (d === 5 && k === 3) continue; // a gap
      const depth = Math.max(0, 12 + d * 3.2 + Math.sin(k) * 1.5);
      const dist = Math.round(232 - depth / Math.cos(2.2 * Math.PI / 180));
      const bad = (d === 8 && k === 6);
      out.push({ flags_raw: 0x0d, flags: ['time_synced', 'lidar_ok', 'tilt_ok'], epoch, seq: seq++, dist_cm: bad ? null : dist,
        dist_var_cm2: bad ? null : (d === 3 && k === 2 ? 6 : 0), strength: bad ? 40 : 4800 + k * 30, n_frames: 100, n_valid: bad ? 0 : 97,
        n_out_of_range: bad ? 100 : 3, tilt_deg: 2.2, pitch_deg: -2.0, roll_deg: 0.8, imu_temp_c: -3.5 + k, lidar_temp_c: 20 + k,
        vbat_start_mv: 5900 - d * 8, vbat_end_mv: 5850 - d * 8 });
    }
  }
  return out;
}
function enterDemo() {
  state.deviceId = 'SG-DEMO';
  state.settings = { 'sg/sched/start_min': LE.u16(17 * 60), 'sg/sched/end_min': LE.u16(5 * 60), 'sg/sched/interval_min': LE.u16(180),
    'sg/sched/tz_min': LE.i16(540), 'sg/cal/d0_cm': LE.u16(232), 'sg/cal/theta0_cdeg': LE.i16(220), 'sg/cal/set_epoch': LE.u32(Math.floor(Date.now() / 1000) - 12 * 86400) };
  state.site = { name: 'デモ観測点', lat: 36.8612, lon: 138.7830, alt_m: 1250, accuracy_m: 6, source: 'gps', tz_min: 540, set_at: new Date().toISOString() };
  state.records = demoRecords(); state.snapshot = snapshotAtRead(); state.timeOk = true;
  $('nosupport').hidden = true;
  $('app-version').textContent += '　デモ表示';
  $('conn-state').textContent = 'SG-DEMO'; $('btn-connect').hidden = true; $('btn-disconnect').hidden = false;
  // The demo has no SMP connection. Keep controls useful for training
  // without executing any device or location request.
  $('btn-disconnect').textContent = 'デモ終了';
  $('btn-disconnect').onclick = () => location.replace(location.pathname);
  document.querySelectorAll('.needs-conn').forEach(el => {
    el.disabled = false;
    if (el.tagName === 'BUTTON') el.onclick = () => toast('デモ表示のため本体への操作はできません');
  });
  $('btn-download').onclick = $('btn-csv').onclick;
  $('history').textContent = 'デモ表示では実機の履歴は取得しません。';
  $('dev-time').textContent = new Date().toISOString().slice(0, 19) + 'Z（スマホとの差 +1 秒）'; $('dev-time').className = 'ok';
  renderSite();
  for (const def of SETTINGS_SCHEMA) {
    const v = settingValue(def, state.settings[def.key]);
    if (def.kind === 'hhmm') setSelectValue($('set-' + def.key), v, hhmm);
    else if (def.kind === 'choice') setSelectValue($('set-' + def.key), v, x => x + ' 分');
    else if (def.kind === 'display') $('set-' + def.key).textContent = settingDisplay(def, v);
  }
  $('tz-info').textContent = 'UTC+09:00（同期時にスマホから自動設定）';
  $('cal-ref').textContent = 'd0 = 232 cm, θ0 = 2.20°'; $('live-state').textContent = '動作中（センサ通電中、5 分で自動停止）';
  $('live-dist').textContent = 198; $('live-vert').textContent = 198; $('live-depth').textContent = '34.0'; $('live-tilt').textContent = '2.21';
  $('live-str').textContent = 4870; $('live-vbat').textContent = 5812; $('live-q').textContent = '10/10, var 0';
  $('dl-progress').textContent = '合計 ' + state.records.length + ' 件（デモデータ）';
  renderData();
  log('デモ表示モード: 本体には接続していません。?demo=1 を外すと通常動作に戻ります', 'warn');
}

/* ---------- init ---------- */

if (typeof window !== 'undefined') window.addEventListener('load', () => {
  renderSettingsForm();
  if (!navigator.bluetooth) { $('nosupport').hidden = false; $('btn-connect').disabled = true; }
  $('btn-connect').onclick = connect;
  $('btn-disconnect').onclick = () => {
    if (!state.smp) return;
    if (!state.timeOk) { twoTap($('btn-disconnect'), '切断', () => state.smp.disconnect()); toast('時刻が未同期です。同期せずに切断するならもう一度押してください', 'err'); return; }
    state.smp.disconnect();
  };
  $('btn-sync').onclick = busy($('btn-sync'), syncAll);
  $('btn-time').onclick = busy($('btn-time'), async () => { await syncTime(); await refreshStatus(); });
  $('btn-site-manual').onclick = busy($('btn-site-manual'), manualSite);
  $('btn-settings-save').onclick = busy($('btn-settings-save'), saveSettings);
  $('btn-settings-reload').onclick = busy($('btn-settings-reload'), loadSettings);
  $('btn-download').onclick = busy($('btn-download'), downloadAll);
  $('btn-showall').onclick = () => { state.showAll = !state.showAll; renderData(); };
  const saveClick = fn => async () => {
    try { const how = await fn(); toast(saveMessage(how)); }
    catch (e) { log(e.message, 'err'); toast('失敗: ' + e.message, 'err'); }
  };
  $('btn-csv').onclick = saveClick(exportCSV);
  $('btn-raw').onclick = saveClick(exportRaw);
  $('btn-share').onclick = async () => {
    if (!state.pending || !state.pending.list.length) return;
    try { await shareFiles(state.pending.list); toast('共有しました'); }
    catch (e) { if (e.name !== 'AbortError') { log(e.message, 'err'); toast('共有できませんでした: ' + e.message, 'err'); } }
  };
  $('btn-open').onclick = () => {
    const p = state.pending;
    if (!p || !p.list.length) return;
    const url = URL.createObjectURL(p.list[0].blob);
    if (!window.open(url, '_blank')) toast('別タブを開けませんでした（ポップアップ設定を確認）', 'err');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
  $('btn-copy').onclick = async () => {
    const t = state.pending && state.pending.text;
    if (!t) return;
    try { await navigator.clipboard.writeText(t); toast('CSV をコピーしました'); }
    catch (e) { $('save-text').select(); toast('コピーできませんでした。選択してコピーしてください', 'err'); }
  };
  /* localStorage throws when the browser blocks site data (private mode, some WKWebView setups). */
  try { const enc = localStorage.getItem('sg-csv-enc'); if (CSV_ENCODINGS[enc]) $('csv-enc').value = enc; } catch (e) { /* keep the default */ }
  $('csv-enc').onchange = () => { try { localStorage.setItem('sg-csv-enc', $('csv-enc').value); } catch (e) { /* not remembered */ } };
  renderSaveFallback();
  $('btn-live-on').onclick = busy($('btn-live-on'), liveOn); $('btn-live-off').onclick = busy($('btn-live-off'), liveOff);
  $('btn-cal-status').onclick = busy($('btn-cal-status'), async () => { await calStatus(); await diagnostics(); });
  $('btn-zero').onclick = () => twoTap($('btn-zero'), 'ZERO（無雪の地面）', busy($('btn-zero'), () => setReference(0)));
  $('btn-ref-depth').onclick = () => twoTap($('btn-ref-depth'), '積雪深で基準設定', busy($('btn-ref-depth'), () => setReference(parseInt($('depth-sel').value, 10))));
  $('depth-sel').innerHTML = Array.from({ length: 401 }, (_, i) => `<option value="${i}">${i} cm</option>`).join('');
  window.addEventListener('resize', () => state.records.length && drawChart());
  $('app-version').textContent = 'アプリ版 ' + APP_VERSION;
  if (new URLSearchParams(location.search).get('demo')) enterDemo();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js', {updateViaCache:'none'}).then(reg => {
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w && w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) toast('新しい版を取得しました。次回起動時に切り替わります'); });
      });
    }).catch(() => {});
  }
});
if (typeof module !== 'undefined') module.exports = { decodeRecords, crc16ccitt, isoLocal, RECORD_SCHEMA, CSV_COLUMNS };
