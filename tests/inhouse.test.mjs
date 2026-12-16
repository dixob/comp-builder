import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {prepareGame, sorted, summarize} from "../static/inhouse.mjs";

const data = JSON.parse(readFileSync(new URL("../data/inhouse.json", import.meta.url)));
const games = data.map(prepareGame);
const set = games.filter(g => g.ts >= Date.parse("2026-12-16") && g.ts < Date.parse("2026-12-16T05:00Z"));
const rows = set.flatMap(g => [...g.blue.rows, ...g.red.rows]);

test("in-house data has unique IDs, complete teams and numeric stats", () => {
  assert.equal(new Set(games.map(g => g.id)).size, games.length);
  for (const g of games) {
    assert.match(g.id, /^[A-Z0-9]+_\d+$/);
    assert.ok(g.secs > 0 && g.ts > 0);
    assert.equal(typeof g.blueWin, "boolean");
    assert.equal(new Set([...g.blue.rows,...g.red.rows].map(r => r.rid)).size, 10);
    for (const team of [g.blue, g.red]) {
      assert.equal(team.rows.length, 5);
      for (const p of team.rows) {
        assert.ok(p.rid && p.champ);
        for (const key of ["k","d","a","minions","neutral","dmg","gold"])
          assert.ok(Number.isInteger(p[key]) && p[key] >= 0);
      }
    }
  }
});

test("Dec 15 Eastern results follow side swaps and preserve all ten players", () => {
  assert.deepEqual(sorted(set,{key:"ts",dir:1}).map(g => [g.blueWin,g.blue.k,g.red.k]),
    [[false,12,28],[true,28,11],[true,26,4],[true,29,13]]);
  const stats = summarize(rows);
  assert.equal(stats.length, 10);
  const lego = stats.find(r => r.rid === "Lego1900#NA1");
  assert.deepEqual([lego.games,lego.wins,lego.losses,lego.k,lego.d,lego.a], [4,3,1,35,13,22]);
  assert.equal(lego.kda, 57/13);
  assert.equal(lego.kp, 57/(28+11+26+29));
  assert.equal(lego.wr, .75);
  const ornn = summarize(rows,"champ").find(p => p.champ===516);
  assert.deepEqual([ornn.games,ornn.wins,ornn.k,ornn.d,ornn.a], [3,1,4,10,14]);
});

test("scoreboard uses team denominators, elapsed minutes and both CS sources", () => {
  const g = games.find(g => g.id === "NA1_5699600108");
  const ekko = summarize(g.blue.rows).find(p => p.champ===245);
  assert.deepEqual([g.blue.dmg,g.blue.gold,g.blue.cs],[125300,62757,892]);
  assert.equal(ekko.cs,250);
  assert.equal(ekko.kda, Infinity);
  assert.equal(ekko.damageShare,27679/125300);
  assert.equal(ekko.dpm,27679/(1755/60));
  assert.equal(ekko.goldShare,17956/62757);
  assert.equal(ekko.gpm,17956/(1755/60));
  assert.equal(ekko.cspm,250/(1755/60));
});

test("sorting is stable and reversible without mutating scoreboards", () => {
  const players = summarize(rows);
  const original = structuredClone(players);
  for (const key of ["wr","k","d","kda","kp","gold","cs","dpm","rid"]) {
    for (const dir of [1,-1]) {
      const values = sorted(players,{key,dir}).map(p=>p[key]);
      const expected = players.map(p=>p[key]).sort((a,b) => dir * (typeof a === "string" ? a.localeCompare(b) : a-b));
      assert.deepEqual(values,expected);
    }
  }
  assert.deepEqual(players,original);
});
