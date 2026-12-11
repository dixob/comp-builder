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

test('a partial roster cannot qualify, and only full teams earn standings', () => {
  const rows = buildLeaderboard([match], roster);
  assert.equal(rows.length, 5);
  const four = roster.filter(p => p.riotId !== rows[0].rid);
  assert.deepEqual(buildLeaderboard([match], four), []);
  const outsider = match.info.participants.find(p => !roster.some(r => r.puuidHistory.includes(p.puuid)));
  const opposingRoster = [...roster, {riotId: outsider.riotIdGameName, puuid: outsider.puuid}];
  assert.deepEqual(buildLeaderboard([match], opposingRoster), rows);
});
