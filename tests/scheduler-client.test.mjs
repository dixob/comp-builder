import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Scheduler} from '../static/scheduler.mjs';
import {weekBounds,HALF_HOUR,daySlots,addDays,replaceRange} from '../static/scheduler-core.mjs';
const roster=JSON.parse(fs.readFileSync(new URL('../data/players.json',import.meta.url))).players.map(p=>p.riotId);
function setup(t) {
  globalThis.window={addEventListener(){}};
  globalThis.document={addEventListener(){},hidden:false};
  t.after(()=>{delete globalThis.window;delete globalThis.document;});
  const s=new Scheduler({roster,url:'https://schedule.local'});
  s.render=()=>{};s.backup=()=>{};s.ready=true;s.who=roster[0];
  s.records[roster[0]]={version:0,intervals:[],responses:[]};s.resetDraft();
  const [start,end]=weekBounds(s.week,s.zone);
  t.after(()=>clearTimeout(s.saveTimer));
  return {s,start,end};
}
function mark(s,start,end) {s.draft={...s.draft,intervals:[[start,start+4*HALF_HOUR]],answered:true};s.generation++;s.dirty=true;}
const receipt=(s,payload,version=payload.version+1)=>({version,intervals:payload.intervals,unavailable:payload.unavailable||[],responses:[[payload.start,payload.end]],updatedAt:new Date().toISOString()});

test('edits made during an in-flight save remain dirty for the next revision',async t=>{
  const {s,start,end}=setup(t);mark(s,start,end);
  let resolve,body;s.request=async options=>{body=JSON.parse(options.body);return new Promise(r=>resolve=r);};
  const pending=s.save();
  s.draft.intervals.push([start+8*HALF_HOUR,start+10*HALF_HOUR]);s.generation++;
  resolve({ok:true,status:200,data:{record:receipt(s,body)}});await pending;
  assert.equal(s.dirty,true);assert.equal(s.draft.version,1);assert.equal(s.draft.intervals.length,2);
});

test('network retry reuses the exact operation ID instead of duplicating a save',async t=>{
  const {s,start,end}=setup(t);mark(s,start,end);const bodies=[];
  s.request=async options=>{bodies.push(JSON.parse(options.body));if(bodies.length===1)throw new Error('lost response');return {ok:true,status:200,data:{record:receipt(s,bodies[1]),replayed:true}};};
  await s.save();assert.equal(s.dirty,true);assert.match(s.error,/Not saved/);
  await s.save();assert.deepEqual(bodies[0],bodies[1]);assert.equal(s.dirty,false);
});

test('conflict retains local edits until the user chooses a version',async t=>{
  const {s,start,end}=setup(t);mark(s,start,end);const intervals=structuredClone(s.draft.intervals);
  const record={version:2,intervals:[],responses:[[start,end]]};
  s.request=async()=>({ok:false,status:409,data:{record}});
  await s.save();assert.equal(s.dirty,true);assert.deepEqual(s.draft.intervals,intervals);assert.deepEqual(s.conflict,record);
  await s.action('reload');assert.equal(s.dirty,false);assert.equal(s.draft.version,2);assert.deepEqual(s.draft.intervals,[]);
});

test('retry detects a later device edit after an earlier successful but lost response',async t=>{
  const {s,start,end}=setup(t);mark(s,start,end);
  s.request=async options=>({ok:true,status:200,data:{replayed:true,record:receipt(s,JSON.parse(options.body),3)}});
  await s.save();assert.equal(s.conflict.version,3);assert.equal(s.dirty,true);
});

test('a late poll cannot replace edits that began while the request was in flight',async t=>{
  const {s,start,end}=setup(t);let resolve;
  s.request=async()=>new Promise(r=>resolve=r);
  const pending=s.load();mark(s,start,end);
  resolve({ok:true,status:200,data:{roster,records:Object.fromEntries(roster.map(id=>[id,{version:0,intervals:[],responses:[]}]))}});
  await pending;assert.equal(s.draft.intervals.length,1);assert.equal(s.dirty,true);
});


