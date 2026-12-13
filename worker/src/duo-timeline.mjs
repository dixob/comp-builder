// Timeline participant IDs are local to one game. Join through PUUID, never
// roster, scoreboard or response array order. Keep only the two pair summaries.
export function summarizeTimeline(match, timeline, roster) {
  const frames = timeline?.info?.frames;
  if (timeline?.metadata?.matchId !== match.metadata.matchId || !Array.isArray(frames) ||
      !frames.length || frames.some(f => !Array.isArray(f.events))) return null;
  const ids = new Map(timeline.info.participants?.map(p => [p.puuid,p.participantId]));
  const tracked = new Set(roster.flatMap(p => p.puuids || [p.puuid]));
  const players = match.info.participants.map(p => ({
    id:ids.get(p.puuid), team:p.teamId, role:p.teamPosition, tracked:tracked.has(p.puuid)
  }));
  if (players.length !== 10 || new Set(players.map(p=>p.id)).size !== 10 ||
      players.some(p => !Number.isInteger(p.id) || p.id < 1 || p.id > 10)) return null;
  const team = [100,200].find(t => players.filter(p => p.team===t && p.tracked).length===5);
  if (!team) return null;
  const own = new Set(players.filter(p=>p.team===team).map(p=>p.id));
  const events = frames.flatMap(f=>f.events);
  const kills = events.filter(e=>e.type==='CHAMPION_KILL' && own.has(e.killerId));
  const objectives = events.filter(e=>e.type==='ELITE_MONSTER_KILL' &&
    ['DRAGON','RIFTHERALD','BARON_NASHOR','HORDE'].includes(e.monsterType) && own.has(e.killerId));
  // Riot minute frames can drift a few seconds. Never substitute an earlier
  // minute or the final snapshot of a game that ended before 15:00.
  const frame = frames.find(f => f.timestamp >= 900000 && f.timestamp < 915000);
  const result = {};
  for (const [first,second] of [['BOTTOM','UTILITY'],['MIDDLE','JUNGLE']]) {
    const pair = players.filter(p => p.role===first || p.role===second);
    const us = pair.filter(p=>p.team===team), them = pair.filter(p=>p.team!==team);
    if (![us,them].every(side=>side.length===2 && side[0].role!==side[1].role)) continue;
    const involved = (e,p) => e.killerId===p.id || e.assistingParticipantIds?.includes(p.id);
    const delta = key => {
      const value = p => frame?.participantFrames?.[p.id]?.[key];
      if (!pair.every(p=>Number.isFinite(value(p)))) return null;
      return value(us[0])+value(us[1])-value(them[0])-value(them[1]);
    };
    result[first] = {
      gold:delta('totalGold'), xp:delta('xp'),
      joint:kills.length ? kills.filter(e=>us.every(p=>involved(e,p))).length / kills.length : null,
      objectives:objectives.length ? objectives.filter(e=>us.some(p=>involved(e,p))).length / objectives.length : null
    };
  }
  return Object.keys(result).length ? result : null;
}
