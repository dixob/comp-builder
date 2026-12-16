// Only approved in-house scoreboards enter these totals. Ranked data stays separate.
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
const ratio = (n, d) => d ? n / d : null;

export function prepareGame(game) {
  const side = (name, players, win) => {
    const totals = { k: sum(players, "k"), dmg: sum(players, "dmg"), gold: sum(players, "gold"),
      cs: sum(players, "minions") + sum(players, "neutral") };
    const rows = players.map(p => ({ ...p, side: name, win, secs: game.secs, team: totals }));
    return { name, win, rows, ...totals };
  };
  const blue = side("Blue", game.blue, game.blueWin);
  const red = side("Red", game.red, !game.blueWin);
  return { ...game, blue, red, kills: blue.k + red.k, gap: Math.abs(blue.gold - red.gold) };
}

// Aggregate ratios use cumulative denominators, so short games have less weight.
export function summarize(rows, group = "rid") {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[group])) groups.set(row[group], []);
    groups.get(row[group]).push(row);
  }
  return [...groups.values()].map(parts => {
    const games = parts.length, wins = parts.filter(p => p.win).length;
    const teams = parts.map(p => p.team);
    const minutes = sum(parts, "secs") / 60;
    const k = sum(parts, "k"), d = sum(parts, "d"), a = sum(parts, "a");
    const dmg = sum(parts, "dmg"), gold = sum(parts, "gold");
    const minions = sum(parts, "minions"), neutral = sum(parts, "neutral"), cs = minions + neutral;
    return { ...parts[0], games, wins, losses: games - wins, wr: wins / games,
      k, d, a, kda: d ? (k + a) / d : Infinity, kp: ratio(k + a, sum(teams, "k")),
      dmg, damageShare: ratio(dmg, sum(teams, "dmg")), dpm: dmg / minutes,
      gold, goldShare: ratio(gold, sum(teams, "gold")), gpm: gold / minutes,
      cs, minions, neutral, cspm: cs / minutes };
  });
}

export function sorted(rows, {key, dir}) {
  return [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    if (x === y) return 0;
    if (x == null || y == null) return x == null ? 1 : -1;
    return dir * (typeof x === "string" ? x.localeCompare(y) : x < y ? -1 : 1);
  });
}

const count = n => Math.round(n).toLocaleString("en-US");
const percent = n => (100 * n).toFixed(1) + "%";
const metrics = [
  ["k", "K", count, "Kills"], ["d", "D", count, "Deaths"], ["a", "A", count, "Assists"],
  ["kda", "KDA", n => n === Infinity ? "Perfect" : n.toFixed(2), "Kills plus assists per death"],
  ["kp", "KP", percent, "Kill participation"],
  ["dmg", "Damage", count, "Damage to champions"], ["dpm", "DPM", count, "Damage to champions per minute"],
  ["damageShare", "DMG %", percent, "Share of team damage to champions"],
  ["gold", "Gold", count], ["gpm", "GPM", count, "Gold per minute"],
  ["goldShare", "Gold %", percent, "Share of team gold"],
  ["cs", "CS", count, "Lane and neutral minions"], ["cspm", "CS/min", n => n.toFixed(1)],
  ["minions", "Lane CS", count], ["neutral", "Neutral CS", count],
];
const record = [["games", "Games", count], ["wins", "W", count, "Wins"],
  ["losses", "L", count, "Losses"], ["wr", "Win %", percent]];
