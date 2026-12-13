import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {spawnSync} from 'node:child_process';

// Recorded Riot/OP.GG evidence only. IDs and a compact match were extracted
// from the existing cache; tests vary clocks/transport, not match outcomes.
const root = new URL('../', import.meta.url);
const players = JSON.parse(fs.readFileSync(new URL('tests/fixtures/historical-players.json', root)));
const match = JSON.parse(fs.readFileSync(new URL('tests/fixtures/recorded-flex-match.json', root)));
const ids = JSON.parse(fs.readFileSync(new URL('tests/fixtures/recorded-match-ids.json', root)));
const source = fs.readFileSync(new URL('worker/src/index.js', root), 'utf8')
  .replace("'./duo-timeline.mjs'",JSON.stringify(new URL('worker/src/duo-timeline.mjs',root).href))
  .replace("'./leaderboard.mjs'",JSON.stringify(new URL('worker/src/leaderboard.mjs',root).href))
  .replace("'./scheduler.mjs'",JSON.stringify(new URL('worker/src/scheduler.mjs',root).href))
  .replace("'./scoring.generated.mjs'",JSON.stringify(new URL('worker/src/scoring.generated.mjs',root).href));
const { StateHub, DraftHub, default: worker, compactMatch, matchExclusion, initializeHistory,
  rebuildHistory, expireHistory, historyStatus } = await import('data:text/javascript;base64,' +
    Buffer.from(source + '\nexport {compactMatch,matchExclusion,initializeHistory,rebuildHistory,expireHistory,historyStatus};').toString('base64'));
const response = body => new Response(JSON.stringify(body));

function seed(legacy = false) {
  const state = {
    config: { platform: 'na1', queue: 'ranked', maxMatchAgeDays: 365,
      riotIds: players.players.map(p => ({ riotId: p.riotId, puuid: p.puuid, puuids: p.puuidHistory || [p.puuid] })) },
    players: Object.fromEntries(players.players.map(p => [p.riotId, {
      mastery: p.mastery, ranks: p.ranks, profileIconId: p.profileIconId,
      champs: Object.fromEntries(p.champions.map(({ championId, ...rec }) => [championId, rec])),
      queues: p.queues, recent: p.recent,
    }])),
    processed: [match.metadata.matchId], playerPairs: {}, champPairs: {}, profileSums: {}, stacks: [],
    championNames: players.champions, ddragonVersion: players.ddragonVersion,
    lastRefresh: players.generatedAt,
  };
  if (!legacy) state.history = { version: 1, complete: true,
    matches: { [match.metadata.matchId]: compactMatch(match) }, excluded: {} };
  initializeHistory(state);
  if (!legacy) rebuildHistory(state);
  return state;
}
function harness(state) {
  const kv = new Map([['state', JSON.stringify(state)]]), stored = new Map();
  const storage = {
    async get(k) { return structuredClone(stored.get(k)); },
    async put(k,v) { if(typeof k === "object") { for(const [key,value] of Object.entries(k)) stored.set(key,structuredClone(value)); } else stored.set(k, structuredClone(v)); },
    async list({prefix,startAfter,limit=1000}) { return new Map([...stored].filter(([k])=>k.startsWith(prefix)&&(!startAfter||k>startAfter)).sort(([a],[b])=>a.localeCompare(b)).slice(0,limit).map(([k,v])=>[k,structuredClone(v)])); },
    async getAlarm() { return stored.get("alarm")||null; },
    async delete(k) { stored.delete(k); },
    async setAlarm(v) { stored.set('alarm',v); },
    async deleteAlarm() { stored.delete('alarm'); },
  };
  const env = { ADMIN_TOKEN: 'test-only-transport-token', KV: {
    async get(k,type) { const v = kv.get(k); return type === 'json' && v ? JSON.parse(v) : v ?? null; },
    async put(k,v) { kv.set(k,v); },
  } };
  const hub = new StateHub({storage},env);
  env.STATE = { idFromName: n=>n, get: ()=>hub };
  return { hub,env,kv,stored,storage };
}
const request = path => new Request('https://compy.example'+path, { method: path === '/refresh' ? 'POST' : 'GET' });

