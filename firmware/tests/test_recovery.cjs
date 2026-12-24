/* Run with node. No device or packages required. */
const assert = require('node:assert/strict');
const data = require('../../docs/app/records.js');
const { MirrorGroup, FSGroup } = require('../../docs/app/smp.js');
const { crc16 } = require('../../docs/app/usb.js');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const raw = (seq, dist = 318) => {
  const b = Buffer.alloc(40);
  b.writeUInt16LE(0x5347); b[2] = 1; b[3] = 13;
  b.writeUInt32LE(1795000000 + 3600 * seq, 4);
  b.writeUInt32LE(seq, 8); b.writeUInt16LE(dist, 12);
  b.writeUInt16LE(247, 24); b.writeUInt16LE(data.crc16ccitt(b.subarray(0, 38)), 38);
  return b;
};
const meta = { deviceId:'SG-TSD-AAAA', tz:540, interval:60, start:0, end:0, history: [
  {first:3, d0:320, theta0:2.47}, {first:1, d0:318, theta0:1.53}],
  status:{ mounted:1, used:3, next:6 } };
const group = replies => ({request:async () => replies.shift()});
async function main() {
  assert.equal(crc16(Buffer.from('123456789')),0x31c3);
  const night = {start:17*60, end:5*60, interval:180, tz:0};
  const day = 18000*86400;
  assert(!data.scheduleGap(day+5*3600+5,day+17*3600+3,night));
  assert(data.scheduleGap(day+5*3600+5,day+20*3600+3,night));
  assert(!data.scheduleGap(day+23*3600+4,day+26*3600+8,night));
  assert(data.scheduleGap(day+23*3600+4,day+29*3600+8,night));
  const corrupt = raw(2);
  corrupt[15] ^= 1;
  const files = {
    'rec_202611.bin': Buffer.concat([raw(0),raw(1),raw(1),corrupt,raw(3),Buffer.of(1)]),
    'mirror.bin': Buffer.concat([raw(0),raw(1,111),raw(4)]) };
  const {records, report} = data.check(files,meta);
  assert.equal(records.length,5);
  assert.equal(report.duplicate,1); assert.equal(report.conflicts,1);
  assert.equal(report.overlaps,1);
  assert.deepEqual(report.missing, [[2,2],[5,5]]);
  assert(report.warnings.some(w=>w.includes('41 バイト')));
  assert.equal(data.derived(records[0],meta).depth,null);
  assert.equal(data.derived(records[1],meta).depth,0);
  assert.equal(data.derived(records[3],meta).depth,2);
  assert.equal(data.derived(records[3],{...meta, history:[]}).depth,null);
  assert.equal(data.csvText(records,meta).split('\r\n').length,7);
  const ok = {off:0, total:2, data:raw(0)};
  for (const end of [{off:1,data:raw(1),total:3}, {off:0,data:raw(1),total:2},
      {off:1,total:2,data:Buffer.alloc(0)}, {off:1,total:2,data:Buffer.alloc(39)}]) {
    await assert.rejects(new MirrorGroup(group([ok,end])).download(),e => e.partial.length===40);
  }
  const good = await new MirrorGroup(group([ok,{off:1,total:2,data:raw(1)}])).download();
  assert.deepEqual(Buffer.from(good),Buffer.concat([raw(0),raw(1)]));
  await assert.rejects(new FSGroup(group([{off:0,len:100,data:raw(0)}])).download('a', null, 40));
  await assert.rejects(new FSGroup(group([{off:0,len:80,data:raw(0)},{off:41,data:raw(1)}])).download('a'));
  // The old firmware fallback must check past a three-month gap. Only
  // ENOENT can mean absence; timeouts make the listing incomplete.
  const ctx=vm.createContext({navigator:{userAgent:''}, SGData:data, fail:false, console});
  vm.runInContext(readFileSync(require.resolve('../../docs/app/app.js'),'utf8'),ctx);
  const result = await vm.runInContext(`(async()=>{
    let probes=0;
    state.smp={connected:true, fs:{stat:async()=>{
      if (++probes===20) return {len:40};
      if(fail) throw Error('timeout');
      throw {rc:5};
    }}};
    const first=await listRecordFiles(state,[]);
    const count=probes, warnings=[]; fail=true;
    await listRecordFiles(state,warnings);
    const previous=state;
    state=freshState();
    let stale=false;
    try{guard(previous)}catch{stale=true}
    return [first.length,count,warnings.some(x=>x.includes('timeout')),stale,calRef()];
  })()`,ctx);
  assert.deepEqual(Array.from(result),[1,37,true,true,null]);
  console.log('PASS positions, lengths, truncation, CRC, conflicts, missing sequences, calibration boundaries, old FW, stale sessions');
}
main().catch(e=>{console.error(e);process.exitCode=1});
