import {duoPerformance} from '../static/duo-performance.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const html = fs.readFileSync(new URL('index.html', root), 'utf8');
const script = html.match(/<script>\s*"use strict";([\s\S]*?)<\/script>/)[1];
const source = '"use strict";' + script.slice(0, script.lastIndexOf('(async () => {'));
const players = JSON.parse(fs.readFileSync(new URL('tests/fixtures/historical-players.json', root), 'utf8'));
players.leaderboard = JSON.parse(fs.readFileSync(new URL('data/players.json', root), 'utf8')).leaderboard;
const meta = JSON.parse(fs.readFileSync(new URL('data/meta.json', root), 'utf8'));
const run = (context, code) => vm.runInContext(code, context);

function context(storage = {}) {
  const values = new Map(Object.entries(storage));
  const elements = new Map();
  const classList = { toggle() {}, remove() {}, add() {} };
  const ctx = vm.createContext({
    setInterval() {}, setTimeout, clearTimeout, AbortController,
    document: {
      addEventListener() {}, body: { classList },
      querySelector(selector) {
        if (!elements.has(selector)) elements.set(selector, { classList, innerHTML: '', addEventListener() {}, focus() {}, closest() { return null; } });
        return elements.get(selector);
      },
      querySelectorAll() { return []; },
    },
    localStorage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, String(value)),
      removeItem: key => values.delete(key),
    },
    players: structuredClone(players), meta: structuredClone(meta),
  });
  run(ctx, source);
  run(ctx, `D=players; META=meta; setHaunt=()=>{};
    masteryIdx=Object.fromEntries(D.players.map(p=>[p.riotId,
      Object.fromEntries(p.mastery.map(m=>[m.championId,m.points]))]));
    for(const p of D.players) included[p.riotId]=true;`);
  return { ctx, elements };
}

test('empty no-repeat searches render filter guidance in every tab', () => {
  const { ctx, elements } = context();
  run(ctx, `uniqueComps=true; masteryMin=MASTERY_OFF; masteryMax=0;
    slots=D.players.slice(0,5).map(p=>({player:p.riotId,champ:null}));`);
  for (const tab of ['overall', 'assigned', 'worst']) {
    run(ctx, `switchTab('${tab}')`);
    assert.equal(run(ctx, `rankedTabs['${tab}'].length`), 0);
    assert.match(elements.get('#ranked').innerHTML, /No eligible|No valid|No composition|No .*comp/i);
  }
  assert.equal(run(ctx, `uniqueList('overall',null).length`), 0);
});

test('stored filter bounds remain finite and ordered after invalid values', () => {
  const { ctx } = context({
    masteryFloor: 'not-a-number', masteryMax: 'Infinity',
    minRoleGames: '-7', maxRoleGames: '', fearlessSince: 'NaN',
  });
  assert.deepEqual(Array.from(run(ctx, '[masteryMin,masteryMax,minGames,maxGames,fearlessSince]')),
    [30000, 200000, 0, 31, 0]);
  const reversed = context({ masteryFloor: '250000', masteryMax: '10000', minRoleGames: '9', maxRoleGames: '2' });
  assert.deepEqual(Array.from(run(reversed.ctx, '[masteryMin,masteryMax,minGames,maxGames]')),
    [200000, 200000, 9, 9]);
});

test('rightmost role minimum survives reload without relaxing the filter', () => {
  const { ctx } = context({ minRoleGames: '31', maxRoleGames: '31' });
  assert.equal(run(ctx, 'minGames'), 31);
  assert.equal(run(ctx, 'inGamesRange(30)'), false);
  assert.equal(run(ctx, 'inGamesRange(31)'), true);
  assert.equal(run(ctx, 'gamesLabel()'), '≥ 31');
});

test('invalid fearless cache cannot prevent application initialization', () => {
  for (const value of ['{', 'null', '{}', '1', '[null]', '[{}]']) {
    const { ctx } = context({ fearlessEval: value });
    assert.equal(run(ctx, 'fearlessEval.length'), 0, value);
    assert.equal(run(ctx, 'rebuildFearlessChamps()'), false, value);
  }
});