function completeDiscovery(state) {
  for (const d of Object.values(state.ingest.discovery)) {
    d.coveredThrough = Math.floor(Date.now()/1000); d.lastFullScan = Date.now(); d.scan = null;
  }
}

test('a fresh scheduled sweep queues all stale accounts and drains bounded batches', async t => {
  const state=seed();completeDiscovery(state);
  for(const d of Object.values(state.ingest.discovery)) d.coveredThrough-=86400;
  state.ingest.profilePending=[];
  const {hub,env,stored}=harness(state), calls=[];
  t.mock.method(globalThis,'fetch',async input=>{calls.push(String(input));return response([]);});
  const tasks=[];
  await worker.scheduled({cron:'*/15 * * * *'},env,{waitUntil(p){tasks.push(p);}});
  await Promise.all(tasks);
  let saved=await hub.readSnapshot();
  assert.equal(calls.length,4);
  assert.equal(Object.values(saved.ingest.discovery).filter(d=>d.scan).length,state.config.riotIds.length-4);
  assert(stored.has('alarm'));
  for(let n=0;n<4&&Object.values(saved.ingest.discovery).some(d=>d.scan);n++) {
    await hub.alarm();saved=await hub.readSnapshot();
  }
  assert.equal(Object.values(saved.ingest.discovery).filter(d=>d.scan).length,0);
  assert.equal(calls.length,state.config.riotIds.length);
  assert(historyStatus(saved).complete);
});

test('profile refresh uses the configured platform and completes the mastery queue', async t => {
  const state=seed();completeDiscovery(state);
  const player=players.players[0];state.ingest.profilePending=[player.riotId];
  const {hub}=harness(state), hosts=[];
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input);hosts.push(url.hostname);
    if(url.pathname.includes('champion-masteries'))return response(player.mastery.map(m=>({championId:m.championId,championLevel:m.level,championPoints:m.points})));
    return response([]);
  });
  const result=await (await hub.fetch(request('/refresh'))).json();
  const saved=await hub.readSnapshot();
  assert.deepEqual(hosts,[state.config.platform+'.api.riotgames.com',state.config.platform+'.api.riotgames.com']);
  assert.equal(result.history.error,null);assert.equal(saved.ingest.profilePending.length,0);
  assert.deepEqual(saved.players[player.riotId].mastery,player.mastery);
});

test('season migration rebuilds once and excludes solo, old flex and remakes', () => {
  const state = seed();
  for (const [id, patch] of Object.entries({solo:{queueId:420}, old:{gameStartTimestamp:1}, remake:{gameDuration:299}})) {
    state.history.matches[id] = {...match, metadata:{matchId:id}, info:{...match.info,...patch}};
  }
  state.history.policy = 'old-policy';
  assert(initializeHistory(state));
  assert.deepEqual(state.processed,[match.metadata.matchId]);
  assert.deepEqual(state.history.excluded,{solo:'queue',old:'expired',remake:'remake'});
  assert.equal(initializeHistory(state),false);
  delete state.history.matches[match.metadata.matchId];
  rebuildHistory(state);
  assert(Object.values(state.players).every(p=>Object.keys(p.champs).length===0));
});

test('legacy import preserves counters, stores private backup, and exposes incomplete coverage', async () => {
  const original = seed(true), {hub,env,stored} = harness(original);
  const result = await (await worker.fetch(request('/data'),env)).json();
  assert.equal(result.history.complete,false);
  assert.equal(result.history.status,'rehydrating');
  assert.deepEqual((await hub.readSnapshot('backup:import')).players,original.players);
  assert.equal(result.players.players[0].champions.length,Object.keys(original.players[players.players[0].riotId].champs).length);
  assert(stored.has('active:manifest'));
  assert(!('matches' in result.history));
});

