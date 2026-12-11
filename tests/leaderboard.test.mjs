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
