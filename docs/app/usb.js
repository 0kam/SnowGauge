/* Read-only USB CDC recovery. Commands are fixed here, never taken from the UI. */
'use strict';
const USBRecovery = (() => {
const data = typeof module === 'undefined' ? SGData : require('./records.js');
const codec = typeof module === 'undefined' ? CBOR : require('./cbor.js');
const clients = typeof module === 'undefined' ? { FSGroup, MirrorGroup, SMPError } : require('./smp.js');
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const clean = text => text.replace(/\x1b\[[0-9;?]*[a-zA-Z]|\r/g, '');
const words = v => [v >>> 8, v & 255];
function crc16(bytes) {
  let v = 0;
  for (const b of bytes) {
    v ^= b << 8;
    for (let i = 0; i < 8; i++) v = ((v << 1) ^ ((v & 0x8000) ? 0x1021 : 0)) & 65535;
  }
  return v;
}

class Reader {
  constructor(port) {
    this.input = port.readable.getReader();
    this.output = port.writable.getWriter();
    this.seq = 0;
    this.fs = new clients.FSGroup(this);
    this.mirror = new clients.MirrorGroup(this);
    this.pending = null;
  }
  async close() {
    try { await this.input.cancel(); } catch (_) {}
    this.input.releaseLock();
    this.output.releaseLock();
  }
  async read(timeout = 6000) {
    let timer;
    try {
      // Reuse the outstanding read after a timeout, so a late frame is never
      // silently consumed by a second reader.
      if (!this.pending) this.pending = this.input.read();
      const result = await Promise.race([this.pending, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('本体から応答がありません')), timeout);
      })]);
      this.pending = null;
      if (result.done) throw new Error('USBが切断されました');
      return decoder.decode(result.value, { stream: true });
    } finally { clearTimeout(timer); }
  }
  async shell(cmd) {
    if (!['', 'ble', 'rec count', 'rec ls', 'rec hex 0', 'cfg show', 'time', 'diag', 'diag log'].includes(cmd))
      throw new Error('未対応のコマンド');
    await this.output.write(encoder.encode((cmd || '\x15') + '\n'));
    let text = '';
    const until = Date.now() + (cmd === 'rec hex 0' ? 180000 : 15000);
    while (Date.now() < until && text.length < 1500000) {
      text += await this.read(cmd ? 8000 : 3000);
      const tail = clean(text.slice(-160));
      if (/sg:~\$\s*$/.test(tail)) {
        const response = clean(text);
        if (!cmd || response.includes(cmd + '\n')) return response;
      }
    }
    throw new Error('USBの応答を確認できません');
  }
  // Zephyr mcumgr shell framing. Only READ, for record files and SG status.
  async request(op, group, id, payload) {
    if (op !== 0 || !(group === 8 && id === 0 && (data.filePattern.test(payload.name.slice(6)) ||
        ['/lfs1/site.json', '/lfs1/boot.log', '/lfs1/boot.log.1'].includes(payload.name)) &&
        payload.name.startsWith('/lfs1/') || group === 64 && [0,1,2].includes(id)))
      throw new Error('読取専用です');
    const body = codec.encode(payload || {}), seq = this.seq = (this.seq + 1) & 255;
    const frame = [0, 0, ...words(body.length), ...words(group), seq, id, ...body];
    const bytes = [...words(frame.length + 2), ...frame, ...words(crc16(frame))];
    if (bytes.length > 90) throw new Error('ファイル名が長すぎます');
    await this.output.write(encoder.encode('\x06\x09' + btoa(String.fromCharCode(...bytes)) + '\n'));
    let text = '', buf = [];
    const until = Date.now() + 20000;
    while (Date.now() < until && text.length < 10000) {
      text += await this.read(12000);
      while (text.includes('\n')) {
        const end = text.indexOf('\n'), line = text.slice(0,end).replace(/\r/g, '');
        text = text.slice(end + 1);
        const match = line.match(/(\x06\x09|\x04\x14)([A-Za-z0-9+/=]+)$/);
        if (!match) continue;
        if (match[1] === '\x06\x09') buf = [];
        for (const ch of atob(match[2])) buf.push(ch.charCodeAt(0));
        if (buf.length < 2) continue;
        const len = (buf[0] << 8) + buf[1];
        if (len > 4096 || len < 10 || buf.length > len + 2) throw new Error('USB応答の長さが不正です');
        if (buf.length < len + 2) continue;
        if (crc16(buf.slice(2)) || (buf[2] & 7) !== 1 || buf[8] !== seq || buf[9] !== id ||
            ((buf[6] << 8) | buf[7]) !== group || ((buf[4] << 8) | buf[5]) !== len - 10)
          throw new Error('USB応答の検査に失敗しました');
        const r = codec.decode(Uint8Array.from(buf.slice(10, -2)));
        if (r.rc || r.err?.rc) throw new clients.SMPError(r.rc || r.err.rc);
        return r;
      }
    }
    throw new Error('USB応答が途中で止まりました');
  }
}