test('paginated discovery is durable past 100 IDs and failed match fetch retains pending work', async t => {
  const state = seed();
  state.config.riotIds = state.config.riotIds.slice(0,1);
  state.ingest.discovery = {[state.config.riotIds[0].riotId]: {coveredThrough:null,lastFullScan:null,scan:null}};
  const {hub,env} = harness(state), pages=[];
  t.mock.method(globalThis,'fetch',async input => {
    const u = new URL(input);
    if (u.pathname.endsWith('/ids')) {
      const start=Number(u.searchParams.get('start'));pages.push({start,end:u.searchParams.get('endTime')});
      return response(ids.slice(start,start+100));
    }
    return new Response(null,{status:429});
  });
  const first = await (await worker.fetch(request('/refresh'),env)).json();
  assert(first.remaining >= 100);
  assert(first.retryAfter > 0);
  let persisted = await hub.readSnapshot();
  assert.equal(Object.values(persisted.ingest.discovery)[0].scan.start,100);
  const pending = [...persisted.ingest.pending];
  persisted.ingest.retryAt=0;
  await hub.writeSnapshot(persisted);
  await worker.fetch(request('/refresh'),env);
  persisted = await hub.readSnapshot();
  assert.deepEqual(pages.map(p=>p.start),[0,100]);
  assert.equal(pages[0].end,pages[1].end,'endTime freezes pages against new arrivals');
  for (const id of pending) assert(persisted.ingest.pending.includes(id));
  assert(persisted.ingest.pending.length >= 100);
});

test('404 evidence remains explicit and automatically retryable instead of completing migration', async t => {
  const state = seed(true);completeDiscovery(state);
  const {hub,env,stored} = harness(state);
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:404}));
  const result = await (await worker.fetch(request('/refresh'),env)).json();
  const saved = await hub.readSnapshot();
  assert.equal(result.history.status,'unavailable');
  assert.equal(result.history.complete,false);
  assert(saved.history.legacyRemaining.includes(match.metadata.matchId));
  assert(saved.history.unavailable[match.metadata.matchId].retryAt > Date.now());
  assert(stored.get('alarm') > Date.now());
  assert.deepEqual(saved.players,state.players,'Unknown legacy evidence must not erase old stats');
});

test('a broken player discovery does not prevent another account or queued match from progressing', async t => {
  const state = seed(true);
  state.config.riotIds=state.config.riotIds.slice(0,2);
  state.ingest.discovery = Object.fromEntries(state.config.riotIds.map(a=>[a.riotId,{coveredThrough:null,lastFullScan:null,scan:null}]));
  const {hub,env} = harness(state), visited=[];
  t.mock.method(globalThis,'fetch',async input => {
    const u = new URL(input);visited.push(u.pathname);
    if(u.pathname.includes(state.config.riotIds[0].puuid)&&u.pathname.endsWith('/ids')) return new Response(null,{status:404});
    if(u.pathname.endsWith('/ids')) return response([]);
    if(u.pathname.endsWith('/'+match.metadata.matchId)) return response(match);
    return response([]);
  });
  await worker.fetch(request('/refresh'),env);
  const saved=await hub.readSnapshot();
  assert(visited.some(p=>p.includes(state.config.riotIds[1].puuid)));
  assert(saved.history.matches[match.metadata.matchId]);
  assert(!saved.ingest.pending.includes(match.metadata.matchId));
  assert(saved.ingest.discovery[state.config.riotIds[0].riotId].error);
  assert(saved.ingest.discovery[state.config.riotIds[1].riotId].coveredThrough);
});

test('queued work bypasses idle debounce and missing STATE never falls back to uncoordinated writes', async t => {
  const state=seed(true);completeDiscovery(state);state.ingest.lastAttempt=new Date().toISOString();
  const {hub,env}=harness(state);
  t.mock.method(globalThis,'fetch',async input=>new URL(input).pathname.endsWith('/'+match.metadata.matchId)?response(match):response([]));
  const result=await (await worker.fetch(request('/refresh'),env)).json();
  assert.equal(result.fetched,1);
  assert(!(await hub.readSnapshot()).ingest.pending.length);
  delete env.STATE;
  const error=await worker.fetch(request('/refresh'),env);
  assert.equal(error.status,500);
  assert.match((await error.json()).error,/binding is required/);
});

