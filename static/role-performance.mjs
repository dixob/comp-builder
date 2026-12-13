const laner = [30, 30, 40, 0];
export const weights = { TOP: laner, MIDDLE: laner, BOTTOM: laner, JUNGLE: [25, 20, 20, 35], UTILITY: [35, 0, 15, 50] };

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

// Rank all participants against the same role and champion distributions.
// Only tracked players have a rid. Preserve champion grouping and iteration order.
export function* scoreRoleGames(byRole, roleWeights = weights) {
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
      const counts = roleWeights[role].map((_, i) => group.reduce((n, row) => n + (row.stats[i] != null), 0));
      for (const row of group) {
        if (!row.rid) continue;
        let sum = 0, totalWeight = 0;
        roleWeights[role].forEach((weight, i) => {
          if (!weight || row.stats[i] == null) return;
          sum += weight * (counts[i] * row.percentiles[i] + 30 * row.roleRanks[i]) / (counts[i] + 30);
          totalWeight += weight;
        });
        yield {row, role, champ, score: sum / totalWeight};
      }
    }
  }
}
