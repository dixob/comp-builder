import {scoreRoleGames} from './role-performance.mjs';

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
    games.push(team);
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
  for (const {row, score} of scoreRoleGames(byRole)) row.score = score;

  const totals = new Map();
  const empty = () => ({ka:0, d:0, cs:0, dmg:0, secs:0, kpSum:0, kpGames:0, score:0});
  for (const team of games) {
    for (const [first, second] of lanes) {
      const left = team.get(first), right = team.get(second);
      if (!left || !right || left.rid === right.rid) continue;
      const key = JSON.stringify([first, left.rid, right.rid]);
      if (!totals.has(key)) totals.set(key, {games:0, scoreSum:0, players:[empty(),empty()]});
      const pair = totals.get(key);
      pair.games++;
      pair.scoreSum += (left.score + right.score) / 2;
      [left,right].forEach((row, i) => {
        const t = pair.players[i];
        for (const stat of ['ka','d','cs','dmg','secs','score']) t[stat] += row[stat];
        if (row.kp != null) { t.kpSum += row.kp; t.kpGames++; }
      });
    }
  }
  return totals;
}