test('durable writer queue includes network waits and failed chunk write preserves previous pointer', async () => {
  const {hub,storage,stored}=harness(seed());
  await hub.load();
  const before=await hub.readSnapshot(), order=[];
  let release;
  const barrier=new Promise(r=>{release=r;});
  const first=hub.serial(async()=>{order.push('first-start');await barrier;order.push('first-end');});
  const second=hub.serial(async()=>{order.push('second');});
  await Promise.resolve();assert.deepEqual(order,['first-start']);release();await Promise.all([first,second]);
  assert.deepEqual(order,['first-start','first-end','second']);
  const originalPut=storage.put;
  storage.put=async(k,v)=>{if(k.startsWith('chunk:'))throw new Error('storage unavailable');return originalPut(k,v);};
  const changed=structuredClone(before);changed.lastRefresh=new Date().toISOString();
  await assert.rejects(hub.writeSnapshot(changed),/storage unavailable/);
  storage.put=originalPut;
  assert.deepEqual(await hub.readSnapshot(),before);
  assert(stored.has('backup:import:manifest'));
});

test('a failing queued match cannot block another match and successful retries never double-count', async t => {
  const state=seed(true);completeDiscovery(state);
  const other=ids.find(id=>id!==match.metadata.matchId);
  state.ingest.pending=[other,match.metadata.matchId];
  const {hub,env}=harness(state);
  t.mock.method(globalThis,'fetch',async input=>{
    const u=new URL(input);
    if(u.pathname.endsWith('/'+other))return new Response(null,{status:500});
    if(u.pathname.endsWith('/'+match.metadata.matchId))return response(match);
    return response([]);
  });
  const result=await (await worker.fetch(request('/refresh'),env)).json();
  let saved=await hub.readSnapshot();
  assert.equal(result.fetched,1);
  assert(saved.history.matches[match.metadata.matchId]);
  assert(saved.ingest.pending.includes(other));
  assert(saved.ingest.matchRetries[other].retryAt>Date.now());
  const total=Object.values(saved.players).reduce((sum,p)=>sum+Object.values(p.queues).reduce((n,q)=>n+q.games,0),0);
  await worker.fetch(request('/refresh'),env);
  saved=await hub.readSnapshot();
  assert.equal(Object.values(saved.players).reduce((sum,p)=>sum+Object.values(p.queues).reduce((n,q)=>n+q.games,0),0),total);
});

