import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {ScheduleHub} from '../worker/src/scheduler.mjs';
import {HALF_HOUR as H, DAY, instantAt, daySlots, weekBounds, weekOf, addDays, dateAt,
  mergeIntervals, replaceRange, copyWeek, responseState, bestWindows} from '../static/scheduler-core.mjs';

// Real roster identities; time vectors exercise interval boundaries rather than
// asserting fictional player availability. None of these records go to live storage.
const roster=JSON.parse(fs.readFileSync(new URL('../data/players.json',import.meta.url))).players.map(p=>p.riotId);
const zone='America/New_York';
const week=weekOf(Date.now(),zone),[start,end]=weekBounds(week,zone);
const slot=instantAt(addDays(week,4),20*60,zone);
function harness() {
  const data=new Map();
  const storage={async get(k){return structuredClone(data.get(k));},async put(k,v){data.set(k,structuredClone(v));},
    async list({prefix}){return new Map([...data].filter(([k])=>k.startsWith(prefix)));},
    async transaction(fn){const before=structuredClone(data);try{return await fn(storage);}catch(e){data.clear();for(const [k,v]of before)data.set(k,v);throw e;}}};
  const env={KV:{async get(key){return key==='data'?{players:{players:roster.map(riotId=>({riotId}))}}:null;}}};
  const hub=new ScheduleHub({storage},env);
  return {hub,storage,env,data};
}
const payload=(changes={})=>({playerId:roster[0],version:0,requestId:crypto.randomUUID(),start,end,
  intervals:[[slot,slot+4*H]],answered:true,timezone:zone,...changes});
const request=body=>new Request('https://schedule.local/schedule',body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{});
async function post(hub,body){const res=await hub.fetch(request(body));return {status:res.status,data:await res.json()};}

test('local weeks and slots handle both daylight-saving transitions',()=>{
  assert.equal(daySlots('2026-03-08',zone).length,46);
  assert.equal(daySlots('2026-11-01',zone).length,50);
  assert.equal(instantAt('2026-03-08',150,zone),null);
  assert.equal(weekBounds('2026-03-02',zone)[1]-weekBounds('2026-03-02',zone)[0],167*3600000);
  assert.equal(weekBounds('2026-10-26',zone)[1]-weekBounds('2026-10-26',zone)[0],169*3600000);
  const ny=instantAt('2026-12-18',20*60,zone);
  assert.equal(ny,instantAt('2026-12-18',17*60,'America/Los_Angeles'));
});

test('copying a week preserves local wall time across a DST boundary',()=>{
  const old=instantAt('2026-03-06',20*60,zone);
  const copied=copyWeek([[old,old+4*H]],'2026-03-02',zone);
  assert.deepEqual(copied,[[instantAt('2026-03-13',20*60,zone),instantAt('2026-03-13',22*60,zone)]]);
  assert.equal(copied[0][0]-old,7*DAY-3600000);
});

test('local half hours in quarter-offset zones can be saved and recommended',async()=>{
  const {hub}=harness(), timezone='Asia/Kathmandu', [s,e]=weekBounds(week,timezone), t=instantAt(addDays(week,4),1200,timezone);
  assert.equal((await post(hub,payload({start:s,end:e,intervals:[[t,t+4*H]],timezone}))).status,200);
  const records=Object.fromEntries(roster.slice(0,2).map(id=>[id,{intervals:[[t,t+4*H]]}]));
  const result=bestWindows(records,roster,s,e,4*H,2,s);
  assert.equal(result.results[0].start,t);
});

test('interval edits preserve adjacent weeks and merge contiguous selections',()=>{
  assert.deepEqual(mergeIntervals([[4,8],[1,3],[3,5]]),[[1,8]]);
  assert.deepEqual(replaceRange([[0,10],[20,30]],5,25,[[12,15]]),[[0,5],[12,15],[25,30]]);
});

