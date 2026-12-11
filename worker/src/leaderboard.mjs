// Per-game Flex benchmarks include both teams. Only roster aggregates are published.
const laner = [30, 30, 40, 0];
const weights = { TOP: laner, MIDDLE: laner, BOTTOM: laner, JUNGLE: [25, 20, 20, 35], UTILITY: [35, 0, 15, 50] };

function percentileRanks(rows) {
  // Sorting each metric once also gives identical observations their midrank.
  for (let metric = 0; metric < 4; metric++) {
    const sorted = rows.filter(row => row.stats[metric] != null)
      .sort((a, b) => a.stats[metric] - b.stats[metric]);
    for (let start = 0; start < sorted.length;) {
      let end = start + 1;
      while (end < sorted.length && sorted[end].stats[metric] === sorted[start].stats[metric]) end++;
      const percentile = 50 * (start + end) / sorted.length;
      for (let i = start; i < end; i++) sorted[i].percentiles[metric] = percentile;
      start = end;
    }
  }
}

export function buildLeaderboard(matches, roster) {
  const owners = new Map();
  for (const player of roster) {
    for (const id of [player.puuid, ...(player.puuidHistory || player.puuids || [])]) {
      if (id) owners.set(id, player.riotId);
    }
  }
  const byRole = new Map();
  const aggregates = new Map();
  for (const { info } of matches) {
    let secs = info.gameDuration;
    if (secs > 20000) secs = Math.floor(secs / 1000);
    const parts = info.participants;
    if (info.queueId !== 440 || !Number.isFinite(secs) || secs < 300 || parts?.length !== 10) continue;
    const eligibleTeams = new Set();
    for (const teamId of new Set(parts.map(p => p.teamId))) {
      const team = parts.filter(p => p.teamId === teamId);
      const members = new Set(team.map(p => owners.get(p.puuid)));
      members.delete(undefined);
      if (team.length === 5 && members.size >= 3) eligibleTeams.add(teamId);
    }
    if (!eligibleTeams.size) continue;
    const killsByTeam = new Map();
    for (const p of parts) {
      const kills = Number.isFinite(p.kills) ? p.kills : NaN;
      killsByTeam.set(p.teamId, (killsByTeam.get(p.teamId) ?? 0) + kills);
    }
    for (const p of parts) {
      const role = p.teamPosition;
      if (!Object.hasOwn(weights, role) || !p.championId || typeof p.win !== 'boolean') continue;
      const dmg = p.totalDamageDealtToChampions;
      if (![p.kills, p.assists, p.deaths, p.totalMinionsKilled, p.neutralMinionsKilled, dmg].every(Number.isFinite)) continue;
      const cs = p.totalMinionsKilled + p.neutralMinionsKilled;
      const ka = p.kills + p.assists, teamKills = killsByTeam.get(p.teamId);
      const kp = teamKills > 0 ? ka / teamKills : null;
      const stats = [ka / Math.max(1, p.deaths), cs * 60 / secs, dmg * 60 / secs, kp];
      if (!byRole.has(role)) byRole.set(role, []);
      byRole.get(role).push({ rid: eligibleTeams.has(p.teamId) ? owners.get(p.puuid) : undefined, champ: p.championId, stats, percentiles: [],
        win: Number(p.win), ka, deaths: p.deaths, cs, dmg, secs, kp });
    }
  }

  for (const [role, rows] of byRole) {
    percentileRanks(rows);
    const byChampion = new Map();
    for (const row of rows) {
      row.roleRanks = row.percentiles;
      row.percentiles = [];
      if (!byChampion.has(row.champ)) byChampion.set(row.champ, []);
      byChampion.get(row.champ).push(row);
    }
    for (const [champ, group] of byChampion) {
      percentileRanks(group);
      const counts = weights[role].map((_, i) => group.reduce((n, row) => n + (row.stats[i] != null), 0));
      for (const row of group) {
        if (!row.rid) continue;
        let sum = 0, totalWeight = 0;
        weights[role].forEach((weight, i) => {
          if (!weight || row.stats[i] == null) return;
          sum += weight * (counts[i] * row.percentiles[i] + 30 * row.roleRanks[i]) / (counts[i] + 30);
          totalWeight += weight;
        });
        const key = JSON.stringify([row.rid, role, champ]);
        if (!aggregates.has(key)) aggregates.set(key, { rid: row.rid, role, champ, games: 0,
          wins: 0, scoreSum: 0, ka: 0, deaths: 0, cs: 0, dmg: 0, secs: 0, kpSum: 0, kpGames: 0 });
        const a = aggregates.get(key);
        a.games++; a.wins += row.win; a.scoreSum += sum / totalWeight;
        a.ka += row.ka; a.deaths += row.deaths; a.cs += row.cs; a.dmg += row.dmg; a.secs += row.secs;
        if (row.kp != null) { a.kpSum += row.kp; a.kpGames++; }
      }
    }
  }
  return [...aggregates.values()];
}