// Protocol tests use the checked-in real match, a neutral numeric baseline,
// and a clock before that match. They do not claim historical model accuracy.
function evaluationFixture(t) {
  const state=seed(), h=harness(state), captured=match.info.gameStartTimestamp-60000;
  t.mock.method(Date,'now',()=>captured);
  const comp=match.info.participants.filter(p=>p.teamId===100).map(p=>({
    riotId:state.config.riotIds.find(a=>(a.puuids||[a.puuid]).includes(p.puuid))?.riotId,
    championId:p.championId,role:p.teamPosition,puuid:p.puuid,
  }));
  assert(comp.every(p=>p.riotId));
  const draft={active:true,sessionId:match.metadata.matchId,ts:captured,
    ours:comp.map(p=>({riotId:p.riotId,position:p.role,championId:p.championId})),
    enemy:match.info.participants.filter(p=>p.teamId===200).map(p=>p.championId)};
  h.env.DRAFT={idFromName:n=>n,get:()=>({fetch:async()=>response(draft)})};
  const record={schemaVersion:1,id:'transport-check',modelVersion:'constant-baseline',
    captureStage:'pregame',capturedAt:new Date(captured).toISOString(),side:null,
    queue:440,comp,scores:{current:.5},automatic:{sessionId:draft.sessionId,source:'live-draft-worker',computedAt:new Date(captured).toISOString()}};
  const post=value=>h.hub.fetch(new Request('https://state.internal/__evaluation',{
    method:'POST',body:JSON.stringify({record:value,draft})}));
  const get=token=>worker.fetch(new Request('https://compy.example/evaluation',{
    headers:token?{'x-admin-token':token}:{}}),h.env);
  return {...h,state,draft,record,post,get,captured};
}
test('automatic collection verifies live identities, deduplicates tabs, and protects export',async t=>{
  const h=evaluationFixture(t);
  assert.equal((await h.get()).status,403);
  const result=await h.post(h.record);assert.equal(result.status,200,await result.text());
  assert.equal((await (await h.post(h.record)).json()).duplicate,true);
  const exported=await (await h.get(h.env.ADMIN_TOKEN)).json();
  assert.equal(exported.records.length,1);assert.equal(exported.matches.length,0);
  assert.equal(exported.records[0].capturedAt,new Date(h.captured).toISOString());
  assert(h.stored.get('alarm')>h.captured);
  const wrong=structuredClone(h.record);[wrong.comp[0].championId,wrong.comp[1].championId]=[wrong.comp[1].championId,wrong.comp[0].championId];
  assert.equal((await h.post(wrong)).status,400);
  assert.equal((await h.post({...h.record,outcome:1})).status,400);
  assert.equal((await h.post({...h.record,capturedAt:new Date(h.captured-60000).toISOString()})).status,400);
  h.draft.active=false;
  assert.equal((await h.post(h.record)).status,409);
});
test('automatic outcomes retain real match evidence and reject post-start and wrong-side records',async t=>{
  const h=evaluationFixture(t);
  assert.equal((await h.post(h.record)).status,200);
  await h.hub.reconcileEvaluation(h.state);
  const exported=await (await h.get(h.env.ADMIN_TOKEN)).json();
  assert.equal(exported.matches.length,1);
  assert.equal(exported.matches[0].metadata.matchId,match.metadata.matchId);
  assert.deepEqual(exported.matches[0],compactMatch(match));
  assert(!('outcome' in exported.records[0]));
  assert.equal(exported.collection[0].matchedIds[0],match.metadata.matchId);
  // Export stays available even if the rolling history window expires later.
  h.state.history.matches={};await h.hub.reconcileEvaluation(h.state);
  assert.equal((await (await h.get(h.env.ADMIN_TOKEN)).json()).matches.length,1);
});
test('evaluation matching refuses late captures, wrong roles, queues and sides',async()=>{
  const {evaluationMatch}=await import('data:text/javascript;base64,'+
    Buffer.from(source+'\nexport {evaluationMatch};').toString('base64'));
  const team=match.info.participants.filter(p=>p.teamId===100);
  const record={capturedAt:new Date(match.info.gameStartTimestamp-60000).toISOString(),queue:440,side:100,
    comp:team.map(p=>({riotId:p.riotIdGameName+'#'+p.riotIdTagline,puuid:p.puuid,championId:p.championId,role:p.teamPosition}))};
  assert(evaluationMatch(record,match));
  assert(!evaluationMatch({...record,capturedAt:new Date(match.info.gameStartTimestamp).toISOString()},match));
  assert(!evaluationMatch({...record,queue:420},match));
  assert(!evaluationMatch({...record,side:200},match));
  const wrong=structuredClone(record);[wrong.comp[0].role,wrong.comp[1].role]=[wrong.comp[1].role,wrong.comp[0].role];
  assert(!evaluationMatch(wrong,match));
});

test('draft session identity survives heartbeats and rotates after a closed lobby',async t=>{
 const h=evaluationFixture(t);
 const draftHub=new DraftHub({storage:h.storage,getWebSockets:()=>[]});
 const post=payload=>draftHub.fetch(new Request('https://compy.example/draft',{method:'POST',body:JSON.stringify(payload)}));
 const payload={...h.draft,owner:'test-transport-owner'};
 await post(payload);
 const first=JSON.parse(h.stored.get('draft')).sessionId;
 assert(first);assert.notEqual(first,payload.sessionId,'Client cannot choose the server session ID');
 await post(payload);assert.equal(JSON.parse(h.stored.get('draft')).sessionId,first);
 assert.equal((await post({...payload,owner:'another-transport-owner'})).status,409);
 await post({active:false,owner:payload.owner});
 await post(payload);assert.notEqual(JSON.parse(h.stored.get('draft')).sessionId,first);
});