test('fearless cache retains real match identities and rejects malformed entries', () => {
  // Existing recorded match content is projected into the cache schema;
  // corruptions below probe storage types, not invented match outcomes.
  const game = players.stacks.find(g => new Set(g.us.map(p => p.champ)).size === 5);
  const entry = { id: game.id, end: game.ts, champs: game.us.map(p => p.champ) };
  const unmatched = { ...entry, champs: 0 };
  const cache = [entry, unmatched, null, { ...entry, end: 'invalid' },
    { ...entry, champs: entry.champs.slice(0, 1) }, { ...entry, champs: Array(5).fill(entry.champs[0]) }];
  const { ctx } = context({ fearlessEval: JSON.stringify(cache) });
  assert.deepEqual(JSON.parse(run(ctx, 'JSON.stringify(fearlessEval)')), [entry, unmatched]);
});

test('late draft responses cannot rewind picks or resume disabled draft mode', () => {
  const { ctx } = context();
  // Project an existing recorded five-stack into the live transport shape.
  const game = players.stacks.find(g => g.us.every(p => p.rid && p.role));
  ctx.recordedDraft = {
    ts: game.ts, active: true, bans: [], enemy: game.them.map(p => p.champ),
    ours: game.us.map(p => ({ riotId: p.rid, position: p.role, championId: p.champ })),
  };
  run(ctx, `draftMode=true; updateLiveIndicator=()=>{}; draftChanged=()=>{};
    ensureEnemyCounters=()=>{}; fetchFearless=()=>{}; ensureIncluded=()=>{};
    setIncluded=(rid,val)=>{included[rid]=val;};
    applyLiveDraft(recordedDraft);
    applyLiveDraft({...recordedDraft,ts:recordedDraft.ts-1,enemy:[]});`);
  assert.equal(run(ctx, 'liveDraft.ts'), game.ts);
  assert.equal(run(ctx, 'liveEnemy.size'), 5);
  run(ctx, `applyLiveDraft({...recordedDraft,evaluation:{updatedAt:recordedDraft.ts+2}});
    applyLiveDraft({...recordedDraft,evaluation:{updatedAt:recordedDraft.ts+1},enemy:[]});`);
  assert.equal(run(ctx, 'liveDraft.evaluation.updatedAt'), game.ts + 2);
  assert.equal(run(ctx, 'liveEnemy.size'), 5);
  run(ctx, `draftMode=false;applyLiveDraft({...recordedDraft,ts:recordedDraft.ts+3,enemy:[]});`);
  assert.equal(run(ctx, 'liveDraft.ts'), game.ts);
  assert.equal(run(ctx, 'liveEnemy.size'), 5);
});

test('role swaps refresh all cached searches after moving pick locks', () => {
  for (const tab of ['assigned', 'overall', 'worst']) {
    const { ctx } = context();
    run(ctx, `draftMode=true; activeTab='${tab}';
      renderSlots=()=>{}; renderScore=()=>{}; renderTabs=()=>{};
      board=optimize(1)[0].assign;slots=board.map(a=>({player:a.player,champ:a.champ}));
      allyLock.set(ROLES[0],slots[0].champ);allyLock.set(ROLES[1],slots[1].champ);candCache={};
      rankedTabs.assigned=optimizeChamps(3,lockPins().fixed);
      rankedTabs.overall=optimize(3,lockPins().fixed,lockPins().pinPlayer);
      rankedTabs.worst=optimizeWorst(3,lockPins().fixed,lockPins().pinPlayer);
      swapRoleSlots(0,1);`);
    assert.equal(run(ctx, `allyLock.get('TOP')`), run(ctx, 'board[1].champ'));
    assert.equal(run(ctx, `allyLock.get('JUNGLE')`), run(ctx, 'board[0].champ'));
    assert(run(ctx, `rankedTabs[activeTab].length>0 && rankedTabs[activeTab].every(r=>
      r.assign[0].champ===board[1].champ && r.assign[0].player===board[1].player
      && r.assign[1].champ===board[0].champ && r.assign[1].player===board[0].player)`));
    for (const inactive of ['assigned', 'overall', 'worst'].filter(x => x !== tab)) {
      assert.equal(run(ctx, `rankedTabs['${inactive}']`), null);
    }
  }
});