test('date toggle saves 8–11 PM, clears only that evening, and supports undo',async t=>{
  const {s}=setup(t);const date=addDays(s.week,10),slots=daySlots(date,s.zone,true);
  s.week=addDays(s.week,7);s.resetDraft();
  const start=slots[0],end=slots.at(-1)+HALF_HOUR;
  const outside=[start-2*HALF_HOUR,start-HALF_HOUR];
  s.draft.intervals=[outside];
  s.toggleDay(date);
  assert.equal(slots.length,6);
  assert.match(s.labelTime(start),/8:00 PM/);assert.match(s.labelTime(end),/11:00 PM/);
  assert.deepEqual(s.draft.intervals,[outside,[start,end]]);assert.equal(s.dirty,true);
  let payload;s.request=async options=>{payload=JSON.parse(options.body);return {ok:true,status:200,data:{record:receipt(s,payload)}};};
  await s.save();assert.equal(s.dirty,false);assert.deepEqual(payload.intervals,[outside,[start,end]]);
  s.toggleDay(date);assert.deepEqual(s.draft.intervals,[outside]);
  await s.action('undo');assert.deepEqual(s.draft.intervals,[outside,[start,end]]);
});

test('date toggle fills a partial evening and ignores past dates or missing identity',t=>{
  const {s}=setup(t);const date=addDays(s.week,10),slots=daySlots(date,s.zone,true);
  s.week=addDays(s.week,7);s.resetDraft();
  s.draft.intervals=[[slots[1],slots[3]]];s.toggleDay(date);
  assert.deepEqual(s.draft.intervals,[[slots[0],slots.at(-1)+HALF_HOUR]]);
  const before=structuredClone(s.draft.intervals);s.toggleDay('2020-01-01');assert.deepEqual(s.draft.intervals,before);
  s.who='';s.toggleDay(date);assert.deepEqual(s.draft.intervals,before);
});