function backgroundFixture(t) {
 const h=evaluationFixture(t), isolated=harness(h.state);
 const data={players:structuredClone(players),meta:JSON.parse(fs.readFileSync(new URL('data/meta.json',root)))};
 data.players.history.policy='2026-ranked-flex-v1';
 const now=Math.max(Date.parse(data.meta.fetchedAt),Date.parse(data.players.generatedAt),Date.now())+60000;
 t.mock.method(Date,'now',()=>now);
 h.kv.set('data',JSON.stringify(data));
 const hub=new DraftHub({storage:isolated.storage,getWebSockets:()=>[]},h.env);
 const payload={...h.draft,owner:'recorded-transport-owner'};
 const post=value=>hub.fetch(new Request('https://compy.example/draft',{method:'POST',body:JSON.stringify(value)}));
 t.mock.method(globalThis,'fetch',async()=>new Response('',{status:503}));
 return {...h,hub,post,payload,draftStored:isolated.stored,now};
}
test('complete bridge drafts collect server-computed predictions with zero website listeners',async t=>{
 const h=backgroundFixture(t);
 const posted=await h.post(h.payload);assert.equal(posted.status,200);
 assert(h.draftStored.has('alarm'));
 await h.hub.alarm();
 const page=await (await h.get(h.env.ADMIN_TOKEN)).json();
 assert.equal(page.records.length,1);
 const record=page.records[0];
 assert.equal(record.automatic.source,'live-draft-worker');
 assert.equal(record.automatic.computedAt,record.capturedAt);
 assert.match(record.automatic.scoringSourceSha,/^[0-9a-f]{64}$/);
 assert.equal(record.settings.capturePolicy,'server-standard-v1');
 assert.equal(record.settings.strictRole,false);assert.equal(record.settings.flexOnly,true);
 assert(record.settings.matchupTablesMissing.length>0);
 assert.equal(JSON.parse(h.draftStored.get('draft')).evaluation.status,'saved');
 const validation=spawnSync('python3',['-c','import json,sys; from scripts.evaluate_predictions import validate_record; validate_record(json.load(sys.stdin))'],{cwd:root,input:JSON.stringify(record),encoding:'utf8'});
 assert.equal(validation.status,0,validation.stderr);
 await h.post(h.payload);await h.hub.alarm();
 assert.equal((await (await h.get(h.env.ADMIN_TOKEN)).json()).records.length,1);
 assert.equal((await worker.fetch(new Request('https://compy.example/evaluation',{method:'POST',body:JSON.stringify(record)}),h.env)).status,405);
 assert.equal((await worker.fetch(new Request('https://compy.example/__evaluation',{method:'POST',body:'{}'}),h.env)).status,404);
});
test('a draft closed during matchup I/O is never scored afterward',async t=>{
 const h=backgroundFixture(t);await h.post(h.payload);
 let closed=false;
 t.mock.method(globalThis,'fetch',async()=>{
  if(!closed){closed=true;await h.post({active:false,owner:h.payload.owner});}
  return new Response('',{status:503});
 });
 await h.hub.alarm();
 assert.equal((await (await h.get(h.env.ADMIN_TOKEN)).json()).records.length,0);
 assert(!h.draftStored.has('evaluationPending'));
});
test('delivery retries preserve the original server score after the website and draft close',async t=>{
 const h=backgroundFixture(t);await h.post(h.payload);
 const original=h.env.STATE.get;
 h.env.STATE.get=()=>({fetch:async()=>new Response(JSON.stringify({error:'temporarily unavailable'}),{status:503})});
 await h.hub.alarm();
 const frozen=structuredClone(h.draftStored.get('evaluationPending'));
 assert(frozen?.record);
 await h.post({active:false,owner:h.payload.owner});
 t.mock.method(Date,'now',()=>h.now+120000);
 h.kv.set('data',JSON.stringify({players:{players:[]}})); // A later snapshot cannot affect retry.
 h.env.STATE.get=original;
 await h.hub.alarm();
 const record=(await (await h.get(h.env.ADMIN_TOKEN)).json()).records[0];
 assert(record);assert.equal(record.capturedAt,frozen.record.capturedAt);
 assert.deepEqual(record.scores,frozen.record.scores);
 assert(record.automatic.receivedAt>record.automatic.computedAt);
 assert(!h.draftStored.has('evaluationPending'));
});

