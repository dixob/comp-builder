import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { buildLeaderboard } from '../worker/src/leaderboard.mjs';

const read = path => JSON.parse(fs.readFileSync(new URL(path, import.meta.url)));
const match = read('./fixtures/recorded-flex-match.json');
const roster = read('../data/players.json').players;

test('recorded Flex scoreboard uses both teams for benchmarks and all teammates for KP', () => {
  const players = match.info.participants;
  const rows = buildLeaderboard([match], roster);
  assert.ok(rows.length);
  for (const row of rows) {
    const owner = roster.find(p => p.riotId === row.rid);
    const p = players.find(p => owner.puuidHistory.includes(p.puuid));
    const other = players.find(q => q.teamPosition === p.teamPosition && q.teamId !== p.teamId);
    const kills = q => players.filter(teammate => teammate.teamId === q.teamId).reduce((n,x) => n+x.kills,0);
    const values = q => [(q.kills+q.assists)/Math.max(1,q.deaths), q.totalMinionsKilled+q.neutralMinionsKilled,
      q.totalDamageDealtToChampions, (q.kills+q.assists)/kills(q)];
    const theirs = values(other);
    const weights = {UTILITY:[35,0,15,50],JUNGLE:[25,20,20,35]}[row.role] || [30,30,40,0];
    const expected = values(p).reduce((sum,v,i) => {
      const rolePct = 50 + 25*Math.sign(v-theirs[i]);
      // One observation on this role/champion gives it a midrank of 50.
      return sum + weights[i]*(50+30*rolePct)/31/100;
    },0);
    assert.ok(Math.abs(row.scoreSum-expected)<1e-9);
    assert.equal(row.kpSum, values(p)[3]);
    assert.equal(row.games, 1);
  }
});

test('ineligible queues, remakes and incomplete games contribute no ratings', () => {
  for (const patch of [{queueId:420},{gameDuration:299},{participants:match.info.participants.slice(1)}]) {
    assert.deepEqual(buildLeaderboard([{...match,info:{...match.info,...patch}}],roster),[]);
  }
});

test('three distinct roster members on one side qualify that side’s tracked players', () => {
  const full = buildLeaderboard([match], roster);
  assert.equal(full.length, 5);
  const team = full.map(row => roster.find(p => p.riotId === row.rid));
  const opponents = match.info.participants.filter(p => !team.some(r => r.puuidHistory.includes(p.puuid)))
    .map(p => ({riotId: p.riotIdGameName, puuid: p.puuid}));
  for (const n of [2,3,4,5]) {
    const side = team.slice(0,n);
    const selected = [...side,...opponents.slice(0,2)];
    const expected = n < 3 ? [] : full.filter(row => side.some(p => p.riotId === row.rid));
    assert.deepEqual(buildLeaderboard([match], selected), expected);
  }
  const both = [...team.slice(0,3),...opponents.slice(0,3)];
  assert.deepEqual(buildLeaderboard([match],both).map(r => r.rid).sort(), both.map(p => p.riotId).sort());
});

test('both CS counts must be present to grade a participant or use them in the benchmark', () => {
  const full = buildLeaderboard([match], roster);
  const owner = roster.find(p => p.riotId === full[0].rid);
  const participant = match.info.participants.findIndex(p => owner.puuidHistory.includes(p.puuid));
  const reference = structuredClone(match);
  reference.info.participants[participant].teamPosition = '';
  const withoutParticipant = buildLeaderboard([reference], roster);
  assert.equal(withoutParticipant.length, full.length - 1);
  for (const field of ['totalMinionsKilled','neutralMinionsKilled']) {
    for (const value of [null,undefined]) {
      const replay = structuredClone(match);
      replay.info.participants[participant][field] = value;
      assert.deepEqual(buildLeaderboard([replay],roster), withoutParticipant);
    }
  }
  const zero = structuredClone(match);
  zero.info.participants[participant].totalMinionsKilled = 0;
  zero.info.participants[participant].neutralMinionsKilled = 0;
  assert.equal(buildLeaderboard([zero],roster).find(r => r.rid === owner.riotId).cs,0);
});

