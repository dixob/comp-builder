// Shared interval and timezone rules. Instants are UTC milliseconds; end is exclusive.
export const HALF_HOUR = 30 * 60 * 1000;
export const DAY = 24 * 60 * 60 * 1000;
export const ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Europe/London', 'UTC'];
const formatters = new Map();
export function parts(instant, zone) {
  if (!formatters.has(zone)) formatters.set(zone, new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }));
  return Object.fromEntries(formatters.get(zone).formatToParts(instant).filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
}
export function dateAt(instant, zone) {
  const p = parts(instant, zone); return `${p.year}-${p.month}-${p.day}`;
}
export function addDays(date, count) { return new Date(Date.parse(date + 'T12:00:00Z') + count * DAY).toISOString().slice(0, 10); }
export function weekOf(instant, zone) {
  const date = dateAt(instant, zone), day = new Date(date + 'T12:00:00Z').getUTCDay();
  return addDays(date, -(day + 6) % 7);
}
// Resolve a wall-clock time; return null for a spring-forward gap. A repeated
// fall-back wall time resolves to its first occurrence; daySlots exposes both.
export function instantAt(date, minutes, zone) {
  if (minutes === 1440) return instantAt(addDays(date, 1), 0, zone);
  const target = Date.parse(date + 'T00:00:00Z') + minutes * 60000;
  let guess = target;
  for (let i = 0; i < 4; i++) {
    const p = parts(guess, zone);
    const shown = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
    if (shown === target) break;
    guess += target - shown;
  }
  const matches = [guess - 3600000, guess, guess + 3600000].filter(t => {
    const p = parts(t, zone);
    return `${p.year}-${p.month}-${p.day}` === date && +p.hour * 60 + +p.minute === minutes;
  });
  return matches.length ? Math.min(...matches) : null;
}
export function weekBounds(week, zone) { return [instantAt(week, 0, zone), instantAt(addDays(week, 7), 0, zone)]; }
export function daySlots(date, zone, evening = false) {
  const start = instantAt(date, evening ? 20 * 60 : 0, zone), end = evening ? instantAt(date, 23 * 60, zone) : instantAt(addDays(date, 1), 0, zone);
  return Array.from({ length: (end - start) / HALF_HOUR }, (_, i) => start + i * HALF_HOUR);
}
export function mergeIntervals(intervals) {
  const result = [];
  for (const [start, end] of intervals.map(x => [...x]).sort((a,b) => a[0] - b[0])) {
    if (start >= end) continue;
    const last = result.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else result.push([start, end]);
  }
  return result;
}
export function clipIntervals(intervals, start, end) {
  return mergeIntervals(intervals.filter(x => x[0] < end && x[1] > start).map(x => [Math.max(start, x[0]), Math.min(end, x[1])]));
}
export function replaceRange(intervals, start, end, replacement) {
  const outside = intervals.flatMap(([s,e]) => e <= start || s >= end ? [[s,e]] : [s < start ? [s,start] : null, e > end ? [end,e] : null].filter(Boolean));
  return mergeIntervals([...outside, ...replacement]);
}
export function covers(intervals, start, end) { return intervals.some(([s,e]) => s <= start && e >= end); }
export function responseState(record, start, end) {
  if (!record || !covers(record.responses || [], start, end))
    return clipIntervals(record?.responses || [], start, end).length ? 'partial' : 'unknown';
  return clipIntervals(record.intervals || [], start, end).length ? 'available' : 'unavailable';
}
export function copyWeek(intervals, previousWeek, zone) {
  const [start,end] = weekBounds(previousWeek, zone), copied = [];
  for (const [s,e] of clipIntervals(intervals, start, end)) for (let t = s; t < e; t += HALF_HOUR) {
    const p = parts(t, zone), next = instantAt(addDays(dateAt(t, zone), 7), +p.hour * 60 + +p.minute, zone);
    if (next !== null) copied.push([next, next + HALF_HOUR]);
  }
  return mergeIntervals(copied);
}
export function bestWindows(records, roster, start, end, duration, minimum, now = Date.now()) {
  const candidates = [];
  for (let t = start + Math.max(0,Math.ceil((now-start)/HALF_HOUR))*HALF_HOUR; t + duration <= end; t += HALF_HOUR) {
    const players = roster.filter(id => covers(records[id]?.intervals || [], t, t + duration));
    if (players.length >= Math.min(2, minimum)) candidates.push({ start: t, end: t + duration, players });
  }
  candidates.sort((a,b) => b.players.length - a.players.length || a.start - b.start);
  const enough = candidates.some(x => x.players.length >= minimum), results = [];
  for (const x of candidates) {
    if (enough && x.players.length < minimum) continue;
    if (!results.some(y => x.start < y.end && x.end > y.start)) results.push(x);
    if (results.length === 3) break;
  }
  return { enough, results };
}
