import {scoreRoleGames} from './role-performance.mjs?v=duo-weights';

// Duos grade KDA, CS/min, damage/min and kill participation in that order.
// The individual Leaderboard retains the default weights.
const duoWeights = {
  BOTTOM: [40,30,30,0],
  MIDDLE: [40,30,30,0],
  JUNGLE: [20,20,25,35],
  UTILITY: [15,0,35,50],
};

const lanes = [['BOTTOM', 'UTILITY'], ['MIDDLE', 'JUNGLE']];

// Match history exposes full scoreboards for five-stacks. Use both teams as
// benchmarks, but credit only partners who played together in this game.
export function duoPerformance(stacks) {
  const byRole = new Map(lanes.flat().map(role => [role, []]));
  const games = [];
  for (const game of stacks) {
    if (game.q !== 440 || !Number.isFinite(game.secs) || game.secs < 300 ||
        game.us?.length !== 5 || game.them?.length !== 5) continue;
    const team = new Map();
    games.push({team, timeline:game.timeline});
    for (const side of [game.us, game.them]) {
      const kills = side.reduce((sum, p) => sum + (Number.isFinite(p.k) ? p.k : NaN), 0);
      for (const {rid, role, champ, k, d, a, cs, dmg} of side) {
        if (!byRole.has(role) || !champ || ![k,d,a,cs,dmg].every(Number.isFinite)) continue;
        const ka = k + a, secs = game.secs, kp = kills > 0 ? ka / kills : null;
        const row = {rid: side === game.us ? rid : null, champ, ka, d, cs, dmg, secs, kp,
          stats:[ka / Math.max(1,d), cs * 60 / secs, dmg * 60 / secs, kp], percentiles:[]};
        byRole.get(role).push(row);
        if (row.rid) team.set(role, row);
      }
    }
  }
  for (const {row, score} of scoreRoleGames(byRole, duoWeights)) row.score = score;

  const totals = new Map();
  const empty = () => ({ka:0, d:0, cs:0, dmg:0, secs:0, kpSum:0, kpGames:0, score:0});
  const samples = {BOTTOM:[], MIDDLE:[]};
  for (const {team, timeline} of games) {
    for (const [first, second] of lanes) {
      const left = team.get(first), right = team.get(second);
      if (!left || !right || left.rid === right.rid) continue;
      const key = JSON.stringify([first, left.rid, right.rid]);
      if (!totals.has(key)) totals.set(key, {games:0, scoreSum:0, players:[empty(),empty()]});
      const pair = totals.get(key);
      if (timeline?.[first]) samples[first].push({pair, values:timeline[first]});
      pair.games++;
      pair.scoreSum += (left.score + right.score) / 2;
      [left,right].forEach((row, i) => {
        const t = pair.players[i];
        for (const stat of ['ka','d','cs','dmg','secs','score']) t[stat] += row[stat];
        if (row.kp != null) { t.kpSum += row.kp; t.kpGames++; }
      });
    }
  }
  for (const lane of Object.values(samples)) gradeTimelines(lane);
  return totals;
}

// Compare each observed value with other games in the same lane pairing.
// Mirrored opponent differences make zero gold/XP exactly neutral. Ties get
// their midrank. Ten neutral games dampen small samples per metric.
function gradeTimelines(samples) {
  for (const key of ['gold','xp','joint','objectives']) {
    const observed = samples.filter(s => Number.isFinite(s.values[key]));
    const values = observed.map(s => s.values[key]);
    if (key==='gold' || key==='xp') values.push(...values.map(v=>-v));
    values.sort((a,b)=>a-b);
    const ranks = new Map();
    for (let i=0; i<values.length;) {
      let end = i+1;
      while (end<values.length && values[end]===values[i]) end++;
      ranks.set(values[i], (i+end)/(2*values.length));
      i=end;
    }
    for (const {pair,values:metrics} of observed) {
      const stats = pair.timeline ??= {};
      const m = stats[key] ??= {games:0, sum:0, scoreSum:0};
      m.games++;
      m.sum += metrics[key];
      m.scoreSum += ranks.get(metrics[key]);
      m.score = (m.scoreSum + 5)/(m.games + 10);
    }
  }
}