test('matching requires the same players for the whole session',()=>{
  const selected=roster.slice(0,6),records=Object.fromEntries(selected.map(id=>[id,{intervals:[],responses:[]}])) ;
  for(const id of selected.slice(0,4))records[id].intervals=[[slot,slot+4*H]];
  records[selected[4]].intervals=[[slot,slot+2*H]];
  records[selected[5]].intervals=[[slot+2*H,slot+4*H]];
  let result=bestWindows(records,selected,slot,slot+4*H,4*H,5,slot);
  assert.equal(result.enough,false);assert.equal(result.results[0].players.length,4);
  records[selected[4]].intervals=[[slot,slot+4*H]];
  result=bestWindows(records,selected,slot,slot+4*H,4*H,5,slot);
  assert.equal(result.enough,true);assert.equal(result.results[0].players.length,5);
});

test('missing, partial and explicitly unavailable responses remain distinct',()=>{
  assert.equal(responseState(null,start,end),'unknown');
  assert.equal(responseState({responses:[[start,start+DAY]],intervals:[]},start,end),'partial');
  assert.equal(responseState({responses:[[start,end]],intervals:[]},start,end),'unavailable');
});

test('shared writes survive object recreation and do not overwrite other players',async()=>{
  const h=harness(),a=payload(),b=payload({playerId:roster[1]});
  const responses=await Promise.all([post(h.hub,a),post(h.hub,b)]);
  assert(responses.every(r=>r.status===200));
  const fresh=new ScheduleHub({storage:h.storage},h.env), result=await (await fresh.fetch(request())).json();
  assert.equal(result.records[roster[0]].version,1);assert.equal(result.records[roster[1]].version,1);
  assert.deepEqual(result.records[roster[0]].intervals,a.intervals);
  assert.equal(result.records[roster[2]].version,0);
  assert.equal(result.records[roster[0]].requests,undefined);
});

test('stale concurrent writes conflict and a lost-response retry is idempotent',async()=>{
  const {hub}=harness(),original=payload();
  const responses=await Promise.all([post(hub,original),post(hub,payload({intervals:[]}))]);
  assert.deepEqual(responses.map(x=>x.status),[200,409]);
  const repeated=await post(hub,original);
  assert.equal(repeated.status,200);assert.equal(repeated.data.record.version,1);assert.equal(repeated.data.replayed,true);
  assert.equal((await post(hub,{...original,intervals:[]})).status,400);
});

test('saving an overlapping timezone view preserves out-of-view availability',async()=>{
  const {hub}=harness();
  await post(hub,payload({intervals:[[start,start+H],[slot,slot+H]]}));
  const [westStart,westEnd]=weekBounds(week,'America/Los_Angeles');
  const r=await post(hub,payload({version:1,start:westStart,end:westEnd,intervals:[],timezone:'America/Los_Angeles'}));
  assert.equal(r.status,200);assert.deepEqual(r.data.record.intervals,[[start,start+H]]);
});

test('undoing the first response restores not-answered instead of unavailable',async()=>{
  const {hub}=harness();await post(hub,payload());
  const r=await post(hub,payload({version:1,intervals:[],answered:false}));
  assert.equal(r.status,200);assert.equal(responseState(r.data.record,start,end),'unknown');
});

test('invalid names, ranges, timezone and oversized bodies cannot mutate storage',async()=>{
  const {hub,data}=harness();
  for(const changes of [{playerId:'not-in-roster'},{intervals:[[slot+1,slot+H]]},{intervals:[[end,end+H]]},
    {intervals:[[slot+H,slot]]},{answered:false},{version:-1},{timezone:'not-a-zone'},{start:start-200*DAY}])
    assert.equal((await post(hub,payload(changes))).status,400);
  assert.equal((await post(hub,{...payload(),padding:'x'.repeat(33000)})).status,413);
  assert.equal(data.size,0);
});

test('failed durable writes return a retryable error without reporting success',async()=>{
  const {hub,storage,data}=harness();storage.put=async()=>{throw new Error('storage unavailable');};
  assert.equal((await post(hub,payload())).status,503);assert.equal(data.size,0);
});