test('default evenings remain six half-hours across daylight saving changes',()=>{
  for(const date of ['2026-03-08','2026-11-01']) {
    const slots=daySlots(date,'America/New_York',true);
    assert.equal(slots.length,6);
    assert.equal(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric'}).format(slots[0]),'8 PM');
  }
});

test('evening overlap distinguishes full, partial, unavailable, and unanswered players',t=>{
  const {s}=setup(t);const date=addDays(s.week,10),[start,end]=s.eveningBounds(date);
  s.week=addDays(s.week,7);s.resetDraft();
  s.records[roster[0]]={version:1,intervals:[[start,end]],responses:[[start,end]]};
  s.records[roster[1]]={version:1,intervals:[[start,start+4*HALF_HOUR]],responses:[[start,end]]};
  s.records[roster[2]]={version:1,intervals:[],responses:[[start,end]]};
  s.showDetail(start,end);
  assert.deepEqual(s.availablePlayers.map(p=>p.id),[roster[0]]);
  assert.equal(s.detail,'');
  s.mode='group';const markup=s.calendarHTML([date],s.records);
  assert.match(markup,/1 available all evening/);
});

test('rapid whole-day toggles save only the final choice',async t=>{
  const {s}=setup(t);const date=addDays(s.week,10);
  s.week=addDays(s.week,7);s.resetDraft();
  s.toggleDay(date);s.toggleDay(date);s.toggleDay(date);
  let payload;s.request=async options=>{payload=JSON.parse(options.body);return {ok:true,status:200,data:{record:receipt(s,payload)}};};
  await s.save();assert.deepEqual(payload.intervals,[]);assert.deepEqual(payload.unavailable,[]);assert.equal(s.dirty,false);
});


test('shared refresh updates the selected evening detail along with the counts',async t=>{
  const {s}=setup(t);const [start,end]=s.eveningBounds(addDays(s.week,3));
  s.mode='group';s.highlight={start,end};
  s.records[roster[1]]={version:1,intervals:[],responses:[[start,end]]};s.showDetail(start,end);
  assert.equal(s.availablePlayers.length,0);
  const records=structuredClone(s.records);
  records[roster[1]]={version:2,intervals:[[start,end]],responses:[[start,end]]};
  s.request=async()=>({ok:true,status:200,data:{roster,records}});
  await s.load();assert.deepEqual(s.availablePlayers.map(p=>p.id),[roster[1]]);
  assert.equal(s.detail,'');
});


test('month calendar aligns Monday-first across year and leap-year boundaries',t=>{
  const {s}=setup(t);s.view='month';s.month='2026-12-01';
  assert.equal(s.monthDates()[0],'2026-11-30');assert.equal(s.monthDates().at(-1),'2027-01-03');
  assert.equal(s.shiftMonth(1),'2027-01-01');assert.equal(s.shiftMonth(-1),'2026-11-01');
  s.month='2028-02-01';assert.equal(s.monthDates().filter(d=>d.startsWith('2028-02')).length,29);
  s.month='2027-05-01';assert.equal(s.monthDates().length,42);
});

test('month edits save by week and retain previously saved weeks',async t=>{
  const {s}=setup(t);s.view='month';const first=addDays(s.week,10),second=addDays(s.week,17);
  const bodies=[];
  s.request=async options=>{const p=JSON.parse(options.body);bodies.push(p);const old=s.record();
    return {ok:true,status:200,data:{record:{version:p.version+1,intervals:replaceRange(old.intervals,p.start,p.end,p.intervals),responses:replaceRange(old.responses,p.start,p.end,[[p.start,p.end]])}}};};
  s.toggleDay(first);assert.equal(s.dirty,true);
  const week=s.week;s.toggleDay(second);assert.equal(s.week,week);
  await s.save();s.toggleDay(second);await s.save();
  assert.deepEqual(s.record().intervals,[s.eveningBounds(first),s.eveningBounds(second)]);
  assert.equal(bodies.length,2);assert.equal(bodies[1].version,1);
});

test('five-player readiness uses full-evening players and stays green above five',t=>{
  const {s}=setup(t);s.mode='group';const date=addDays(s.week,10),[start,end]=s.eveningBounds(date);
  for(const id of roster.slice(0,4))s.records[id]={intervals:[[start,end]],responses:[],version:1};
  s.records[roster[4]]={intervals:[[start,start+4*HALF_HOUR]],responses:[],version:1};
  let html=s.calendarHTML([date],s.records);assert.match(html,/4 free/);assert.doesNotMatch(html,/sched-ready/);
  s.records[roster[4]].intervals=[[start,end]];html=s.calendarHTML([date],s.records);assert.match(html,/5 free/);assert.match(html,/sched-ready/);
  s.records[roster[5]]={intervals:[[start,end]],responses:[],version:1};assert.match(s.calendarHTML([date],s.records),/6 free/);
});


test('a fifth possible player keeps the fill neutral until they answer',t=>{
  const {s}=setup(t),date=addDays(s.week,10),evening=s.eveningBounds(date);
  for(const id of roster.slice(0,4))s.records[id]={intervals:[evening]};
  for(const id of roster.slice(5))s.records[id]={unavailable:[evening]};
  const cell=()=>s.calendarHTML([date],s.records);
  assert.doesNotMatch(cell(),/sched-impossible|sched-ready/);
  s.records[roster[4]]={unavailable:[evening]};
  assert.match(cell(),/sched-impossible/);
  s.records[roster[4]]={intervals:[evening]};
  assert.match(cell(),/sched-ready/);
});

test('the scheduler defaults to a single shared month and navigation advances by month',async t=>{
  const {s}=setup(t);assert.equal(s.view,'month');assert.equal(s.mode,'group');
  const initial=s.month,next=s.shiftMonth(1);
  await s.action('next');assert.equal(s.month,next);
  await s.action('previous');assert.equal(s.month,initial);
});

test('the shared evening defaults to Eastern and follows summer and winter offsets',t=>{
  const {s}=setup(t);assert.equal(s.zone,'America/New_York');assert.equal(s.zoneLabel(),'Eastern (ET)');
  assert.equal(new Date(s.eveningBounds('2027-01-15')[0]).toISOString(),'2027-01-16T01:00:00.000Z');
  assert.equal(new Date(s.eveningBounds('2027-07-15')[0]).toISOString(),'2027-07-16T00:00:00.000Z');
});


for(const view of ['week','month'])test(view+' group calendar toggles the selected player and updates the shared preview',async t=>{
  const {s}=setup(t);s.view=view;s.mode='group';const date=addDays(s.week,10);
  s.selectGroupDay(date);assert.equal(s.dirty,true);assert.deepEqual(s.draft.intervals,[s.eveningBounds(date)]);
  assert.deepEqual(s.availablePlayers.map(p=>p.id),[s.who]);
  s.selectGroupDay(date);assert.deepEqual(s.draft.intervals,[]);assert.equal(s.availablePlayers.length,0);
});

test('group day selection is read-only without a player in either view',t=>{
  const {s}=setup(t),date=addDays(s.week,3);s.who='';
  for(const view of ['week','month']){s.view=view;s.selectGroupDay(date);assert.equal(s.dirty,false);}
});


test('player status is specific to the selected evening, regardless of weekly response coverage',t=>{
  const {s,start,end}=setup(t);const date=addDays(s.week,3),[a,b]=s.eveningBounds(date);
  s.records[roster[0]]={version:1,intervals:[[a,b]],responses:[[start,end]]};
  s.records[roster[1]]={version:1,intervals:[],responses:[[start,end]]};
  s.highlight={start:a,end:b};let html=s.dateStatusHTML();
  assert.match(html,/1 available/);assert.equal((html.match(/✓ Available/g)||[]).length,1);
  assert.equal((html.match(/Not answered/g)||[]).length,roster.length-1);assert.doesNotMatch(html,/>[^<]*responded/i);
  const [c,d]=s.eveningBounds(addDays(date,1));s.highlight={start:c,end:d};html=s.dateStatusHTML();
  assert.match(html,/0 available/);assert.doesNotMatch(html,/✓ Available/);
  assert.equal((html.match(/Not answered/g)||[]).length,roster.length);
});

for(const view of ['week','month'])test(view+' taps cycle available, unavailable, unanswered with shared saves',async t=>{
  const {s}=setup(t);s.view=view;const date=addDays(s.week,10),slot=s.eveningBounds(date);
  s.request=async options=>{const p=JSON.parse(options.body);return {ok:true,status:200,data:{record:receipt(s,p)}};};
  s.selectGroupDay(date);await s.save();assert.deepEqual(s.record().intervals,[slot]);assert.deepEqual(s.record().unavailable,[]);
  s.selectGroupDay(date);assert.match(s.dateStatusHTML(),/✕ Unavailable/);await s.save();
  assert.deepEqual(s.record().intervals,[]);assert.deepEqual(s.record().unavailable,[slot]);
  s.resetDraft();s.highlight={start:slot[0],end:slot[1]};assert.match(s.dateStatusHTML(),/✕ Unavailable/);
  s.selectGroupDay(date);await s.save();assert.deepEqual(s.record().unavailable,[]);
  assert.doesNotMatch(s.dateStatusHTML(),/✕ Unavailable|✓ Available/);
  assert.equal((s.dateStatusHTML().match(/Not answered/g)||[]).length,roster.length);
});

test('undo restores unavailable and shared polling shows an explicit negative only for that day',async t=>{
  const {s,start,end}=setup(t),date=addDays(s.week,10),slot=s.eveningBounds(date);
  s.selectGroupDay(date);s.selectGroupDay(date);s.selectGroupDay(date);
  await s.action('undo');assert.deepEqual(s.draft.unavailable,[slot]);assert.deepEqual(s.draft.intervals,[]);
  s.dirty=false;s.resetDraft();s.highlight={start:slot[0],end:slot[1]};
  s.request=async()=>({ok:true,status:200,data:{roster,records:{[roster[1]]:{version:1,intervals:[],unavailable:[slot],responses:[[start,end]]}}}});
  await s.load();assert.match(s.dateStatusHTML(),/✕ Unavailable/);
  const next=s.eveningBounds(addDays(date,1));s.highlight={start:next[0],end:next[1]};
  assert.doesNotMatch(s.dateStatusHTML(),/✕ Unavailable/);
});