test('duo scores use swapped KDA and damage weights for teammates on the same scoreboard', async () => {
  const {duoPerformance} = await import('../static/duo-performance.mjs');
  const grades = buildLeaderboard([match], roster);
  const game = {q:440, secs:match.info.gameDuration, us:[], them:[]};
  for (const p of match.info.participants) {
    const rid = roster.find(r => r.puuidHistory.includes(p.puuid))?.riotId;
    (rid ? game.us : game.them).push({rid, role:p.teamPosition, champ:p.championId,
      k:p.kills, d:p.deaths, a:p.assists, cs:p.totalMinionsKilled+p.neutralMinionsKilled,
      dmg:p.totalDamageDealtToChampions});
  }
  const pairs = duoPerformance([game,{...game,q:420},{...game,secs:299}]);
  assert.equal(pairs.size,2);
  for (const [first,second] of [['BOTTOM','UTILITY'],['MIDDLE','JUNGLE']]) {
    const a=grades.find(g=>g.role===first), b=grades.find(g=>g.role===second);
    const pair=pairs.get(JSON.stringify([first,a.rid,b.rid]));
    assert.equal(pair.games,1);
    const expected = [a,b].map(grade => {
      const us = game.us.find(p => p.role===grade.role);
      const them = game.them.find(p => p.role===grade.role);
      const kda = p => (p.k+p.a)/Math.max(1,p.d);
      const kdaChange = {BOTTOM:10,MIDDLE:10,UTILITY:-20,JUNGLE:-5}[grade.role];
      const scale = us.champ===them.champ ? 25 : 25*30/31;
      return grade.scoreSum + kdaChange/100*scale*(Math.sign(kda(us)-kda(them))-Math.sign(us.dmg-them.dmg));
    });
    pair.players.forEach((p,i)=>assert.ok(Math.abs(p.score-expected[i])<1e-9));
    assert.ok(Math.abs(pair.scoreSum-(expected[0]+expected[1])/2)<1e-9);
    assert.deepEqual(pair.players.map(p=>p.kpSum),[a.kpSum,b.kpSum]);
    assert.equal(pairs.has(JSON.stringify([first,b.rid,a.rid])),false);
  }
  for (const p of game.us) p.k = 0;
  for (const pair of duoPerformance([game]).values()) {
    assert.ok(Number.isFinite(pair.scoreSum));
    assert.deepEqual(pair.players.map(p=>p.kpGames),[0,0]);
  }
  game.us.find(p=>p.role==='JUNGLE').cs=null;
  assert.equal(duoPerformance([game]).size,1);
});

test('a short timeline cannot fabricate 15-minute leads or participation without events',async ()=>{
  const {summarizeTimeline}=await import('../worker/src/duo-timeline.mjs');
  const participants=match.info.participants.map((p,i)=>({puuid:p.puuid,participantId:i+1}));
  const data={metadata:match.metadata,info:{participants,frames:[{timestamp:890000,events:[],
    participantFrames:Object.fromEntries(participants.map(p=>[p.participantId,{totalGold:5000,xp:4000}]))}]}};
  const owners=roster.map(p=>({puuids:p.puuidHistory}));
  const summary=summarizeTimeline(match,data,owners);
  assert.deepEqual(summary.BOTTOM,{gold:null,xp:null,joint:null,objectives:null});
  assert.equal(summarizeTimeline(match,{...data,metadata:{matchId:'wrong'}},owners),null);
});

test('stronger KDA and lower damage isolate the weight swap in each duo role',async ()=>{
  const {duoPerformance}=await import('../static/duo-performance.mjs');
  const side = us => ['TOP','BOTTOM','UTILITY','MIDDLE','JUNGLE'].map((role,i)=>({
    role, rid:us?role:undefined, champ:i+1, k:1, a:1, d:us?1:2, cs:100, dmg:us?1000:2000
  }));
  const pairs=duoPerformance([{q:440,secs:1200,us:side(true),them:side(false)}]);
  // KDA is at the 75th percentile, damage at the 25th, CS and KP tied at 50.
  assert.deepEqual(pairs.get('["BOTTOM","BOTTOM","UTILITY"]').players.map(p=>p.score),[52.5,45]);
  assert.deepEqual(pairs.get('["MIDDLE","MIDDLE","JUNGLE"]').players.map(p=>p.score),[52.5,48.75]);
});
