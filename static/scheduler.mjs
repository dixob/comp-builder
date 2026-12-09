import { HALF_HOUR, DAY, dateAt, addDays, weekOf, weekBounds, daySlots, mergeIntervals,
  clipIntervals, replaceRange, covers } from './scheduler-core.mjs';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = { get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key,value) { try { localStorage.setItem(key,value); } catch {} }, remove(key) { try { localStorage.removeItem(key); } catch {} } };
const blank = () => ({version:0, intervals:[], responses:[], updatedAt:null});
const option = (value,label,current) => `<option value="${esc(value)}" ${String(value)===String(current)?'selected':''}>${esc(label)}</option>`;
const shortName = id => id.split('#')[0];
let controller;
export function mountScheduler(element, options) {
  controller ||= new Scheduler(options);
  controller.mount(element, options);
}
export function unmountScheduler() { controller?.unmount(); }

export class Scheduler {
  constructor({roster, url}) {
    this.zone = 'America/New_York';
    this.week = weekOf(Date.now(),this.zone); this.period=this.week; this.who=store.get('schedulePlayer')||'';
    this.roster=roster; this.url=url; this.records={}; this.ready=false; this.loading=false;
    this.mode='group'; this.view='week'; this.month=dateAt(Date.now(),this.zone).slice(0,7)+'-01';
    this.status='Loading shared availability…'; this.error=''; this.detail=''; this.form=null;
    this.draft=null; this.dirty=false; this.generation=0; this.saving=false; this.conflict=null;
    this.flight=null; this.undo=null;
    window.addEventListener('beforeunload', e => { if(this.dirty||this.saving) {e.preventDefault();e.returnValue='';} });
    window.addEventListener('online', () => { if(this.dirty&&!this.conflict)this.save(); else if(this.element?.isConnected)this.load(); });
    document.addEventListener('visibilitychange', () => { if(!document.hidden&&this.element?.isConnected)this.load(); });
  }
  mount(element,{roster,url}) {
    clearInterval(this.poll); this.element=element; this.url=url;
    if(!this.ready)this.roster=roster;
    this.render(); this.load();
    this.poll=setInterval(()=>{if(!document.hidden)this.load();},10000);
  }
  unmount() { clearInterval(this.poll); this.element=null; }
  bounds() {return weekBounds(this.week,this.zone);}
  record() {return this.records[this.who]||blank();}
  resetDraft() {
    const [start,end]=this.bounds(), r=this.record();
    this.draft={intervals:clipIntervals(r.intervals,start,end),answered:covers(r.responses,start,end),version:r.version};
    this.undo=null; this.form=null; this.detail=''; this.highlight=null; this.availablePlayers=[];
  }
  async request(options={}) {
    const abort=new AbortController(), timeout=setTimeout(()=>abort.abort(),12000);
    try {const response=await fetch(this.url+'/schedule',{...options,signal:abort.signal,cache:'no-store'});
      const data=await response.json(); return {ok:response.ok,status:response.status,data};
    } finally {clearTimeout(timeout);}
  }
  async load() {
    if(this.loading||this.dirty||this.saving)return;
    this.loading=true;
    try {
      const r=await this.request();
      if(!r.ok||!Array.isArray(r.data.roster)||!r.data.records)throw new Error(r.data.error||'Could not load shared availability.');
      // A user can begin editing while a refresh is in flight.
      if(this.dirty||this.saving)return;
      const first=!this.ready, old=JSON.stringify(this.records), oldVersion=this.record().version;
      this.roster=r.data.roster;
      for(const id of this.roster) if((r.data.records[id]?.version||0)>=(this.records[id]?.version||0))this.records[id]=r.data.records[id]||blank();
      if(!this.roster.includes(this.who))this.who='';
      this.ready=true; this.error=''; this.status='';
      if(first||oldVersion!==this.record().version) {
        const openForm=this.form,selectedDay=this.highlight;this.resetDraft();this.form=openForm;this.highlight=selectedDay;
      }
      if(first){this.recover();if(this.mode==='group')this.selectDefaultDay();}
      if(first||old!==JSON.stringify(this.records)||this.loadFailed){
        if(this.mode==='group'&&this.highlight)this.showDetail(this.highlight.start,this.highlight.end);
        this.render();this.loadFailed=false;
      }
    } catch(e) {this.loadFailed=true;this.error=this.ready?'Could not refresh. Showing the last shared version.':'Could not load shared availability. Please retry.';this.render();}
    finally {this.loading=false;}
  }
  recover() {
    let pending;try{pending=JSON.parse(store.get('scheduleDraftFullEveningV2'));}catch{return;}
    if(!pending||!this.roster.includes(pending.who)||!/^\d{4}-\d{2}-\d{2}$/.test(pending.week)||!Array.isArray(pending.intervals)||Date.now()-pending.at>28*DAY)return;
    try {
      const [start,end]=weekBounds(pending.week,pending.zone);
      if(!pending.intervals.every(x=>Array.isArray(x)&&x.length===2&&x.every(Number.isSafeInteger)&&x[0]>=start&&x[1]<=end&&x[0]<x[1]))return;
      this.who=pending.who;this.week=pending.week;this.period=pending.week;this.zone=pending.zone;
      this.draft={intervals:pending.intervals,answered:pending.answered,version:pending.version};
      this.dirty=true;this.generation++;this.status='Recovered unsaved changes. Choose Retry to share them.';
      this.error='Your recovered changes are not shared yet.';
    } catch {}
  }
  backup() {store.set('scheduleDraftFullEveningV2',JSON.stringify({who:this.who,week:this.week,zone:this.zone,...this.draft,at:Date.now()}));}
  edit(intervals, answered=true, snapshot=true) {
    if(!this.ready||!this.who||this.conflict)return;
    if(snapshot)this.undo=structuredClone(this.draft);
    this.draft.intervals=mergeIntervals(intervals);this.draft.answered=answered;
    this.dirty=true;this.generation++;this.status='Saving…';this.error='';this.detail='';this.highlight=null;
    this.backup();this.render();clearTimeout(this.saveTimer);this.saveTimer=setTimeout(()=>this.save(),450);
  }
  async save() {
    if(!this.dirty||this.saving||this.conflict||!this.who)return;
    clearTimeout(this.saveTimer);this.saving=true;this.status='Saving…';this.error='';
    if(!this.flight) {
      const [start,end]=this.bounds();
      this.flight={generation:this.generation,payload:{playerId:this.who,version:this.draft.version,requestId:crypto.randomUUID(),
        start,end,intervals:structuredClone(this.draft.intervals),answered:this.draft.answered,timezone:this.zone}};
    }
    this.render();
    try {
      const result=await this.request({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(this.flight.payload)});
      if(result.status===409) {this.conflict=result.data.record;this.status='Changes on another device';this.error='This player’s availability changed elsewhere. Choose which version to keep.';return;}
      if(!result.ok)throw new Error(result.data.error||'Could not save.');
      if(result.data.replayed&&result.data.record.version>this.flight.payload.version+1) {
        this.conflict=result.data.record;this.status='Changes on another device';
        this.error='Your earlier save arrived, then another device changed it. Choose which version to keep.';return;
      }
      this.records[this.who]=result.data.record;
      this.draft.version=result.data.record.version;
      if(this.generation===this.flight.generation){this.dirty=false;store.remove('scheduleDraftFullEveningV2');this.status='Saved';
        if(this.zone!=='America/New_York'){this.zone='America/New_York';this.week=weekOf(Date.now(),this.zone);this.period=this.week;this.month=dateAt(Date.now(),this.zone).slice(0,7)+'-01';this.resetDraft();}
      }
      else this.backup();
      this.flight=null;
    } catch {this.error='Not saved. Your changes are kept on this device. Retry when you’re connected.';this.status='Not saved';}
    finally {
      this.saving=false;this.render();
      if(this.dirty&&!this.error&&!this.conflict)this.saveTimer=setTimeout(()=>this.save(),100);
    }
  }
  displayedRecords() {
    if(!this.who||!this.draft||!this.dirty)return this.records;
    const r=this.record(),[start,end]=this.bounds();
    return {...this.records,[this.who]:{...r,intervals:replaceRange(r.intervals,start,end,this.draft.intervals),
      responses:replaceRange(r.responses,start,end,this.draft.answered?[[start,end]]:[])}};
  }
  zoneLabel() {return this.zone==='America/New_York'?'Eastern (ET)':this.zone.replaceAll('_',' ');}
  labelTime(t, withZone=false) {
    return new Intl.DateTimeFormat('en-US',{timeZone:this.zone,hour:'numeric',minute:'2-digit',...(withZone?{timeZoneName:'short'}:{})}).format(t);
  }
  labelDay(date, full=false) {return new Intl.DateTimeFormat('en-US',{timeZone:'UTC',weekday:full?'long':'short',month:'short',day:'numeric'}).format(new Date(date+'T12:00:00Z'));}
  labelRange(start,end) {return `${this.labelTime(start)}–${this.labelTime(end)}${dateAt(start,this.zone)!==dateAt(end,this.zone)?' ('+this.labelDay(dateAt(end,this.zone))+')':''}`;}
  canEdit() {return this.ready&&!!this.who&&!this.conflict;}
  render() {
    const root=this.element;if(!root?.isConnected)return;
    const focus=document.activeElement?.closest('[data-focus]')?.dataset.focus;
    const dates=this.view==='month'?this.monthDates():Array.from({length:14},(_,i)=>addDays(this.period,i));
    const records=this.displayedRecords();
    if(this.ready&&(!this.highlight||!dates.includes(dateAt(this.highlight.start,this.zone))))this.selectDefaultDay();
    const monthView=this.view==='month', locked=this.dirty||this.saving;
    root.innerHTML=`<div class="sched"><header class="sched-title"><div><h1>When can we play?</h1><p class="dim">Pick your name, then tap the days you can play.</p></div><button class="btn ghost" data-action="share">Copy schedule link</button></header>
      <div class="sched-week"><div class="sched-row sched-navigation">
        <button class="btn ghost" data-action="previous" ${locked||!this.canNavigate(-1)?'disabled':''}>← ${monthView?'Previous month':'Previous 2 weeks'}</button>
        <strong>${monthView?esc(new Intl.DateTimeFormat('en-US',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(this.month+'T12:00:00Z'))):esc(this.labelDay(this.period))+' – '+esc(this.labelDay(addDays(this.period,13)))}</strong>
        <button class="btn ghost" data-action="next" ${locked||!this.canNavigate(1)?'disabled':''}>${monthView?'Next month':'Next 2 weeks'} →</button>
        <button class="btn ghost" data-action="today" ${locked?'disabled':''}>${monthView?'This month':'Current 2 weeks'}</button>
        <div class="tabs" role="group" aria-label="Calendar view"><button data-view="week" aria-pressed="${!monthView}" class="${!monthView?'active':''}" ${locked?'disabled':''}>2 weeks</button><button data-view="month" aria-pressed="${monthView}" class="${monthView?'active':''}" ${locked?'disabled':''}>Month calendar</button></div>
      </div><span class="hint">Times in ${esc(this.zoneLabel())}</span></div>
      <div class="sched-identity"><label><span>${this.who?'Editing as':'I am'}</span><select data-control="who" data-focus="who" ${locked||!this.ready?'disabled':''}>${option('','Pick your name',this.who)}${this.roster.map(id=>option(id,id,this.who)).join('')}</select></label><span class="sched-status" role="status" aria-live="polite">${esc(this.status)}</span></div>
      ${this.error?`<div class="sched-error" role="alert">${esc(this.error)} ${this.conflict?'<button class="btn" data-action="reload">Use shared version</button><button class="btn" data-action="overwrite">Keep my changes</button>':`<button class="btn" data-action="retry" ${this.saving?'disabled':''}>Retry</button>`}</div>`:''}
      <div class="sched-layout ${monthView?'sched-month-layout':''}"><section class="sched-editor" aria-label="Availability calendar"><div class="sched-toolbar"><div class="tabs" role="group" aria-label="Availability view"><button data-mode="mine" data-focus="mine" aria-pressed="${this.mode==='mine'}" class="${this.mode==='mine'?'active':''}">My availability</button><button data-mode="group" data-focus="group" aria-pressed="${this.mode==='group'}" class="${this.mode==='group'?'active':''}">Group overlap</button></div><span class="hint">8–11 PM ${esc(this.zoneLabel())}</span></div>
      <p class="hint">${this.who?'Tap a day to toggle your availability.':'Pick your name to mark availability.'}</p>

      <div class="sched-calendar ${monthView?'sched-month':''}" role="group" aria-label="${monthView?'Monthly':'Two-week'} evening availability">${monthView?['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d=>`<span class="sched-weekday">${d}</span>`).join(''):''}${this.calendarHTML(dates,records)}</div>
      ${this.mode==='group'?this.playersHTML():''}
      ${this.mode==='mine'?`<div class="sched-actions"><button class="btn ghost" data-action="undo" ${this.undo&&this.canEdit()?'':'disabled'}>Undo</button></div>`:''}

      ${this.mode==='mine'?`<p class="sched-legend">8–11 PM ${esc(this.zoneLabel())}. Changes save automatically.</p>`:''}
      <p class="sched-detail" role="status" aria-live="polite">${esc(this.detail)}</p>
      </section><aside class="sched-aside">${this.dateStatusHTML(records)}</aside></div></div>`;
    this.bind();
    if(focus)root.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus({preventScroll:true});
  }
  monthDates() {
    const first=this.month, day=(new Date(first+'T12:00:00Z').getUTCDay()+6)%7;
    const last=addDays(this.shiftMonth(1),-1), count=Number(last.slice(-2));
    return Array.from({length:Math.ceil((day+count)/7)*7},(_,i)=>addDays(first,i-day));
  }
  shiftMonth(delta) {
    const date=new Date(this.month+'T12:00:00Z');date.setUTCMonth(date.getUTCMonth()+delta);
    return date.toISOString().slice(0,10);
  }
  canNavigate(delta) {
    const target=this.view==='month'?this.shiftMonth(delta):addDays(this.period,delta*14);
    const today=dateAt(Date.now(),this.zone);
    return this.view==='month'?target.slice(0,7)>=addDays(today,-21).slice(0,7)&&target.slice(0,7)<=addDays(today,77).slice(0,7):target>=addDays(today,-28)&&target<=addDays(today,77);
  }
  dateEditable(date) {
    const [start,end]=weekBounds(weekOf(this.eveningBounds(date)[0],this.zone),this.zone);
    return this.canEdit()&&end<=Date.now()+98*DAY&&start>=Date.now()-42*DAY&&
      (!(this.dirty||this.saving)||(date>=this.week&&date<addDays(this.week,7)));
  }
  dateStatusHTML(records=this.displayedRecords()) {
    if(!this.highlight)return '';
    const {start,end}=this.highlight,available=this.roster.filter(id=>covers(records[id]?.intervals||[],start,end));
    return `<section class="sched-responses" aria-label="Player availability for selected date" aria-live="polite"><h2>${esc(this.labelDay(dateAt(start,this.zone),true))}</h2><p class="hint">${available.length} available · 8–11 PM ET</p>${this.roster.map(id=>{
      const free=available.includes(id);
      return `<div class="sched-person"><span>${esc(shortName(id))}${id===this.who?' · you':''}</span><span class="${free?'sched-responded':'sched-pending'}">${free?'✓ Available':'Not marked'}</span></div>`;
    }).join('')}</section>`;
  }
  playersHTML() {
    if(!this.highlight)return '<p class="hint sched-player-prompt">Select a day to see available players.</p>';
    const players=this.availablePlayers||[];
    return `<section class="sched-available" aria-label="Available players" aria-live="polite"><h2>${esc(this.labelDay(dateAt(this.highlight.start,this.zone)))}</h2>${players.length?`<ul>${players.map(p=>`<li><span>${esc(shortName(p.id))}</span></li>`).join('')}</ul>`:'<p class="hint">No players available yet.</p>'}</section>`;
  }
  eveningBounds(date) {
    const slots=daySlots(date,this.zone,true);
    return [slots[0],slots.at(-1)+HALF_HOUR];
  }
  calendarHTML(dates,records) {
    return dates.map((date,index)=>{
      const [start,end]=this.eveningBounds(date),group=this.mode==='group';
      const own=date>=this.week&&date<addDays(this.week,7)?this.draft?.intervals||[]:records[this.who]?.intervals||[];
      const selected=covers(own,start,end),groupEditing=group&&!!this.who;
      const people=this.roster.filter(id=>covers(records[id]?.intervals||[],start,end));
      const past=end<=Date.now(),highlight=this.highlight&&this.highlight.start<end&&this.highlight.end>start;
      const outside=this.view==='month'&&date.slice(0,7)!==this.month.slice(0,7);
      const state=selected?'✓ Available':past?'Past':'Tap to add';
      return `${this.view!=='month'&&index%7===0?`<div class="sched-week-label">${esc(this.labelDay(date))} – ${esc(this.labelDay(addDays(date,6)))}</div>`:''}<button type="button" class="sched-day ${group?'sched-heat':selected?'sched-selected':''} ${highlight?'sched-highlight':''} ${people.length>=5?'sched-ready':''} ${outside?'sched-outside':''}"
        ${group?`data-group-day="${date}" ${groupEditing?`aria-pressed="${selected}"`:''}`:`data-toggle-day="${date}" aria-pressed="${selected}"`}
        data-focus="day-${date}" style="--heat:${Math.round(people.length/Math.max(this.roster.length,1)*60)}%"
        aria-label="${esc(this.labelDay(date,true))}, 8–11 PM ${esc(this.zoneLabel())}: ${group?people.length+' available all evening'+(groupEditing?selected?'; you are available; tap to turn off':'; tap to mark yourself available':''):selected?'available; tap to turn off':past?'past':!this.who?'pick your name first':'tap to mark available'}"
        ${(!group||groupEditing)&&(!this.dateEditable(date)||past)?'disabled':''}>
        ${this.view==='month'?'':`<span>${esc(this.labelDay(date).split(',')[0])}</span>`}<strong>${Number(date.slice(-2))}</strong>
        <span class="sched-block-state">${group?people.length+' free':this.view==='month'?(selected?'✓':past?'·':'+'):state}</span>
        ${!group?`<span class="sched-count">${people.length} free</span>`:''}
        ${groupEditing&&selected?'<small class="sched-own-state">✓ You</small>':''}
      </button>`;
    }).join('');
  }
  toggleDay(date) {
    if(!this.canEdit())return;
    const [start,end]=this.eveningBounds(date);
    if(end<=Date.now()||!this.dateEditable(date))return;
    const week=weekOf(start,this.zone);
    if(week!==this.week){this.week=week;this.resetDraft();}
    const selected=covers(this.draft.intervals,start,end);
    this.edit(replaceRange(this.draft.intervals,start,end,selected?[]:[[start,end]]));
    this.highlight={start,end};this.showDetail(start,end);this.render();
  }
  bind() {
    const root=this.element;
    root.querySelectorAll('[data-control]').forEach(el=>el.addEventListener('change',()=>{
      const c=el.dataset.control;
      if(c==='who'){this.who=el.value;store.set('schedulePlayer',this.who);this.resetDraft();}
      else this[c]=+el.value;
      this.render();
    }));
    root.querySelectorAll('[data-view]').forEach(b=>b.addEventListener('click',()=>{
      if(this.dirty||this.saving)return;
      this.view=b.dataset.view;if(this.view==='month')this.month=(this.period===weekOf(Date.now(),this.zone)?dateAt(Date.now(),this.zone):this.period).slice(0,7)+'-01';else this.period=this.week;
      this.form=null;this.render();
    }));
    root.querySelectorAll('[data-mode]').forEach(b=>b.addEventListener('click',()=>{this.mode=b.dataset.mode;this.form=null;
      if(this.mode==='group'&&!this.highlight)this.selectDefaultDay();
      this.render();}));
    root.querySelectorAll('[data-toggle-day]').forEach(b=>b.addEventListener('click',()=>this.toggleDay(b.dataset.toggleDay)));
    root.querySelectorAll('[data-group-day]').forEach(b=>b.addEventListener('click',()=>this.selectGroupDay(b.dataset.groupDay)));
    root.querySelectorAll('[data-action]').forEach(b=>b.addEventListener('click',()=>this.action(b.dataset.action)));
  }
  selectGroupDay(date) {
    const [start,end]=this.eveningBounds(date);
    if(this.who)this.toggleDay(date);
    this.highlight={start,end};this.showDetail(start,end);this.render();
  }
  selectDefaultDay() {
    const today=dateAt(Date.now(),this.zone);
    const date=this.view==='month'?(today.slice(0,7)===this.month.slice(0,7)?today:this.month):
      (today>=this.period&&today<addDays(this.period,14)?today:this.period);
    const [start,end]=this.eveningBounds(date);this.highlight={start,end};this.showDetail(start,end);
  }
  showDetail(start,end) {
    const records=this.displayedRecords();this.availablePlayers=[];this.detail='';
    for(const id of this.roster) {
      const intervals=clipIntervals(records[id]?.intervals||[],start,end);
      if(covers(intervals,start,end))this.availablePlayers.push({id});
    }
  }
  async action(action) {
    if(action==='retry'){if(this.dirty)this.save();else this.load();return;}
    if(action==='reload'){this.records[this.who]=this.conflict;this.conflict=null;this.flight=null;this.dirty=false;store.remove('scheduleDraftFullEveningV2');this.resetDraft();this.error='';this.status='Loaded shared version';this.render();return;}
    if(action==='overwrite'){this.draft.version=this.conflict.version;this.conflict=null;this.flight=null;this.save();return;}
    if(action==='share') {
      const url=new URL(location.href);url.searchParams.set('page','schedule');
      try{await navigator.clipboard.writeText(url.href);this.status='Schedule link copied';}catch{this.detail='Schedule link: '+url.href;}
      this.render();return;
    }
    if(['previous','next','today'].includes(action)) {
      if(this.dirty||this.saving)return;
      const delta=action==='next'?1:-1;if(action!=='today'&&!this.canNavigate(delta))return;
      if(this.view==='month'){this.month=action==='today'?dateAt(Date.now(),this.zone).slice(0,7)+'-01':this.shiftMonth(delta);this.week=weekOf(this.eveningBounds(this.month)[0],this.zone);}
      else {this.period=action==='today'?weekOf(Date.now(),this.zone):addDays(this.period,delta*14);this.week=this.period;}
      this.resetDraft();this.render();return;
    }
    if(action==='close'){this.form=null;this.render();return;}
    if(!this.canEdit())return;
    if(action==='undo'&&this.undo){const previous=this.undo;this.undo=null;this.edit(previous.intervals,previous.answered,false);}

  }
}