test('idle scheduled scans, continuation batches, and restarts make no KV writes',async t=>{
  const state=seed();completeDiscovery(state);
  for(const d of Object.values(state.ingest.discovery))d.coveredThrough-=3600;
  const h=harness(state);await h.hub.load();const writes=[];
  t.mock.method(h.env.KV,'put',async(k,v)=>{writes.push(k);h.kv.set(k,v);});
  t.mock.method(globalThis,'fetch',async()=>response([]));
  const tasks=[];await worker.scheduled({cron:'*/15 * * * *'},h.env,{waitUntil(p){tasks.push(p);}});await Promise.all(tasks);
  let saved=await h.hub.readSnapshot();
  for(let n=0;n<5&&Object.values(saved.ingest.discovery).some(d=>d.scan);n++){
    await h.hub.alarm();saved=await h.hub.readSnapshot();
  }
  assert.equal(historyStatus(saved).complete,true);
  assert.notEqual(saved.lastRefresh,state.lastRefresh);
  assert.deepEqual(writes,[]);
  const fresh=new StateHub({storage:h.storage},h.env);
  await fresh.fetch(request('/refresh'));
  assert.deepEqual(writes,[]);
  const live=await (await fresh.fetch(request('/data'))).json();
  assert.equal(live.players.generatedAt,saved.lastRefresh);
});

test('publication tracking bootstraps from existing KV without rewriting snapshots',async t=>{
  const h=harness(seed());await h.hub.load();
  h.stored.delete('kv-publication-v1:state');h.stored.delete('kv-publication-v1:data');
  const writes=[];t.mock.method(h.env.KV,'put',async k=>writes.push(k));
  await new StateHub({storage:h.storage},h.env).commit(await h.hub.readSnapshot());
  assert.deepEqual(writes,[]);
  assert(h.stored.has('kv-publication-v1:data'));
});

test('an ingested recorded match publishes changed stats, and the next unchanged refresh does not',async t=>{
  const state=seed();state.history.matches={};rebuildHistory(state);completeDiscovery(state);
  const h=harness(state);await h.hub.load();const writes=[];
  t.mock.method(h.env.KV,'put',async(k,v)=>{writes.push(k);h.kv.set(k,v);});
  const pending=await h.hub.readSnapshot();pending.ingest.pending=[match.metadata.matchId];await h.hub.writeSnapshot(pending);
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input);
    if(url.pathname.endsWith('/'+match.metadata.matchId))return response(match);
    if(url.pathname.includes('champion-masteries')){
      const player=players.players.find(p=>url.pathname.endsWith('/'+p.puuid));
      return response((player?.mastery||[]).map(m=>({championId:m.championId,championLevel:m.level,championPoints:m.points})));
    }
    return response([]);
  });
  const result=await (await h.hub.fetch(request('/refresh'))).json();assert.equal(result.added,1);
  assert(writes.includes('state'));assert(writes.includes('data'));
  assert.equal(JSON.parse(h.kv.get('data')).profiles.matchCount,1);
  let saved=await h.hub.readSnapshot();
  for(let n=0;n<8&&saved.ingest.profilePending.length;n++){await h.hub.alarm();saved=await h.hub.readSnapshot();}
  writes.length=0;await h.hub.fetch(request('/refresh'));assert.deepEqual(writes,[]);
});

test('timestamp and progress changes are skipped while meta and roster changes publish',async t=>{
  const h=harness(seed());await h.hub.load();const writes=[];
  t.mock.method(h.env.KV,'put',async(k,v)=>{writes.push(k);h.kv.set(k,v);});
  let state=await h.hub.readSnapshot();state.meta=JSON.parse(fs.readFileSync(new URL('data/meta.json',root)));
  await h.hub.commit(state);assert.deepEqual(writes,['state','data']);writes.length=0;
  state.lastRefresh=new Date().toISOString();state.lastMetaRefresh=state.lastRefresh;
  state.meta.fetchedAt=state.lastRefresh;state.meta.analyzedAt=state.lastRefresh;
  state.ingest.lastAttempt=state.lastRefresh;state.ingest.error='transport retry';
  await h.hub.commit(state);assert.deepEqual(writes,[]);
  state.config.riotIds=state.config.riotIds.slice(1);
  await h.hub.commit(state);assert.deepEqual(writes,['state','data']);
});