test('results and sortable table headers expose native keyboard buttons', () => {
  const { ctx, elements } = context();
  run(ctx, 'renderRanked(optimize(1))');
  assert.match(elements.get('#ranked').innerHTML, /<button[^>]+aria-label="Load composition 1/);
  run(ctx, 'renderProfilePane()');
  assert.equal((elements.get('#ranked').innerHTML.match(/<button[^>]+data-sort-button=/g) || []).length, 7);
  run(ctx, 'renderBoardPane()');
  assert.equal((elements.get('#ranked').innerHTML.match(/<button[^>]+data-lbsort-button=/g) || []).length, 8);
  assert.match(elements.get('#ranked').innerHTML, /<button[^>]+aria-label="Open /);
});

test('ban list applies the exact cutoffs per player and independently per role', () => {
  const { ctx, elements } = context();
  run(ctx, `D.players = [
    {riotId: 'One', champions: [
      {championId: 1, games: 5, wins: 1, roles: {TOP: {games: 4, wins: 0}, MIDDLE: {games: 1, wins: 1}}},
      {championId: 2, games: 10, wins: 3, roles: {TOP: {games: 5, wins: 1}, JUNGLE: {games: 5, wins: 2}}},
      {championId: 3, games: 4, wins: 0}
    ]},
    {riotId: 'Two', champions: [{championId: 1, games: 10, wins: 3}]}
  ]; renderBanPane();`);
  const pane = elements.get('#ranked');
  assert.match(pane.innerHTML, /Annie/);
  assert.match(pane.innerHTML, /1W · 4L · 5 games/);
  assert.doesNotMatch(pane.innerHTML, /Two|Olaf|Galio/);
  run(ctx, 'banByRole = true; renderBanPane()');
  assert.match(pane.innerHTML, /Olaf/);
  assert.match(pane.innerHTML, /<small>Top<\/small>/);
  assert.doesNotMatch(pane.innerHTML, /Two|Annie|Jungle|Galio/);
  run(ctx, 'D.players = []; renderBanPane()');
  assert.match(pane.innerHTML, /No picks on the wall/);
});

test('history scoreboards expand and collapse with Enter and Space', () => {
  const { ctx, elements } = context();
  const handlers = {};
  let focuses = 0, prevented = 0;
  const row = { dataset: { mh: players.stacks[0].id }, focus() { focuses++; },
    addEventListener(type, handler) { handlers[type] = handler; } };
  ctx.document.querySelectorAll = selector => selector === '[data-mh]' ? [row] : [];
  run(ctx, 'renderHistoryPane()');
  assert.match(elements.get('#ranked').innerHTML, /role="button" tabindex="0" aria-expanded="false"/);
  handlers.keydown({ key: 'Enter', preventDefault() { prevented++; } });
  assert.equal(run(ctx, 'mhOpen.size'), 1);
  assert.match(elements.get('#ranked').innerHTML, /aria-expanded="true"/);
  handlers.keydown({ key: ' ', preventDefault() { prevented++; } });
  assert.equal(run(ctx, 'mhOpen.size'), 0);
  assert.equal(prevented, 2);
  assert.equal(focuses, 2);
});

test('every qualified rating breaks down into independent point amounts and rounds the total once', () => {
  const {ctx} = context();
  const scopes = new Set(players.leaderboard.map(r => r.role));
  const champs = new Set(players.leaderboard.map(r => String(r.champ)));
  for (const [role,champ] of [...[...scopes,''].map(r => [r,'']), ...[...champs].map(c => ['',c])]) {
    const gamesByPlayer = new Map();
    for (const r of players.leaderboard) {
      if (role && r.role !== role || champ && String(r.champ) !== champ) continue;
      gamesByPlayer.set(r.rid, (gamesByPlayer.get(r.rid) || 0) + r.games);
    }
    const benchmark = Math.max(50,...gamesByPlayer.values());
    for (const row of run(ctx, `leaderboardRows(D.leaderboard,${JSON.stringify(role)},${JSON.stringify(champ)})`)) {
      const source = players.leaderboard.filter(r => r.rid === row.rid
        && (!role || r.role === role) && (!champ || String(r.champ) === champ));
      const scores = source.reduce((sum,r) => sum + r.scoreSum,0);
      const raw = [60*(row.wins+5)/(row.games+10), 0.35*(scores+500)/(row.games+10), 5*(row.games/(row.games+20))/(benchmark/(benchmark+20))];
      assert.equal(row.benchmarkGames, benchmark);
      assert.equal(row.points[2] === 5, row.games === benchmark);
      assert.equal(row.rating,Number(raw.reduce((a,b) => a+b,0).toFixed(1)));
      row.points.forEach((x,i) => assert.ok(Math.abs(x-raw[i]) < 1e-10 && x >= 0 && x <= [60,35,5][i]));
    }
  }
});

test('breakdown rounding preserves earned points immediately below full experience credit', () => {
  const {ctx} = context();
  function display(games, benchmark) {
    const t = {games, wins:24, scoreSum:40*games};
    ctx.sample = t;
    const row = run(ctx, `({...sample,...leaderboardRating(sample,${benchmark})})`);
    ctx.row = row;
    return {rating:row.rating, labels:Array.from(run(ctx,'row.points.map((_,i) => leaderboardPointText(row,i))'))};
  }
  assert.deepEqual(display(49,50), {rating:49.1,labels:['29.49','14.59','4.97']});
  assert.equal(display(499,500).labels[2],'<5.00');
  assert.equal(display(500,500).labels[2],'5.00');
});

test('champion ratings pool scored games across roles and preserve medals on stat sorts', () => {
  const {ctx, elements} = context();
  const groups = new Map();
  for (const record of players.leaderboard) {
    if (!groups.has(record.champ)) groups.set(record.champ, []);
    groups.get(record.champ).push(record);
  }
  const eligible = [...groups].filter(([,records]) => {
    const players = new Set(records.map(r => r.rid));
    return [...players].filter(id => records.filter(r => r.rid === id)
      .reduce((sum,r) => sum + r.games,0) >= 5).length >= 2;
  });
  assert.deepEqual([...run(ctx,'contestedChampions(D.leaderboard)')].sort(),eligible.map(([id]) => id).sort());
  const [champ, records] = [...groups].find(([,records]) => new Set(records.map(r => r.role)).size > 1
    && [...new Set(records.map(r => r.rid))].filter(id => records.filter(r => r.rid === id)
      .reduce((sum,r) => sum + r.games,0) >= 5).length >= 2);
  run(ctx, `lbRole="TOP"; lbChampion="${champ}"; renderBoardPane()`);
  assert.ok(elements.get('#ranked').innerHTML.includes(players.champions[champ].name + ' · All roles'));
  const actual = run(ctx, 'leaderboardRows(D.leaderboard, lbRole, lbChampion)');
  const expectedIds = [...new Set(records.map(r => r.rid))].filter(id =>
    records.filter(r => r.rid === id).reduce((sum,r) => sum + r.games,0) >= 5);
  assert.deepEqual(Array.from(actual,r => r.rid).sort(), expectedIds.sort());
  assert.doesNotMatch(elements.get('#ranked').innerHTML, /provisional/i);
  for (const row of actual) {
    const own = records.filter(r => r.rid === row.rid);
    const games = own.reduce((n,r) => n+r.games,0);
    const wins = own.reduce((n,r) => n+r.wins,0);
    const statTotal = own.reduce((n,r) => n+r.scoreSum,0);
    const expected = (60*(wins+5) + 0.35*(500+statTotal))/(10+games) + 5*(games/(games+20))/(row.benchmarkGames/(row.benchmarkGames+20));
    assert.equal(row.games,games);
    assert.equal(row.rating,Number(expected.toFixed(1)));
    assert.ok(row.rank >= 1 && row.games >= 5);
  }
  run(ctx, 'lbSort={key:"wr",dir:-1}; renderBoardPane()');
  const first = actual.find(r => r.rank === 1);
  assert.ok(elements.get('#ranked').innerHTML.includes(`data-lb="${first.rid}">\n    <td><span class="lb-rank g">#1`));
  const top = run(ctx, 'leaderboardRows(D.leaderboard, "TOP", "")');
  for (const row of top) {
    const games = players.leaderboard.filter(r => r.rid === row.rid && r.role === 'TOP')
      .reduce((n,r) => n + r.games,0);
    assert.equal(row.games, games);
  }
});

test('Org Chart shows the seven-person team independently of squad selection', () => {
  const { ctx, elements } = context();
  run(ctx, 'for (const id in included) included[id] = false; setPage("org")');
  assert.match(elements.get('#app').innerHTML, /data-page="org" class="active"/);
  const chart = elements.get('#ranked').innerHTML;
  assert.match(chart, /Robert<\/strong>Head of Engineering/);
  assert.equal(chart.match(/<li class="org-person">/g).length, 6);
  for (const name of ['Griffin', 'Brendan', 'David', 'Malik', 'Sam', 'Mico']) {
    assert.ok(chart.includes(`<strong>${name}</strong>`));
  }
  assert.equal(run(ctx, 'Object.values(included).some(Boolean)'), false);
});

test('Duos respects exact role assignments, minimum games, ranking win rates and ties', () => {
  const { ctx } = context();
  ctx.pairs = [
    {a:'A', b:'B', roles:{
      'BOTTOM|UTILITY':{games:5,wins:4}, 'UTILITY|BOTTOM':{games:4,wins:4},
      'JUNGLE|MIDDLE':{games:8,wins:5},
    }},
    {a:'C', b:'D', roles:{'UTILITY|BOTTOM':{games:20,wins:14}}},
    {a:'E', b:'F', roles:{'BOTTOM|UTILITY':{games:5,wins:4}}},
    {a:'G', b:'H', roles:{'BOTTOM|UTILITY':{games:10,wins:7}}},
    {a:'I', b:'J', games:100, wins:100},
  ];
  const rows = run(ctx, 'duoRows(pairs, "BOTTOM", "UTILITY", 5)');
  assert.deepEqual(Array.from(rows, r => [r.rank,r.left,r.right,r.rankWR]), [
    [1,'D','C',0.7], [2,'G','H',9.5/15], [3,'A','B',0.6], [3,'E','F',0.6],
  ]);
  const mid = run(ctx, 'duoRows(pairs, "MIDDLE", "JUNGLE", 5)');
  assert.deepEqual(Array.from(mid, r => [r.left,r.right,r.games,r.wins]), [['B','A',8,5]]);
  assert.equal(run(ctx, 'duoRows(pairs, "BOTTOM", "UTILITY", 1).length'), 5);
});

test('Duos renders both standings, escapes names and handles missing records', () => {
  const {ctx, elements} = context();
  run(ctx, 'D.playerPairs=[{a:"<Bot>#NA1",b:"Support#NA1",roles:{"BOTTOM|UTILITY":{games:12,wins:9}}}]; setPage("duos")');
  assert.match(elements.get('#app').innerHTML, /data-page="duos" class="active"/);
  const html = elements.get('#ranked').innerHTML;
  assert.match(html, /Bot \/ Support/);
  assert.match(html, /&lt;Bot&gt;/);
  assert.match(html, /9–3/);
  assert.match(html, /75\.0%/);
  assert.match(html, /data-duo-rating="0"/);
  assert.match(html, /<th>Rating<\/th>/);
  assert.doesNotMatch(html, /experience/i);
  assert.match(html, /Mid \/ Jungle[\s\S]*No duos/);
});

test('Duos fills only the games missing from 15 at 50% without changing real records', () => {
  const {ctx} = context();
  for (const [games, wins, expected] of [[5,5,10/15], [14,3,3.5/15], [15,13,13/15], [16,13,13/16]]) {
    ctx.pairs = [{a:'A', b:'B', roles:{'MIDDLE|JUNGLE':{games,wins}}}];
    const [row] = run(ctx, 'duoRows(pairs, "MIDDLE", "JUNGLE", 5)');
    assert.deepEqual([row.games,row.wins,row.rankWR], [games,wins,expected]);
  }
});

test('equal duo records are separated by joint performance and expose earned points', () => {
  const {ctx} = context();
  ctx.pairs = ['A','B','C'].map(a => ({a, b:'Support', roles:{'BOTTOM|UTILITY':{games:20,wins:12}}}));
  ctx.stats = new Map([
    ['["BOTTOM","A","Support"]', {games:10,scoreSum:250}],
    ['["BOTTOM","B","Support"]', {games:10,scoreSum:750}],
  ]);
  const rows = run(ctx, 'duoRows(pairs, "BOTTOM", "UTILITY", 5, stats)');
  assert.deepEqual(Array.from(rows, r => r.left), ['B','C','A']);
  assert.deepEqual(Array.from(rows,r=>r.rating), [60.9,56.3,51.7]);
  for (const r of rows) {
    assert.equal(r.points.length,2);
    assert.ok(Math.abs(r.points[0]-36/0.95)<1e-10);
  }
});

test('more games break rating ties without adding points in either duo model', () => {
  const {ctx}=context();
  ctx.pairs=[['A',20],['B',100],['C',100]].map(([a,games])=>({a,b:'J',roles:{'MIDDLE|JUNGLE':{games,wins:games/2}}}));
  for (const timeline of [undefined,{gold:{score:0.5}}]) {
    ctx.stats=new Map([['["MIDDLE","A","J"]',{games:20,scoreSum:1000,timeline}]]);
    const rows=run(ctx,'duoRows(pairs,"MIDDLE","JUNGLE",5,stats)');
    assert.deepEqual(Array.from(rows,r=>[r.left,r.rank,r.rating]),[['B',1,50],['C',1,50],['A',3,50]]);
    assert.ok(rows.every(r=>r.measures.every(([label])=>label!=='Experience')));
  }
});

test('timeline boards award six weights, using neutral credit only for absent metrics', () => {
  const {ctx}=context();
  ctx.pairs=['A','B'].map(a=>({a,b:'J',roles:{'MIDDLE|JUNGLE':{games:50,wins:30}}}));
  ctx.stats=new Map([['["MIDDLE","A","J"]',{games:10,scoreSum:500,timeline:{
    gold:{score:0.8},xp:{score:0},joint:{score:0.7},objectives:{score:0.9}
  }}]]);
  const rows=run(ctx,'duoRows(pairs,"MIDDLE","JUNGLE",5,stats)');
  assert.deepEqual(Array.from(rows[0].points,p=>+(p*0.95).toFixed(2)),[24,7.5,12,0,7,9]);
  assert.equal(rows[0].rating,62.6);
  assert.deepEqual(Array.from(rows[1].points,p=>+(p*0.95).toFixed(2)),[24,7.5,7.5,2.5,5,5]);
  assert.equal(rows[1].rating,54.2);
});

test('timeline rankings separate role groups and exclude missing values from sample sizes',()=>{
  const [game]=JSON.parse(fs.readFileSync(new URL('data/players.json',root),'utf8')).stacks;
  const data=duoPerformance([game,{...game,timeline:{BOTTOM:{gold:1000,xp:-100,joint:0.25,objectives:null}}}]);
  const pair=[...data.values()].find(p=>p.timeline);
  assert.equal(pair.games,2);
  assert.equal(pair.timeline.gold.games,1);
  assert.equal(pair.timeline.gold.score,5.75/11);
  assert.equal(pair.timeline.xp.score,5.25/11);
  assert.equal(pair.timeline.joint.score,0.5);
  assert.equal(pair.timeline.objectives,undefined);
  assert.equal([...data.values()].filter(p=>p.timeline).length,1);
});

test('duo tiebreaker uses the displayed rating and never outranks a higher score', () => {
  const {ctx}=context();
  ctx.pairs=[['A',20],['B',30],['C',15]].map(([a,games])=>({a,b:'Support',roles:{
    'BOTTOM|UTILITY':{games,wins:games*0.6}
  }}));
  ctx.stats=new Map([
    ['["BOTTOM","A","Support"]',{games:10,scoreSum:501}],
    ['["BOTTOM","C","Support"]',{games:10,scoreSum:510}],
  ]);
  const rows=run(ctx,'duoRows(pairs,"BOTTOM","UTILITY",5,stats)');
  assert.deepEqual(Array.from(rows,r=>[r.left,r.rank,r.rating]),[['C',1,56.5],['B',2,56.3],['A',3,56.3]]);
});

test('the bundled scorer matches the source modules on every saved scoreboard', () => {
  const {ctx} = context();
  ctx.stacks = JSON.parse(fs.readFileSync(new URL('data/players.json', root), 'utf8')).stacks;
  const scores = run(ctx, 'scoreDuos(stacks)');
  assert.deepEqual(JSON.parse(JSON.stringify([...scores])), [...duoPerformance(ctx.stacks)]);
  assert.doesNotMatch(source, /import\(["']\.\/static\/(duo|role)-performance/);
});

test('background Duos work survives unchanged refreshes and ignores superseded scores', () => {
  const {ctx, elements} = context();
  const workers = [], revoked = [];
  ctx.Worker = class {
    constructor() { workers.push(this); }
    postMessage(input) { this.input = input; }
    terminate() { this.stopped = true; }
  };
  ctx.Blob = Blob;
  ctx.URL = {createObjectURL:()=>String(workers.length), revokeObjectURL:url=>revoked.push(url)};
  ctx.stacks = JSON.parse(fs.readFileSync(new URL('data/players.json', root), 'utf8')).stacks.slice(0,2);
  run(ctx, 'D.stacks=stacks; prepareDuos(D.stacks); setPage("duos")');
  assert.match(elements.get('#ranked').innerHTML, /Calculating/);
  run(ctx, 'prepareDuos(JSON.parse(JSON.stringify(stacks)))');
  assert.equal(workers.length,1);
  run(ctx, 'D.stacks=stacks.slice(1); prepareDuos(D.stacks)');
  assert.equal(workers[0].stopped,true);
  workers[0].onmessage({data:new Map()});
  assert.equal(run(ctx, 'duoJob.result'),undefined);
  workers[1].onmessage({data:duoPerformance(JSON.parse(workers[1].input))});
  assert.match(elements.get('#ranked').innerHTML, /duo-boards/);
  run(ctx, 'prepareDuos(JSON.parse(JSON.stringify(D.stacks)))');
  assert.equal(workers.length,2);
  assert.deepEqual(revoked,['0','1']);
});

test('a stalled background worker falls back to the same scorer without leaving Builder', () => {
  const {ctx,elements} = context();
  let expire;
  ctx.setTimeout = fn => {expire=fn;};
  ctx.Blob = Blob;
  ctx.URL = URL;
  ctx.Worker = class { postMessage() {} terminate() {} };
  ctx.stacks = JSON.parse(fs.readFileSync(new URL('data/players.json', root), 'utf8')).stacks.slice(0,1);
  run(ctx,'D.stacks=stacks; prepareDuos(stacks)');
  expire();
  assert.equal(elements.has('#ranked'),false);
  assert.deepEqual(JSON.parse(run(ctx,'JSON.stringify([...duoJob.result])')), [...duoPerformance(ctx.stacks)]);
  run(ctx,'setPage("duos")');
  assert.match(elements.get('#ranked').innerHTML,/duo-boards/);
});

test('ranked data refresh keeps the mounted In House scoreboard and still renders on boot', () => {
  const {ctx} = context();
  run(ctx, `
    squadApplied=true;
    prepareDuos=()=>{};
    let renders=0, chips=0;
    render=()=>{renders++};
    renderChips=()=>{chips++};
    page="inhouse";
    document.querySelector=()=>null;
    applyData(players,meta,null);
    document.querySelector=selector=>selector==="#ranked .ih"?{}:null;
    applyData(players,meta,null);
  `);
  assert.equal(run(ctx,'renders'),1);
  assert.equal(run(ctx,'chips'),2);
  run(ctx,'page="history"; applyData(players,meta,null)');
  assert.equal(run(ctx,'renders'),2);
});