const historyKeys = [["ts", "Date"], ["secs", "Duration"], ["kills", "Total kills"], ["gap", "Gold gap"]];
const sortMark = dir => dir === 1 ? " ▲" : dir === -1 ? " ▼" : "";
const when = new Intl.DateTimeFormat("en-US", {timeZone: "America/New_York",
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit"});
const clock = secs => Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");

const state = { tab: "history", group: "rid", open: new Set(),
  history: {key: "ts", dir: -1}, stats: {key: "wr", dir: -1},
  detail: {key: "side", dir: 1} };
let cached;

export async function mountInHouse(pane, {champIcon, champName, esc}) {
  if (!cached) {
    const res = await fetch("data/inhouse.json", {cache: "no-cache", signal: AbortSignal.timeout(12000)});
    if (!res.ok) throw new Error("In House unavailable");
    cached = (await res.json()).map(prepareGame);
  }
  if (!pane.isConnected) return;
  const games = cached;
  const appearances = games.flatMap(g => [...g.blue.rows, ...g.red.rows]);
  const players = new Set(appearances.map(p => p.rid)).size;
  const portrait = (p, summary = false) => {
    const src = champIcon(p.champ);
    const title = esc(summary ? p.rid + " · " + champName(p.champ) : champName(p.champ));
    return src ? `<img src="${esc(src)}" alt="${summary ? title : ""}" title="${title}">` : "";
  };
  const identity = (p, detail) => {
    const name = esc(p.rid.split("#")[0]);
    const champ = esc(champName(p.champ));
    if (!detail && state.group === "rid") return `<b title="${esc(p.rid)}">${name}</b>`;
    return `<span class="ih-person">${portrait(p)}<span>${detail
      ? `<b title="${esc(p.rid)}">${name}</b><small>${champ}</small>` : champ}</span></span>`;
  };
  function table(parts, id, detail) {
    const scope = detail ? "detail" : "stats";
    const sort = state[scope];
    const group = detail ? "rid" : state.group;
    const rows = summarize(parts, group).map(p => ({...p, name: group === "rid" ? p.rid : champName(p.champ)}));
    const cols = [["name", group === "rid" ? "Player" : "Champion"],
      ...detail ? [["side", "Side"]] : record, ...metrics];
    const head = cols.map(([key, label, , title]) => {
      const dir = sort.key === key ? sort.dir : 0;
      return `<th scope="col" class="sortable${dir ? " sorted" : ""}" aria-sort="${dir ? (dir === 1 ? "ascending" : "descending") : "none"}">
        <button type="button" class="table-action" data-sort-key="${key}" data-scope="${scope}" title="${title || label}"
          aria-label="Sort by ${title || label}">${label}${sortMark(dir)}</button></th>`;
    }).join("");
    const maxDmg = Math.max(1, ...rows.map(p => p.dmg));
    const body = sorted(rows, sort).map(p => `<tr>${cols.map(([key, , format]) => {
      if (key === "name") return `<td>${identity(p, detail)}</td>`;
      if (key === "side") return `<td>${p.side}<small class="${p.win ? "ih-win" : "ih-loss"}">${p.win ? "Win" : "Loss"}</small></td>`;
      const text = p[key] == null ? "—" : format(p[key]);
      return `<td>${text}${key === "dmg" ? `<div class="ih-bar"><i style="width:${p.dmg / maxDmg * 100}%"></i></div>` : ""}</td>`;
    }).join("")}</tr>`).join("");
    return `<div class="ih-scroll" id="${id}" tabindex="0" role="region" aria-label="Scrollable statistics">
      <table aria-label="${detail ? "Scoreboard " + id : "In-house statistics"}"><thead><tr>${head}</tr></thead>
      <tbody>${body}</tbody></table></div>`;
  }

  function match(g) {
    const {blue, red, id} = g;
    const open = state.open.has(id);
    const lineup = team => `<span class="ih-lineup">${team.rows.map(p => portrait(p, true)).join("")}</span>`;
    const result = team => `<span class="${team.win ? "ih-win" : ""}">${team.name}${team.win ? " won" : ""}</span>`;
    const extra = state.history.key === "gap" ? count(g.gap) + " gold gap"
      : state.history.key === "kills" ? g.kills + " kills" : id;
    const summary = `<button type="button" class="ih-match" data-game="${id}" aria-expanded="${open}" aria-controls="ih-${id}">
      <span class="ih-time">${when.format(g.ts)} ET<small>${clock(g.secs)} · ${extra}</small></span>
      ${lineup(blue)}<span class="ih-score">${result(blue)}<b>${blue.k} – ${red.k}</b>${result(red)}</span>${lineup(red)}
      <span class="ih-arrow" aria-hidden="true">⌄</span></button>`;
    const comparisons = [["k","Kills"],["dmg","Champion damage"],["gold","Gold"],["cs","CS"]];
    const totals = () => comparisons.map(([key,label]) => {
      const share = ratio(blue[key], blue[key] + red[key]) ?? 0.5;
      return `<div><div class="ih-values"><b>${count(blue[key])}</b>${label}<b>${count(red[key])}</b></div>
        <div class="ih-bar"><i style="width:${share * 100}%"></i></div></div>`;
    }).join("");
    return `<article class="ih-game">${summary}<div id="ih-${id}" ${open ? "" : "hidden"}>${open ? `
      <div class="ih-sides"><b>Blue · ${blue.win ? "Victory" : "Defeat"}</b><b>Red · ${red.win ? "Victory" : "Defeat"}</b></div>
      <div class="ih-compare">${totals()}</div>
      ${table([...blue.rows,...red.rows], "scores-" + id, true)}` : ""}</div></article>`;
  }
  const history = () => `<div class="ih-tools"><span>Sort by</span>${historyKeys.map(([key,label]) => {
    const dir = state.history.key === key ? state.history.dir : 0;
    return `<button data-sort-key="${key}" data-scope="history" aria-pressed="${!!dir}">${label}${sortMark(dir)}</button>`;
  }).join("")}</div>${sorted(games, state.history).map(match).join("")}`;
  const stats = () => `<div class="ih-tools"><span>Group by</span>
    <button data-group="rid" aria-pressed="${state.group === "rid"}">Player</button>
    <button data-group="champ" aria-pressed="${state.group === "champ"}">Champion</button></div>
    ${table(appearances, "ih-stats", false)}
    <p class="hint">Totals span all in-house games. Rates use total minutes or team totals. KDA is perfect with zero deaths.</p>`;

  function render() {
    const historyActive = state.tab === "history";
    pane.innerHTML = `<section class="ih">
      <div class="ih-top"><div class="tabs" role="group" aria-label="In House">
        <button data-view="history" aria-pressed="${historyActive}" class="${historyActive ? "active" : ""}">Match History</button>
        <button data-view="stats" aria-pressed="${!historyActive}" class="${historyActive ? "" : "active"}">Stats</button>
      </div><span class="hint">${games.length} matches · ${players} players</span></div>
      ${games.length ? (historyActive ? history() : stats()) : '<p class="hint">No in-house games yet.</p>'}
    </section>`;
  }

  pane.onclick = event => {
    const button = event.target.closest("button");
    if (!button) return;
    const {game, view, group, scope, sortKey} = button.dataset;
    const container = button.closest(".ih-scroll");
    const left = container?.scrollLeft;
    let selector;
    if (game) {
      if (state.open.has(game)) state.open.delete(game);
      else state.open.add(game);
      selector = `[data-game="${game}"]`;
    } else if (view) {
      state.tab = view;
      selector = `[data-view="${view}"]`;
    } else if (group) {
      state.group = group;
      selector = `[data-group="${group}"]`;
    } else if (sortKey) {
      const prev = state[scope];
      const dir = prev.key === sortKey ? -prev.dir : ["name","side"].includes(sortKey) ? 1 : -1;
      state[scope] = {key:sortKey, dir};
      selector = `[data-sort-key="${sortKey}"]`;
    } else return;
    render();
    const root = container ? pane.querySelector("#" + container.id) : pane;
    if (container) root.scrollLeft = left;
    root.querySelector(selector)?.focus({preventScroll:true});
  };
  render();
}
