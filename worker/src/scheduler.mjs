import { DAY, HALF_HOUR, mergeIntervals, clipIntervals, replaceRange, instantAt, dateAt } from '../../static/scheduler-core.mjs';

const headers = { 'content-type':'application/json', 'cache-control':'no-store', 'Access-Control-Allow-Origin':'*' };
const json = (body, status=200) => new Response(JSON.stringify(body), { status, headers });
const empty = () => ({ version:0, intervals:[], unavailable:[], responses:[], updatedAt:null });
// Quarter-hour UTC offsets (for example Kathmandu) still have local half hours.
const validInstant = x => Number.isSafeInteger(x) && x % (HALF_HOUR/2) === 0;

// A separate durable object keeps scheduling independent of Riot refresh jobs.
// Name selection is intentionally a trusted-group identity picker, not login.
export class ScheduleHub {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; this.tail = Promise.resolve(); }
  async roster() {
    if (this.rosterCache && Date.now() - this.rosterAt < 300000) return this.rosterCache;
    const data = await this.env.KV.get('data', 'json');
    let ids = data?.players?.players?.map(p => p.riotId);
    if (!ids?.length) {
      const state = await this.env.KV.get('state', 'json');
      ids = state?.config?.riotIds?.map(p => p.riotId);
    }
    if (!ids?.length || ids.some(id => typeof id !== 'string')) throw new Error('Player roster is not available yet.');
    this.rosterCache = [...new Set(ids)]; this.rosterAt = Date.now(); return this.rosterCache;
  }
  fetch(req) {
    const work = this.tail.then(() => this.handle(req));
    this.tail = work.catch(() => {}); return work;
  }
  async handle(req) {
    try {
      if (!['GET','POST'].includes(req.method)) return json({error:'Method not allowed.'},405);
      const roster = await this.roster();
      if (req.method === 'GET') {
        const entries = await this.ctx.storage.list({prefix:'player:'});
        const records = Object.fromEntries(roster.map(id => [id, this.publicRecord(entries.get('player:'+id))]));
        return json({roster, records, serverTime:Date.now()});
      }
      if (!req.headers.get('content-type')?.startsWith('application/json')) return json({error:'JSON body required.'},415);
      const raw = await req.text();
      if (new TextEncoder().encode(raw).length > 32000) return json({error:'Availability request is too large.'},413);
      let body; try { body = JSON.parse(raw); } catch { return json({error:'Invalid JSON.'},400); }
      const {playerId, version, requestId, start, end, intervals, unavailable, answered, timezone} = body || {};
      const now = Date.now();
      if (!roster.includes(playerId)) return json({error:'Choose a player from the current roster.'},400);
      if (!Number.isSafeInteger(version) || version < 0 || typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId))
        return json({error:'Invalid availability revision.'},400);
      if (!validInstant(start) || !validInstant(end) || end-start < 6*DAY || end-start > 8*DAY || start < now-42*DAY || end > now+98*DAY)
        return json({error:'Choose a week within the next 12 weeks or the last four weeks.'},400);
      if (typeof answered !== 'boolean' || !Array.isArray(intervals) || intervals.length>400 || (!answered && intervals.length))
        return json({error:'Invalid weekly response.'},400);
      if (unavailable !== undefined && (!Array.isArray(unavailable) || unavailable.length>400 || (!answered && unavailable.length)))
        return json({error:'Invalid unavailable dates.'},400);
      const selections=[...intervals,...(unavailable||[])];
      if (selections.some(x => !Array.isArray(x) || x.length!==2 || !validInstant(x[0]) || !validInstant(x[1]) || x[0]>=x[1] || x[0]<start || x[1]>end))
        return json({error:'Times must be half-hour intervals within the selected week.'},400);
      try { new Intl.DateTimeFormat('en',{timeZone:timezone}).format(); if(typeof timezone!=='string')throw new Error(); }
      catch { return json({error:'Choose a valid time zone.'},400); }
      if(selections.some(([s,e])=>s!==instantAt(dateAt(s,'America/New_York'),20*60,'America/New_York')||e!==s+6*HALF_HOUR))
        return json({error:'Choose the full 8–11 PM Eastern slot.'},400);
      if((unavailable||[]).some(([s,e])=>intervals.some(([a,b])=>s<b&&e>a)))
        return json({error:'A day cannot be both available and unavailable.'},400);
      // The durable object serializes requests. A transaction makes the revision
      // check, interval replacement and idempotency record one durable operation.
      return await this.ctx.storage.transaction(async storage => {
        const key = 'player:'+playerId, record = await storage.get(key) || empty();
        const signature = JSON.stringify([start,end,mergeIntervals(intervals),answered,timezone,...(unavailable===undefined?[]:[mergeIntervals(unavailable)])]);
        const prior = (record.requests || []).find(r => r.id===requestId);
        if (prior) return prior.signature===signature ? json({record:this.publicRecord(record),replayed:true}) : json({error:'Request ID already used.'},400);
        if (record.version !== version) return json({error:'This player was updated on another device.',record:this.publicRecord(record)},409);
        const earliest=Math.floor((now-42*DAY)/HALF_HOUR)*HALF_HOUR, latest=Math.ceil((now+98*DAY)/HALF_HOUR)*HALF_HOUR;
        // Older clients omit unavailable: preserve explicit negatives except dates they mark available.
        const negatives=unavailable===undefined
          ? intervals.reduce((all,[s,e])=>replaceRange(all,s,e,[]),record.unavailable||[])
          : replaceRange(record.unavailable||[],start,end,mergeIntervals(unavailable));
        const next = {version:record.version+1,
          intervals:clipIntervals(replaceRange(record.intervals,start,end,mergeIntervals(intervals)),earliest,latest),
          unavailable:clipIntervals(negatives,earliest,latest),
          responses:clipIntervals(replaceRange(record.responses,start,end,answered?[[start,end]]:[]),earliest,latest),
          updatedAt:new Date(now).toISOString(), timezone,
          requests:[...(record.requests||[]),{id:requestId,signature}].slice(-12)};
        if (next.intervals.length>1600) return json({error:'Too many separate availability periods.'},400);
        await storage.put(key,next);
        return json({record:this.publicRecord(next)});
      });
    } catch { return json({error:'Shared availability is temporarily unavailable. Please retry.'},503); }
  }
  publicRecord(record) {
    const r=record||empty();
    return {version:r.version,intervals:r.intervals,unavailable:r.unavailable||[],responses:r.responses,updatedAt:r.updatedAt,timezone:r.timezone};
  }
}