test('failed publication retries only the failed snapshot after object recreation',async t=>{
  const h=harness(seed());await h.hub.load();const writes=[];
  let fail=true;t.mock.method(h.env.KV,'put',async(k,v)=>{writes.push(k);if(k==='data'&&fail)throw new Error('test storage failure');h.kv.set(k,v);});
  const changed=await h.hub.readSnapshot();changed.config.riotIds=changed.config.riotIds.slice(1);
  await h.hub.commit(changed);assert.deepEqual(writes,['state','data']);
  assert.deepEqual((await h.hub.readSnapshot()).config.riotIds,changed.config.riotIds);
  writes.length=0;fail=false;
  const fresh=new StateHub({storage:h.storage},h.env);await fresh.commit(await fresh.readSnapshot());
  assert.deepEqual(writes,['data']);writes.length=0;
  await fresh.commit(await fresh.readSnapshot());assert.deepEqual(writes,[]);
});

test('timeline cron summarizes the tracked team only, reuses the result and exposes no participant IDs', async t => {
  const state=seed(), h=harness(state);
  const participants=match.info.participants.map((p,i)=>({puuid:p.puuid,participantId:i+1}));
  const team=match.info.participants.find(p=>state.config.riotIds.some(r=>r.puuids.includes(p.puuid))).teamId;
  const id=role=>match.info.participants.findIndex(p=>p.teamId===team && p.teamPosition===role)+1;
  const frames=Object.fromEntries(participants.map(({participantId:i})=>[i,{
    totalGold:i===id('BOTTOM')?6500:5000,xp:i===id('UTILITY')?3700:4000
  }]));
  let calls=0;
  t.mock.method(globalThis,'fetch',async url=>{
    calls++;
    assert.ok(url.endsWith('/'+match.metadata.matchId+'/timeline'));
    return response({metadata:match.metadata,info:{participants:participants.reverse(),frames:[
      {timestamp:60000,events:[{type:'CHAMPION_KILL',killerId:id('BOTTOM'),assistingParticipantIds:[id('UTILITY')]},
        {type:'CHAMPION_KILL',killerId:id('TOP')}]},
      {timestamp:900080,participantFrames:frames,events:[
        {type:'ELITE_MONSTER_KILL',monsterType:'DRAGON',killerId:id('JUNGLE'),assistingParticipantIds:[id('MIDDLE')]}]}
    ]}});
  });
  for (let i=0;i<2;i++) {
    const tasks=[];
    await worker.scheduled({cron:'7,22,37,52 * * * *'},h.env,{waitUntil(p){tasks.push(p);}});
    await Promise.all(tasks);
  }
  const data=await (await h.hub.fetch(request('/data'))).json();
  assert.equal(calls,1);
  assert.deepEqual(data.players.stacks[0].timeline,{
    BOTTOM:{gold:1500,xp:-300,joint:0.5,objectives:0},
    MIDDLE:{gold:0,xp:0,joint:0,objectives:1}
  });
  assert.equal((await worker.fetch(request('/__timelines'),h.env)).status,404);
});

test('timeline rate limiting leaves the scoreboard usable and defers more requests', async t=>{
  const h=harness(seed());
  let calls=0;
  t.mock.method(globalThis,'fetch',async ()=>{calls++;return new Response('',{status:429,headers:{'Retry-After':'120'}});});
  for (let i=0;i<2;i++) await h.hub.fetch(new Request('https://state.internal/__timelines',{method:'POST'}));
  assert.equal(calls,1);
  assert.ok((await h.hub.readSnapshot()).ingest.retryAt>Date.now());
  assert.equal((await (await h.hub.fetch(request('/data'))).json()).players.stacks.length,1);
});