function counts(text) {
  const m = text.match(/records=(\d+)\s+next seq=(\d+)\s+fs=(mounted|NOT mounted)\s+mirror=(\d+)\/(\d+)/);
  return m ? { next:+m[2], mounted:+(m[3] === 'mounted'), used:+m[4], capacity:+m[5] } : null;
}
async function recover(port, progress) {
  const link = new Reader(port);
  const raw = {}, warnings = [], logs = [];
  async function shell(cmd) {
    const text = await link.shell(cmd);
    logs.push(text);
    return text;
  }
  let snapshot;
  try {
    progress('SnowGauge の接続を確認中');
    await link.shell('');
    const deviceId = (await shell('ble')).match(/name=(SG-(?:(?:TSD|TFM)-)?[0-9A-F]{4})\s/i)?.[1];
    if (!deviceId) throw new Error('SnowGaugeの機器名を確認できません。接続先を確認してください');
    snapshot = { deviceId, collected: new Date().toISOString(), history: [], tz: 0, transport: 'USB' };
    progress(deviceId + '　設定と記録一覧を確認中');
    const before = counts(await shell('rec count'));
    if (!before) warnings.push('本体の件数を確認できません');
    const cfg = await shell('cfg show');
    const sched = cfg.match(/schedule: (\d+):(\d+)-(\d+):(\d+) local, every (\d+) min, tz ([+-]?\d+)/);
    if (sched) Object.assign(snapshot, { start: +sched[1]*60 + +sched[2], end: +sched[3]*60 + +sched[4], interval: +sched[5], tz: +sched[6] });
    else warnings.push('設定を取得できません。時刻はUTCで表示します');
    const cal = cfg.match(/cal: d0=(\d+) cm theta0=(-?[\d.]+) deg set_epoch=(\d+)/);
    if (cal && +cal[1]) snapshot.history = [{ d0:+cal[1], theta0:+cal[2], epoch:+cal[3] }];
    await shell('time');
    await shell('diag');
    const listing = await shell('rec ls');
    if (listing.includes('list failed')) warnings.push('外部ファイル一覧を取得できません');
    const files = [...listing.matchAll(/^\/lfs1\/(\S+) (\d+)\s*$/gm)].map(m => ({name:m[1],len:+m[2]}));
    let status;
    try {
      status = await link.mirror.status();
      snapshot.history = status.cal;
    } catch (e) {
      warnings.push('詳細診断なし。旧版または応答不良。取得した範囲を確認してください');
    }
    snapshot.status = status || before;
    try {
      progress(deviceId + '　内蔵の控えを取得中');
      raw['mirror.bin'] = await link.mirror.download((n,t) => progress(deviceId + '　内蔵 ' + n + ' / ' + t + ' 件'), before?.used);
    } catch (e) {
      if (e.partial) raw['mirror.partial'] = e.partial;
      progress(deviceId + '　旧版の読取方法を試しています');
      const text = await shell('rec hex 0');
      const rows = text.match(/^[0-9a-f]{80}$/gmi) || [];
      raw['mirror.bin'] = Uint8Array.from((rows.join('').match(/../g) || []), b => parseInt(b, 16));
      warnings.push('内蔵は旧方式で取得。読み取れた ' + rows.length + ' 件のみ収録');
      if (!before || rows.length !== before.used) warnings.push('内蔵の件数が不一致です');
    }
    for (const f of files) {
      if (!data.filePattern.test(f.name) && !['site.json','boot.log','boot.log.1'].includes(f.name)) continue;
      progress(deviceId + '　外部 ' + f.name);
      try {
        raw[f.name] = await link.fs.download('/lfs1/' + f.name, null, f.len);
        if (f.name === 'site.json') {
          const site = JSON.parse(new TextDecoder().decode(raw[f.name]));
          if (site?.device_id && site.device_id !== deviceId) warnings.push('サイト名の機器が異なるためCSVには反映しません');
          else snapshot.site = site;
        }
      } catch (e) {
        if (e.partial) raw[f.name] = e.partial;
        warnings.push(f.name + ' 取得不完全 ' + e.message);
      }
    }
    const after = counts(await shell('rec count'));
    if (!after || before?.next !== after.next || before?.used !== after.used ||
        (status && status.next !== after.next)) warnings.push('途中で件数が変化しました。再取得してください');
    if (status) {
      const final = await link.mirror.status();
      if (status.next !== final.next || status.external !== final.external ||
          status.valid !== final.valid || JSON.stringify(status.cal) !== JSON.stringify(final.cal))
        warnings.push('回収中に記録または基準が変化しました。再取得してください');
    }
    if (!raw['boot.log']) await shell('diag log');
  } catch (e) {
    if (!snapshot) throw e;
    warnings.push('読取中断 ' + e.message + '。再取得してください');
  } finally { await link.close(); }
  const result = data.check(raw, snapshot, warnings);
  return { snapshot, result, blob: data.archive(raw, snapshot, result, {'console.txt':logs.join('\n')}) };
}
return { recover, Reader, crc16 };
})();
if (typeof module !== 'undefined') module.exports = USBRecovery;
