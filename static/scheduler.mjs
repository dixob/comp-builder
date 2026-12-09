import { HALF_HOUR, DAY, ZONES, parts, dateAt, addDays, weekOf, weekBounds, daySlots, mergeIntervals,
  clipIntervals, replaceRange, covers, responseState, copyWeek, bestWindows } from './scheduler-core.mjs';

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
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.zone = store.get('scheduleZone') || detected || 'America/New_York';
    try { parts(Date.now(),this.zone); } catch { this.zone='America/New_York'; }
    this.week = weekOf(Date.now(),this.zone); this.who=store.get('schedulePlayer')||'';
    this.roster=roster; this.url=url; this.records={}; this.ready=false; this.loading=false;
    this.mode='mine'; this.evening=true; this.duration=4; this.minimum=Math.min(5,roster.length);
    this.status='Loading shared availability…'; this.error=''; this.detail=''; this.form=null;
    this.draft=null; this.dirty=false; this.generation=0; this.saving=false; this.conflict=null;
    this.flight=null; this.undo=null; this.drag=null; this.results=[];
    window.addEventListener('beforeunload', e => { if(this.dirty||this.saving) {e.preventDefault();e.returnValue='';} });
    window.addEventListener('online', () => { if(this.dirty&&!this.conflict)this.save(); else if(this.element?.isConnected)this.load(); });
    document.addEventListener('visibilitychange', () => { if(!document.hidden&&this.element?.isConnected)this.load(); });
    window.addEventListener('pointerup',()=>this.finishDrag());
    window.addEventListener('pointercancel',()=>this.cancelDrag());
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
    this.undo=null; this.form=null; this.detail=''; this.highlight=null;
  }
  async request(options={}) {
    const abort=new AbortController(), timeout=setTimeout(()=>abort.abort(),12000);
    try {const response=await fetch(this.url+'/schedule',{...options,signal:abort.signal,cache:'no-store'});
      const data=await response.json(); return {ok:response.ok,status:response.status,data};
    } finally {clearTimeout(timeout);}
  }
  async load() {
    if(this.loading||this.dirty||this.saving||this.drag)return;
    this.loading=true;
    try {
      const r=await this.request();
      if(!r.ok||!Array.isArray(r.data.roster)||!r.data.records)throw new Error(r.data.error||'Could not load shared availability.');
      // A user can begin editing while a refresh is in flight.
      if(this.dirty||this.saving)return;
      const first=!this.ready, old=JSON.stringify(this.records), oldVersion=this.record().version;
      this.roster=r.data.roster; this.minimum=Math.min(this.minimum,this.roster.length);
      for(const id of this.roster) if((r.data.records[id]?.version||0)>=(this.records[id]?.version||0))this.records[id]=r.data.records[id]||blank();
      if(!this.roster.includes(this.who))this.who='';
      this.ready=true; this.error=''; this.status='Shared with the group · updates every 10 seconds';
      if(first||oldVersion!==this.record().version) {
        const openForm=this.form;this.resetDraft();this.form=openForm;
      }
      if(first)this.recover();
      if(first||old!==JSON.stringify(this.records)||this.loadFailed){this.render();this.loadFailed=false;}
    } catch(e) {this.loadFailed=true;this.error=this.ready?'Could not refresh. Showing the last shared version.':'Could not load shared availability. Please retry.';this.render();}
    finally {this.loading=false;}
  }
  recover() {
    let pending;try{pending=JSON.parse(store.get('scheduleDraftV1'));}catch{return;}
    if(!pending||!this.roster.includes(pending.who)||!/^\d{4}-\d{2}-\d{2}$/.test(pending.week)||!Array.isArray(pending.intervals)||Date.now()-pending.at>28*DAY)return;
    try {
      const [start,end]=weekBounds(pending.week,pending.zone);
      if(!pending.intervals.every(x=>Array.isArray(x)&&x.length===2&&x.every(Number.isSafeInteger)&&x[0]>=start&&x[1]<=end&&x[0]<x[1]))return;
      this.who=pending.who;this.week=pending.week;this.zone=pending.zone;
      this.draft={intervals:pending.intervals,answered:pending.answered,version:pending.version};
      this.dirty=true;this.generation++;this.status='Recovered unsaved changes. Choose Retry to share them.';
      this.error='Your recovered changes are not shared yet.';
    } catch {}
  }
  backup() {store.set('scheduleDraftV1',JSON.stringify({who:this.who,week:this.week,zone:this.zone,...this.draft,at:Date.now()}));}
  edit(intervals, answered=true, snapshot=true) {
    if(!this.ready||!this.who||this.conflict)return;
    if(snapshot)this.undo=structuredClone(this.draft);
    this.draft.intervals=mergeIntervals(intervals);this.draft.answered=answered;
    this.dirty=true;this.generation++;this.status='Saving…';this.error='';this.detail='';this.highlight=null;
    this.backup();this.render();clearTimeout(this.saveTimer);this.saveTimer=setTimeout(()=>this.save(),450);
  }
  async save() {
    if(!this.dirty||this.saving||this.conflict||!this.who)return;
    if(this.drag){this.saveTimer=setTimeout(()=>this.save(),100);return;}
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
      if(this.generation===this.flight.generation){this.dirty=false;store.remove('scheduleDraftV1');this.status='Saved · visible to everyone';}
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
  labelTime(t, withZone=false) {
    return new Intl.DateTimeFormat('en-US',{timeZone:this.zone,hour:'numeric',minute:'2-digit',...(withZone?{timeZoneName:'short'}:{})}).format(t);
  }
  labelDay(date, full=false) {return new Intl.DateTimeFormat('en-US',{timeZone:'UTC',weekday:full?'long':'short',month:'short',day:'numeric'}).format(new Date(date+'T12:00:00Z'));}
  labelRange(start,end) {return `${this.labelTime(start)}–${this.labelTime(end)}${dateAt(start,this.zone)!==dateAt(end,this.zone)?' ('+this.labelDay(dateAt(end,this.zone))+')':''}`;}
  canEdit() {return this.ready&&!!this.who&&!this.conflict;}
  render() {
    const root=this.element;if(!root?.isConnected||this.drag)return;
    const focus=document.activeElement?.closest('[data-focus]')?.dataset.focus;
    const calendarScroll=root.querySelector('.sched-calendar-scroll')?.scrollLeft||0;
    const form=this.form;const [start,end]=this.bounds(), dates=Array.from({length:7},(_,i)=>addDays(this.week,i));
    const clockChange=!this.evening&&dates.some(date=>daySlots(date,this.zone).length!==48);
    const records=this.displayedRecords(), states=this.roster.map(id=>responseState(records[id],start,end));
    const responded=states.filter(s=>s==='available'||s==='unavailable').length;
    const best=bestWindows(records,this.roster,start,end,this.duration*HALF_HOUR,this.minimum);this.results=best.results;
    const locked=this.dirty||this.saving, zones=[...new Set([this.zone,...ZONES])];
    root.innerHTML=`<div class="sched"><header class="sched-title"><div><h1>When can we play?</h1><p class="dim">Pick your name, then tap the days you can play.</p></div><button class="btn ghost" data-action="share">Copy schedule link</button></header>
      <div class="sched-week"><div class="sched-row"><button class="btn ghost" data-action="previous" aria-label="Previous week" ${locked||start<Date.now()-21*DAY?'disabled':''}>←</button><strong>${esc(this.labelDay(this.week))} – ${esc(this.labelDay(addDays(this.week,6)))}</strong><button class="btn ghost" data-action="next" aria-label="Next week" ${locked||end>Date.now()+77*DAY?'disabled':''}>→</button><button class="btn ghost" data-action="today" ${locked?'disabled':''}>This week</button></div><label>Times in <select data-control="zone" data-focus="zone" ${locked?'disabled':''}>${zones.map(z=>option(z,z.replaceAll('_',' '),this.zone)).join('')}</select></label></div>
      <div class="sched-identity"><label><span>${this.who?'Editing as':'I am'}</span><select data-control="who" data-focus="who" ${locked||!this.ready?'disabled':''}>${option('','Pick your name',this.who)}${this.roster.map(id=>option(id,id,this.who)).join('')}</select></label><span class="sched-status" role="status" aria-live="polite">${esc(this.status)}</span></div>
      ${this.error?`<div class="sched-error" role="alert">${esc(this.error)} ${this.conflict?'<button class="btn" data-action="reload">Use shared version</button><button class="btn" data-action="overwrite">Keep my changes</button>':`<button class="btn" data-action="retry" ${this.saving?'disabled':''}>Retry</button>`}</div>`:''}
      <div class="sched-layout"><section class="sched-editor" aria-label="Weekly availability"><div class="sched-toolbar"><div class="tabs" role="group" aria-label="Availability view"><button data-mode="mine" data-focus="mine" aria-pressed="${this.mode==='mine'}" class="${this.mode==='mine'?'active':''}">My availability</button><button data-mode="group" data-focus="group" aria-pressed="${this.mode==='group'}" class="${this.mode==='group'?'active':''}">Group overlap</button></div><label class="sched-hours"><input type="checkbox" data-control="allhours" data-focus="allhours" ${this.evening?'':'checked'}> All hours</label></div>
      <p class="hint">${this.mode==='mine'?'Tap a date for 8–11 PM. Tap again to turn it off. Adjust individual time slots below.':'Tap a time to see who can play. Numbers show players available.'}</p>
      ${form?this.formHTML():''}
      ${clockChange?'<p class="hint">Clocks change this week. Use the day list and exact time-zone labels to add availability.</p>':`<div class="sched-calendar-scroll" tabindex="0" role="region" aria-label="Weekly availability calendar, scroll sideways on narrow screens"><div class="sched-calendar" aria-label="Weekly half-hour availability">${this.calendarHTML(dates,records)}</div></div>`}
      ${clockChange?`<div class="sched-day-list">${this.mobileHTML(dates,records)}</div>`:''}
      ${this.mode==='mine'?`<div class="sched-actions"><button class="btn" data-action="add" data-focus="add" ${this.canEdit()?'':'disabled'}>+ Add time</button><button class="btn ghost" data-action="copy" ${this.canEdit()?'':'disabled'}>Copy last week</button><button class="btn ghost" data-action="undo" ${this.undo&&this.canEdit()?'':'disabled'}>Undo</button><button class="btn ghost" data-action="unavailable" ${this.canEdit()?'':'disabled'}>Unavailable this week</button></div>`:''}
      <p class="sched-legend">${this.mode==='mine'?'✓ Available · Each slot is 30 minutes. Changes save automatically.':'Counts are available players, not confirmed attendance.'}</p>
      <p class="sched-detail" role="status" aria-live="polite">${esc(this.detail)}</p>
      </section><aside class="sched-aside"><section><h2>${best.enough?'Best times':'Closest times'}</h2><div class="sched-filters"><label>Session<select data-control="duration" data-focus="duration">${[2,3,4,6,8].map(n=>option(n,`${n/2} hour${n===2?'':'s'}`,this.duration)).join('')}</select></label><label>Players needed<select data-control="minimum" data-focus="minimum">${this.roster.map((_,i)=>i+1).filter(n=>n>=2).map(n=>option(n,n===this.roster.length?`Everyone (${n})`:n,this.minimum)).join('')}</select></label></div><p class="hint">${this.dirty?'Includes your unsaved changes.':best.enough?'Same players for the entire session.':`No ${this.minimum}-player window yet.`}</p><div class="sched-results">${this.resultsHTML()}</div></section>
      <section class="sched-responses"><h2>${responded} of ${this.roster.length} responded</h2><p class="hint">For the week shown in your time zone.</p>${this.roster.map((id,i)=>`<div class="sched-person"><span>${esc(shortName(id))}${id===this.who?' · you':''}</span><span>${{unknown:'Not answered',partial:'Partly entered',available:'✓ Added times',unavailable:'Unavailable'}[states[i]]}</span></div>`).join('')}</section></aside></div>
      <p class="hint sched-footnote">Shared with the group. Choose your own player name; name selection does not require an account. Availability is not a booking.</p></div>`;
    this.bind();
    const calendar=root.querySelector('.sched-calendar-scroll');if(calendar)calendar.scrollLeft=calendarScroll;
    if(focus)root.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus({preventScroll:true});
  }
  calendarHTML(dates,records) {
    const slots=dates.map(d=>daySlots(d,this.zone,this.evening)), length=Math.max(...slots.map(a=>a.length));
    let html='<div class="sched-time">'+(this.evening?'8–11<br>PM':'Time')+'</div>'+dates.map(d=>{
      const evening=daySlots(d,this.zone,true),start=evening[0],end=evening.at(-1)+HALF_HOUR;
      const selected=covers(this.draft?.intervals||[],start,end),partial=!selected&&clipIntervals(this.draft?.intervals||[],start,end).length>0;
      const label=this.labelDay(d).split(',')[0],number=Number(d.slice(-2));
      const content=`<span>${esc(label)}</span><strong>${number}</strong>`;
      return this.mode==='mine'?`<button type="button" class="sched-day ${selected?'sched-selected':''} ${partial?'sched-partial':''}" data-toggle-day="${d}" data-focus="day-${d}" aria-pressed="${selected}" aria-label="${esc(this.labelDay(d,true))}, 8–11 PM: ${selected?'available; tap to turn off':partial?'partly available; tap for full evening':'tap to mark available'}" ${this.canEdit()&&end>Date.now()?'':'disabled'}>${content}<span>${selected?'✓ Yes':partial?'Partial':'+ Yes'}</span></button>`:`<div class="sched-day">${content}</div>`;
    }).join('');
    for(let i=0;i<length;i++) {
      const ref=slots.find(s=>s[i]!==undefined)?.[i];
      html+=`<div class="sched-time">${i%2===0?esc(this.labelTime(ref)):''}</div>`;
      for(let day=0;day<7;day++) {
        const t=slots[day][i];if(t===undefined){html+='<div></div>';continue;}
        const selected=covers(this.draft?.intervals||[],t,t+HALF_HOUR),group=this.mode==='group';
        const people=this.roster.filter(id=>covers(records[id]?.intervals||[],t,t+HALF_HOUR));
        const past=t+HALF_HOUR<=Date.now(), highlight=this.highlight&&t>=this.highlight.start&&t<this.highlight.end;
        html+=`<button type="button" class="sched-cell ${group?'sched-heat':''} ${selected&&!group?'sched-selected':''} ${highlight?'sched-highlight':''}" data-slot="${t}" data-day="${day}" data-focus="slot-${t}" style="--heat:${Math.round(people.length/Math.max(this.roster.length,1)*60)}%" ${!group?`aria-pressed="${selected}"`:''} aria-label="${esc(this.labelDay(dates[day])+' '+this.labelTime(t,true)+' to '+this.labelTime(t+HALF_HOUR,true)+': '+(group?people.length+' players available':selected?'available':'not selected'))}" ${!group&&(!this.canEdit()||past)?'disabled':''}>${group?people.length:selected?'✓':''}</button>`;
      }
    }
    return html;
  }
  mobileHTML(dates,records) {
    if(this.mode==='group')return '<p class="hint">The best shared windows and player names are listed below.</p>';
    return dates.map(date=>{
      const [s,e]=[daySlots(date,this.zone)[0],daySlots(addDays(date,1),this.zone)[0]], periods=clipIntervals(this.draft?.intervals||[],s,e);
      return `<div class="sched-dayrow"><div><strong>${esc(this.labelDay(date,true))}</strong>${periods.length?periods.map(([a,b])=>`<div class="sched-period"><span>✓ ${esc(this.labelRange(a,b))}</span><button class="btn ghost" data-remove="${a},${b}" aria-label="Remove ${esc(this.labelDay(date)+' '+this.labelRange(a,b))}" ${this.canEdit()?'':'disabled'}>×</button></div>`).join(''):`<p class="hint">${this.draft?.answered?'No availability':'Not entered'}</p>`}</div><button class="btn ghost" data-add-day="${date}" ${this.canEdit()&&e>Date.now()?'':'disabled'}>+ Add</button></div>`;
    }).join('');
  }
  formHTML() {
    const dates=Array.from({length:7},(_,i)=>addDays(this.week,i)), slots=daySlots(this.form.date,this.zone), ends=slots.map(t=>t+HALF_HOUR);
    return `<form class="sched-form" aria-label="Add available time"><label>Day<select name="day" data-focus="form-day">${dates.map(d=>option(d,this.labelDay(d,true),this.form.date)).join('')}</select></label><label>From<select name="start" data-focus="form-start">${slots.map(t=>option(t,this.labelTime(t,true),this.form.start)).join('')}</select></label><label>Until<select name="end" data-focus="form-end">${ends.map(t=>option(t,this.labelTime(t,true)+(dateAt(t,this.zone)!==this.form.date?' · next day':''),this.form.end)).join('')}</select></label><div class="sched-form-actions"><button type="submit" class="btn">Add availability</button><button type="button" class="btn ghost" data-action="close">Cancel</button><span role="alert"></span></div></form>`;
  }
  resultsHTML() {
    if(!this.ready)return '<p class="hint">Loading shared times…</p>';
    if(!this.results.length)return '<p class="hint">No shared times yet. Add your availability to get started.</p>';
    return this.results.map((r,i)=>`<button class="sched-result" data-result="${i}"><span>${esc(this.labelDay(dateAt(r.start,this.zone),true))}</span><strong>${esc(this.labelRange(r.start,r.end))}</strong><b>${r.players.length>=this.minimum?'✓ ':''}${r.players.length} players available</b><span>${r.players.map(id=>esc(shortName(id))).join(', ')}</span></button>`).join('');
  }
  openForm(date=addDays(this.week,Math.max(0,Math.min(6,Math.floor((Date.parse(dateAt(Date.now(),this.zone))-Date.parse(this.week))/DAY))))) {
    const slots=daySlots(date,this.zone,true);
    this.form={date,start:slots[0],end:slots.at(-1)+HALF_HOUR};
    this.render();this.element.querySelector('[name="day"]')?.focus();
  }
  toggleDay(date) {
    if(!this.canEdit())return;
    const slots=daySlots(date,this.zone,true),start=slots[0],end=slots.at(-1)+HALF_HOUR;
    if(end<=Date.now())return;
    const selected=covers(this.draft.intervals,start,end);
    this.edit(replaceRange(this.draft.intervals,start,end,selected?[]:[[start,end]]));
  }
  bind() {
    const root=this.element;
    root.querySelectorAll('[data-control]').forEach(el=>el.addEventListener('change',()=>{
      const c=el.dataset.control;
      if(c==='who'){this.who=el.value;store.set('schedulePlayer',this.who);this.resetDraft();}
      else if(c==='zone'){this.zone=el.value;store.set('scheduleZone',this.zone);this.resetDraft();}
      else if(c==='allhours')this.evening=!el.checked;
      else this[c]=+el.value;
      this.render();
    }));
    root.querySelectorAll('[data-mode]').forEach(b=>b.addEventListener('click',()=>{this.mode=b.dataset.mode;this.form=null;this.render();}));
    root.querySelectorAll('[data-toggle-day]').forEach(b=>b.addEventListener('click',()=>this.toggleDay(b.dataset.toggleDay)));
    root.querySelectorAll('[data-add-day]').forEach(b=>b.addEventListener('click',()=>this.openForm(b.dataset.addDay)));
    root.querySelectorAll('[data-remove]').forEach(b=>b.addEventListener('click',()=>{const [s,e]=b.dataset.remove.split(',').map(Number);this.edit(replaceRange(this.draft.intervals,s,e,[]));}));
    root.querySelectorAll('[data-action]').forEach(b=>b.addEventListener('click',()=>this.action(b.dataset.action)));
    root.querySelectorAll('[data-result]').forEach(b=>b.addEventListener('click',()=>{
      this.highlight=this.results[+b.dataset.result];this.mode='group';this.form=null;this.showDetail(this.highlight.start,this.highlight.end);this.render();
    }));
    root.querySelectorAll('[data-slot]').forEach(b=>{
      b.addEventListener('pointerdown',e=>{if(e.pointerType!=='mouse'||e.button!==0||this.mode!=='mine'||!this.canEdit()||b.disabled)return;
        e.preventDefault();this.drag={start:+b.dataset.slot,day:b.dataset.day,end:+b.dataset.slot,base:structuredClone(this.draft),add:!covers(this.draft.intervals,+b.dataset.slot,+b.dataset.slot+HALF_HOUR)};this.paint(+b.dataset.slot);});
      b.addEventListener('pointerenter',()=>{if(this.drag&&b.dataset.day===this.drag.day&&!b.disabled)this.paint(+b.dataset.slot);});
      b.addEventListener('click',e=>{const t=+b.dataset.slot;if(this.mode==='group'){this.highlight={start:t,end:t+HALF_HOUR};this.showDetail(t,t+HALF_HOUR);this.render();}
        else if(e.detail===0||e.pointerType!=='mouse'){const on=covers(this.draft.intervals,t,t+HALF_HOUR);this.edit(replaceRange(this.draft.intervals,t,t+HALF_HOUR,on?[]:[[t,t+HALF_HOUR]]));}});
    });
    const f=root.querySelector('form');if(f){
      f.elements.day.addEventListener('change',()=>this.openForm(f.elements.day.value));
      f.elements.start.addEventListener('change',()=>this.form.start=+f.elements.start.value);
      f.elements.end.addEventListener('change',()=>this.form.end=+f.elements.end.value);
      f.addEventListener('submit',e=>{e.preventDefault();const s=+f.elements.start.value,end=+f.elements.end.value;
        if(end<=s){f.querySelector('[role="alert"]').textContent='End time must be after start time.';return;}
        if(end<=Date.now()){f.querySelector('[role="alert"]').textContent='Choose a time that has not already passed.';return;}
        this.form=null;this.edit([...this.draft.intervals,[s,end]]);
      });
    }
  }
  paint(t) {
    this.drag.end=t;const s=Math.min(t,this.drag.start),e=Math.max(t,this.drag.start)+HALF_HOUR;
    this.draft.intervals=replaceRange(this.drag.base.intervals,s,e,this.drag.add?[[s,e]]:[]);
    this.element.querySelectorAll('[data-slot]').forEach(b=>{const v=+b.dataset.slot,on=covers(this.draft.intervals,v,v+HALF_HOUR);b.classList.toggle('sched-selected',on);b.setAttribute('aria-pressed',String(on));b.textContent=on?'✓':'';});
  }
  finishDrag() {if(!this.drag)return;this.undo=this.drag.base;this.drag=null;this.edit(this.draft.intervals,true,false);}
  cancelDrag() {if(!this.drag)return;this.draft=this.drag.base;this.drag=null;this.render();}
  showDetail(start,end) {
    const records=this.displayedRecords(),available=[],unavailable=[],unknown=[];
    for(const id of this.roster)(covers(records[id]?.intervals||[],start,end)?available:covers(records[id]?.responses||[],start,end)?unavailable:unknown).push(shortName(id));
    this.detail=`${this.labelDay(dateAt(start,this.zone))} ${this.labelRange(start,end)}. Available: ${available.join(', ')||'none'}.`+
      (unavailable.length?' Unavailable: '+unavailable.join(', ')+'.':'')+(unknown.length?' Not answered: '+unknown.join(', ')+'.':'');
  }
  async action(action) {
    if(action==='retry'){if(this.dirty)this.save();else this.load();return;}
    if(action==='reload'){this.records[this.who]=this.conflict;this.conflict=null;this.flight=null;this.dirty=false;store.remove('scheduleDraftV1');this.resetDraft();this.error='';this.status='Loaded shared version';this.render();return;}
    if(action==='overwrite'){this.draft.version=this.conflict.version;this.conflict=null;this.flight=null;this.save();return;}
    if(action==='share') {
      const url=new URL(location.href);url.searchParams.set('page','schedule');
      try{await navigator.clipboard.writeText(url.href);this.status='Schedule link copied';}catch{this.detail='Schedule link: '+url.href;}
      this.render();return;
    }
    if(['previous','next','today'].includes(action)) {
      if(this.dirty||this.saving)return;
      this.week=action==='today'?weekOf(Date.now(),this.zone):addDays(this.week,action==='next'?7:-7);this.resetDraft();this.render();return;
    }
    if(action==='close'){this.form=null;this.render();return;}
    if(!this.canEdit())return;
    if(action==='add')this.openForm();
    if(action==='unavailable')this.edit([],true);
    if(action==='undo'&&this.undo){const previous=this.undo;this.undo=null;this.edit(previous.intervals,previous.answered,false);}
    if(action==='copy'){
      const previous=addDays(this.week,-7),[s,e]=weekBounds(previous,this.zone),record=this.record();
      if(!clipIntervals(record.responses,s,e).length){this.detail='No response from last week to copy.';this.render();return;}
      const copied=copyWeek(record.intervals,previous,this.zone);
      this.edit([...this.draft.intervals,...copied],true);this.detail='Copied last week. Review this week’s dates and any clock changes.';this.render();
    }
  }
}
