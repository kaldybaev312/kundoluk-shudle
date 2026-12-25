// Вход в Kundoluk и «мост» — как в Kundoluk+ для преподавателей.
//
// Сервер программы (Render, за границей) до kundoluk.edu.gov.kg не достаёт, поэтому запросы к Kundoluk
// выполняет ваша же вкладка Kundoluk: закладка «⚡ Мост расписания»
//   1) берёт действующий токен (iss: MONKundoluk) и передаёт его в программу — это и есть вход;
//   2) выполняет запросы программы к справочникам, нагрузке и расписанию (только разрешённые пути,
//      только под тем аккаунтом, под которым вошла программа);
//   3) связь — напрямую (postMessage), а если браузер не даёт — через сервер программы
//      (канал = sha256 токена, к чужому мосту без токена не подключиться);
//   4) замечает запросы записи на самой странице Kundoluk (жүгүртмө) — чтобы подключить запись расписания;
//   5) выключается сам: «Выйти» в программе, смена аккаунта, выход на сайте Kundoluk.
// Токен хранится только во вкладке программы (sessionStorage), на сервер не уходит.

export const KD_ORIGIN = 'https://kundoluk.edu.gov.kg';
const V = 's2'; // s2 — мост умеет записывать урок в жүгүртмө и видит этот запрос на сайте; у старой закладки этого нет
const SS = { get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch { /* */ } } };
export const PATH_RE = '^\\/(?:(?:UniStaffLoad|grade|adminschedule|room|bell|subject|subjectgroup|unischedule|uni|staff)\\/[A-Za-z]+|journal\\/GetStaffJournalScheduleWeekly|jugurtmo\\/(?:savejugurtmoitem|bridgecheck)|account\\/refreshsession)(?:\\?[\\w=&.%-]*)?$';

export function jwtPayload(t) {
  try {
    let b = String(t).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    b += '='.repeat((4 - (b.length % 4)) % 4);
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0))));
  } catch { return {}; }
}
const validToken = (t) => { const p = jwtPayload(t); return !!t && /kundoluk/i.test(p.iss || '') && p.exp * 1000 > Date.now(); };
async function sha256hex(x) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(x)); return [...new Uint8Array(b)].map((v) => v.toString(16).padStart(2, '0')).join(''); }

export class KundolukError extends Error { constructor(m, extra = {}) { super(m); Object.assign(this, extra); } }

export const KD = {
  token: null, ch: null, win: null, ready: false, lastOk: 0, relayOk: false, seq: 0, pending: new Map(), listeners: new Set(), appUrl: '', enabled: true,

  init({ appUrl, enabled = true } = {}) {
    this.enabled = enabled;
    this.appUrl = appUrl || (location.origin + location.pathname.replace(/[^/]*$/, ''));
    if (!enabled) return;
    try { window.name = 'kschedule_app'; } catch { /* */ }
    const h = new URLSearchParams(location.hash.slice(1));
    const fromHash = h.get('ks_token');
    if (fromHash) { history.replaceState(null, '', location.pathname + location.search); this.accept(fromHash, h.get('bridge') === '1' ? window.opener : null); }
    else { const t = SS.get('ks_kd_token'); if (validToken(t)) { this.token = t; SS.get('ks_kd_ch') ? (this.ch = SS.get('ks_kd_ch')) : sha256hex(t).then((c) => { this.ch = c; SS.set('ks_kd_ch', c); }); } }
    window.addEventListener('message', (e) => {
      if (e.origin !== KD_ORIGIN) return; // только с сайта Kundoluk
      const d = e.data || {};
      if (d.ksrpc) { const p = this.pending.get(d.ksrpc); if (p) { clearTimeout(p.t); this.pending.delete(d.ksrpc); p.resolve(d); } return; }
      if (typeof d.ksToken === 'string') this.accept(d.ksToken, e.source);
    });
    let n = 0;
    setInterval(() => { n++; if (this.token && !this.direct() && (!this.relayOk || n % 4 === 0)) this.relayStatus(); if (this.token && !validToken(this.token)) this.logout('Сессия Kundoluk истекла'); }, 3000);
    if (this.token) setTimeout(() => this.relayStatus(), 300);
  },

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
  emit(ev) { for (const f of this.listeners) try { f(ev); } catch { /* */ } },

  async accept(t, src) {
    if (!validToken(t)) { this.emit({ type: 'error', message: 'Токен Kundoluk недействителен или истёк — войдите на сайте заново' }); return false; }
    const sameAccount = this.token && jwtPayload(this.token).sub === jwtPayload(t).sub;
    if (this.token && !sameAccount) await this.logout(null, { silent: true });
    const ch = await sha256hex(t);
    if (this.ch && this.ch !== ch && !sameAccount) this._closeRelay(this.ch);
    this.token = t; this.ch = ch; SS.set('ks_kd_token', t); SS.set('ks_kd_ch', ch);
    if (src && src !== window) { this.win = src; this.ready = true; this.lastOk = Date.now(); }
    this.emit({ type: 'login', fresh: !sameAccount });
    if (!this.direct()) for (let i = 0; i < 8 && !this.alive(); i++) { if (await this.relayStatus()) break; await new Promise((r) => setTimeout(r, 1500)); }
    this.emit({ type: 'status' });
    return true;
  },

  info() {
    if (!this.token) return null;
    const p = jwtPayload(this.token);
    const roles = [].concat(p['http://schemas.microsoft.com/ws/2008/06/identity/claims/role'] || p.role || []);
    return { exp: new Date(p.exp * 1000), roles, director: roles.includes('Director'), schedule: roles.includes('Schedule') || roles.includes('MenuSchedule'), load: roles.includes('StaffLoad') || roles.includes('MenuStaffLoad') };
  },
  loggedIn() { return validToken(this.token); },
  direct() { try { return !!this.win && !this.win.closed && this.ready; } catch { return false; } },
  alive() { return this.loggedIn() && (this.direct() || this.relayOk); },

  async relayStatus() {
    if (!this.ch) return false;
    try {
      const r = await (await fetch(this.appUrl + 'api/relay/status', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ch: this.ch }) })).json();
      const was = this.alive(); this.relayOk = !!r.bridge;
      if (was !== this.alive()) this.emit({ type: 'status' });
      return this.relayOk;
    } catch { return false; }
  },
  _closeRelay(ch) { fetch(this.appUrl + 'api/relay/close', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ch }), keepalive: true }).catch(() => {}); },

  async logout(reason, { silent = false } = {}) {
    if (this.ch) this._closeRelay(this.ch);
    try { if (this.direct()) this.win.postMessage({ ksstop: 1 }, KD_ORIGIN); } catch { /* */ }
    this.token = null; this.ch = null; this.win = null; this.ready = false; this.relayOk = false;
    SS.set('ks_kd_token', null); SS.set('ks_kd_ch', null);
    if (!silent) this.emit({ type: 'logout', reason });
  },

  _send(payload, ms) {
    return new Promise((resolve, reject) => {
      if (!this.direct()) return reject(new KundolukError('bridge'));
      const id = 'r' + (++this.seq) + Math.random().toString(36).slice(2, 6);
      const t = setTimeout(() => { this.pending.delete(id); this.ready = false; this.emit({ type: 'status' }); reject(new KundolukError('timeout')); }, ms);
      this.pending.set(id, { resolve, reject, t });
      try { this.win.postMessage({ ksrpc: id, ...payload }, KD_ORIGIN); } catch (e) { clearTimeout(t); this.pending.delete(id); reject(e); }
    });
  },
  async _relayCall(path, method, body) {
    const fail = (m) => { this.relayOk = false; this.emit({ type: 'status' }); throw new KundolukError(m, { bridge: true }); };
    if (!this.ch) fail('Нет входа в Kundoluk');
    let r;
    try { r = await (await fetch(this.appUrl + 'api/relay/call', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ch: this.ch, path, method, body }) })).json(); } catch { fail('Нет связи с сервером программы'); }
    if (r.bridge === false) fail(r.timeout ? 'Вкладка Kundoluk не ответила. Проверьте, что она открыта, и нажмите там «⚡» ещё раз.' : 'Мост не подключён: откройте kundoluk.edu.gov.kg и нажмите там закладку «⚡ Мост расписания».');
    if (!this.relayOk) { this.relayOk = true; this.emit({ type: 'status' }); }
    return r;
  },
  /** Сырой запрос через мост: {status, text} */
  async call(path, { method = 'POST', body = null } = {}) {
    if (!new RegExp(PATH_RE).test(path)) throw new KundolukError('Путь не разрешён для моста: ' + path);
    if (!this.loggedIn()) throw new KundolukError('Нет входа в Kundoluk', { auth: true });
    if (this.direct()) {
      try {
        if (Date.now() - this.lastOk > 15000) await this._send({ ping: 1 }, 3000);
        const m = await this._send({ path, method, body }, 90000);
        this.lastOk = Date.now();
        return m;
      } catch { this.ready = false; this.emit({ type: 'status' }); }
    }
    return this._relayCall(path, method, body);
  },
  /** Закладка новая? Старая не умеет записывать уроки. На сайт Kundoluk запрос не уходит — отвечает сам мост */
  async canWrite() { try { return !!(await this.api('/jugurtmo/bridgecheck')); } catch (e) { if (/путь запрещён/.test(e.message)) return false; throw e; } },
  /** Запрос к API Kundoluk → actionResult */
  async api(path, body = {}, method = 'POST') {
    const r = await this.call(path, { method, body: method === 'GET' ? null : JSON.stringify(body) });
    if (r.status === 401) { await this.logout('Сессия Kundoluk закончилась — войдите на сайте и нажмите «⚡» ещё раз'); throw new KundolukError('Сессия Kundoluk закончилась — войдите на сайте и нажмите «⚡» ещё раз', { auth: true }); }
    let json; try { json = JSON.parse(r.text); } catch { throw new KundolukError(`Kundoluk ${path}: ответ не JSON (${r.status})`); }
    if (r.status >= 400) throw new KundolukError(json.resultMessage || json.error || `Kundoluk ${path}: ошибка ${r.status}`);
    if (json.resultCode !== undefined && json.resultCode !== 0) throw new KundolukError(`Kundoluk: ${json.resultMessage || json.resultCode}`);
    return json.actionResult !== undefined ? json.actionResult : json;
  },
  async captures() {
    if (!this.ch) return [];
    try { return (await (await fetch(this.appUrl + 'api/relay/captures', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ch: this.ch }) })).json()).items || []; } catch { return []; }
  },
  openSite() { const w = window.open(KD_ORIGIN + '/', '_blank'); if (w) this.win = w; },

  bookmarklet() { return 'javascript:' + encodeURIComponent(bookmarkletCode(this.appUrl, location.origin)); },
};

// ---------- закладка «⚡ Мост расписания» ----------
export function bookmarkletCode(appUrl, appOrigin) {
  return `(()=>{const A=${JSON.stringify(appUrl)},O=${JSON.stringify(appOrigin)},V='${V}',RL=A+'api/relay/';`
  + `if(location.hostname!=='kundoluk.edu.gov.kg'){alert('Нажмите эту закладку на сайте kundoluk.edu.gov.kg');return}`
  + `const R=/eyJ[\\w-]+\\.eyJ[\\w-]+\\.[\\w-]+/g;`
  + `const pl=t=>{try{return JSON.parse(decodeURIComponent(escape(atob(t.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')))))}catch(e){return{}}},sub=t=>String(pl(t).sub||'');`
  + `const all=()=>{const f=[];const sc=s=>{try{for(let i=0;i<s.length;i++)(String(s.getItem(s.key(i))).match(R)||[]).forEach(t=>f.push(t))}catch(e){}};`
  + `sc(localStorage);sc(sessionStorage);(document.cookie.match(R)||[]).forEach(t=>f.push(t));`
  + `return [...new Set(f)].map(t=>({t,p:pl(t)})).filter(x=>x.p.exp*1000>Date.now()&&/kundoluk/i.test(x.p.iss||'')).sort((a,b)=>b.p.exp-a.p.exp).map(x=>x.t)};`
  + `const t=all()[0];if(!t){alert('Токен не найден. Войдите на сайте Kundoluk, обновите страницу (F5) и нажмите закладку ещё раз.');return}`
  + `const S=sub(t),cur=()=>all().find(x=>sub(x)===S)||null;`
  + `const W=window.__ksBridge=window.__ksBridge||{chs:{},cap:0};W.on=true;W.f=W.f||window.fetch.bind(window);`
  + `const ok=p=>new RegExp(${JSON.stringify(PATH_RE)}).test(String(p));`
  + `const exec=async m=>{if(!ok(m.path))return{status:403,text:'{"resultMessage":"Мост: путь запрещён"}'};if(m.path==='/jugurtmo/bridgecheck')return{status:200,text:JSON.stringify({actionResult:V})};const tk=cur();`
  + `if(!tk)return{status:401,text:'{"resultMessage":"Сессия Kundoluk закончилась"}'};`
  + `try{const r=await W.f('/api'+m.path,{method:m.method==='GET'?'GET':'POST',headers:{'Content-Type':'application/json',Accept:'application/json',CurrentLanguage:'ru',Authorization:'Bearer '+tk},body:m.method==='GET'?undefined:(m.body==null?'{}':m.body)});`
  + `return{status:r.status,text:await r.text()}}catch(err){return{status:0,text:String(err)}}};`
  + `const badge=()=>{let d=document.getElementById('ksBadge');if(!W.on){if(d)d.remove();return}if(!d){d=document.createElement('div');d.id='ksBadge';`
  + `d.style.cssText='position:fixed;z-index:2147483647;left:12px;bottom:12px;background:#0f6e6a;color:#fff;padding:8px 12px;border-radius:10px;font:13px system-ui;box-shadow:0 4px 14px rgba(0,0,0,.25);max-width:420px';document.body.appendChild(d)}`
  + `d.textContent='⚡ Мост расписания включён — не закрывайте эту вкладку'+(W.cap?' · поймано запросов записи: '+W.cap:'')};`
  + `const stop=()=>{W.on=false;W.chs={};badge()};`
  // прямая связь с вкладкой программы
  + `if(!W.msg){W.msg=1;addEventListener('message',async e=>{if(e.origin!==O)return;const m=e.data;if(!m)return;if(m.ksstop){stop();return}if(!m.ksrpc||!W.on)return;`
  + `const back=x=>e.source.postMessage(Object.assign({ksrpc:m.ksrpc},x),O);if(m.ping){back({status:200,text:'pong'});return}back(await exec(m))})}`
  // связь через сервер программы
  + `const sha=async x=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x)))].map(b=>b.toString(16).padStart(2,'0')).join('');`
  + `const loop=async ch=>{if(W.chs[ch])return;W.chs[ch]=1;let fresh=true;while(W.on&&W.chs[ch]){try{`
  + `const r=await W.f(RL+'poll',{method:'POST',body:JSON.stringify({ch,fresh})});fresh=false;const j=await r.json();if(j.closed){stop();return}`
  + `(j.jobs||[]).forEach(async x=>{const res=await exec(x);W.f(RL+'result',{method:'POST',body:JSON.stringify({ch,id:x.id,status:res.status,text:res.text})}).catch(()=>{})})`
  + `}catch(e){await new Promise(r=>setTimeout(r,3000))}}};`
  + `sha(t).then(ch=>{W.ch=ch;loop(ch)});`
  // выход на сайте Kundoluk → мост выключается
  + `if(!W.watch){W.watch=setInterval(()=>{if(W.on&&!cur())stop()},5000)}`
  // запросы записи на странице Kundoluk (жүгүртмө, нагрузка, звонки) — чтобы подключить запись расписания; токены вырезаются
  + `if(!W.hook){W.hook=1;const WR=/\\/api\\/(unischedule|jugurtmo[a-z]*|adminschedule|uni|bell|room|subjectgroup|UniStaffLoad|grade|schedule)\\/(?![Gg]et|[Qq]uery)(?![A-Za-z]*List)[A-Za-z]+/;`
  + `const mask=x=>{try{return String(x==null?'':x).replace(R,'<token>').slice(0,8000)}catch(e){return''}};`
  + `const send=item=>{if(!W.on||!W.ch||/LogActivity/.test(item.path))return;W.cap++;badge();W.f(RL+'capture',{method:'POST',body:JSON.stringify({ch:W.ch,item})}).catch(()=>{})};`
  + `const pth=u=>{try{const U=new URL(u,location.href);return U.origin===location.origin?U.pathname+U.search:''}catch(e){return''}};`
  + `window.fetch=async function(u,o){const p=pth(u&&u.url||u);const res=await W.f(u,o);try{if(WR.test(p)){res.clone().text().then(tx=>send({method:(o&&o.method)||'GET',path:p,body:mask(o&&o.body),status:res.status,response:mask(tx)}))}}catch(e){}return res};`
  + `const XO=XMLHttpRequest.prototype.open,XS=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.open=function(m,u){this.__ks={m,p:pth(u)};return XO.apply(this,arguments)};`
  + `XMLHttpRequest.prototype.send=function(b){const k=this.__ks;if(k&&WR.test(k.p))this.addEventListener('loadend',()=>{let tx='';try{tx=this.responseText}catch(e){}send({method:k.m,path:k.p,body:mask(b),status:this.status,response:mask(tx)})});return XS.apply(this,arguments)}}`
  + `badge();`
  // передать вход во вкладку программы
  + `const msg={ksToken:t,bridge:true,v:V};let sent=false;`
  + `try{if(window.opener&&!window.opener.closed){window.opener.postMessage(msg,O);sent=true}}catch(e){}`
  + `let w=null;try{w=window.open('','kschedule_app')}catch(e){}`
  + `const url=A+'#ks_token='+encodeURIComponent(t)+'&bridge=1&v='+V;`
  + `if(!w){if(!sent)window.open(url,'_blank');return}`
  + `let blank=false;try{blank=w.location.href==='about:blank'}catch(e){}`
  + `if(blank)w.location.href=url;else{w.postMessage(msg,O);try{w.focus()}catch(e){}}})()`;
}

// ---------- запросы к Kundoluk ----------
export const kdApi = {
  eduYears: () => KD.api('/UniStaffLoad/GetUniStaffLoadEducationYears', {}),
  loadList: (year) => KD.api(`/UniStaffLoad/GetUniStaffLoadDataGridListPaged?educationYear=${year}`, { requireTotalCount: true, searchOperation: 'contains', searchValue: null, skip: 0, take: 500, userData: {}, sort: null, group: null }),
  loadDetail: (id) => KD.api('/UniStaffLoad/GetUniStaffLoadDetail', String(id)),
  grades: async () => { const r = await KD.api('/grade/getgradedatagridlistpaged', { loadOptions: { searchOperation: 'contains', searchValue: null, userData: {} } }); return r.data || r; },
  teachers: () => KD.api('/adminschedule/teachersListForSchedule', 1),
  rooms: () => KD.api('/room/GetSchoolRoomList', null, 'GET'),
  eduProcess: (year) => KD.api(`/unischedule/getunieduprocessscheduledatagridlistpaged?educationYear=${year}`, { requireTotalCount: true, requireGroupCount: false }),
  // Все уроки недели по преподавателям (как в «Журнал → Расписание»): фильтр selectedDate — любой день недели
  async weekSchedule(day) {
    const r = await KD.api('/journal/GetStaffJournalScheduleWeekly', { take: 1000, skip: 0, sort: [{ selector: 'staffName', desc: false }], filter: ['selectedDate', '=', day] });
    const list = Array.isArray(r) ? r : (r && r.data) || [];
    const rows = [];
    for (const st of list) {
      const det = st && st.scheduleDetails; if (!det || typeof det !== 'object') continue;
      for (const slots of Object.values(det)) for (const x of Array.isArray(slots) ? slots : []) if (x && typeof x === 'object') rows.push({ staffId: st.staffId, staffName: st.staffName, ...x });
    }
    return rows;
  },
  gradeWeeks: (gradeId) => KD.api(`/unischedule/gradeschedulepublishdata?gradeId=${gradeId}`, null, 'GET'),
  async bells() {
    const r = await KD.api('/bell/getbelldatagridlistpaged', { requireTotalCount: true, skip: 0, take: 50, userData: {} });
    const out = [];
    for (const b of r.data || []) {
      const d = await KD.api('/bell/querybelldetail', { bellObjectId: b.objectId });
      out.push({ id: b.objectId, name: b.bellName, hours: (d.bellHours || []).sort((x, y) => x.lesson - y.lesson).map((h) => ({ lesson: h.lesson, bell: h.bell })) });
    }
    return out;
  },
};

/** Справочники + нагрузка из Kundoluk → в программу. onProgress(text, done, total) */
export async function syncFromKundoluk(api, { onProgress = () => {}, load = true, directory = true, weeks = true } = {}) {
  const out = {};
  if (directory) {
    onProgress('Группы, преподаватели, кабинеты…', 0, 1);
    const [grades, teachers, rooms] = [await kdApi.grades(), await kdApi.teachers(), await kdApi.rooms()];
    let bells = null; try { bells = await kdApi.bells(); } catch { /* не критично */ }
    out.directory = await api.kundolukDirectory({ grades, teachers, rooms, bells });
  }
  if (load) {
    const years = await kdApi.eduYears();
    const year = Math.max(...(years && years.length ? years : [new Date().getMonth() >= 7 ? new Date().getFullYear() + 1 : new Date().getFullYear()]));
    const list = await kdApi.loadList(year);
    const rows = list.data || [];
    const details = [];
    let done = 0;
    const queue = [...rows];
    const worker = async () => { while (queue.length) { const r = queue.shift(); details.push(await kdApi.loadDetail(r.objectId)); done++; onProgress(`Нагрузка: ${r.gradeName}`, done, rows.length); } };
    await Promise.all([worker(), worker(), worker()]);
    out.load = await api.kundolukLoad({ details, eduYear: year });
    out.load.year = year;
  }
  if (weeks) {
    // недели групп: тип недели (учёба/практика/каникулы), id недели в Kundoluk — для графика П/П и записи
    const ids = [...new Set((await api.bootstrap()).dir.groups.map((g) => g.kundolukId).filter(Boolean))];
    const res = {}; let done = 0;
    // график учебного процесса (коды недель всех групп одним запросом)
    const proc = {};
    try {
      const years = await kdApi.eduYears();
      const year = Math.max(...(years && years.length ? years : [new Date().getMonth() >= 7 ? new Date().getFullYear() + 1 : new Date().getFullYear()]));
      const r = await kdApi.eduProcess(year);
      for (const x of (r && r.data) || []) if (x.gradeId && x.weeksString) proc[x.gradeId] = { weeksString: x.weeksString, firstWeek: ((x.weeks || [])[0] || {}).startDate || x.startDate };
    } catch { /* нет доступа — возьмём по группам */ }
    const queue = [...ids];
    const worker = async () => { while (queue.length) { const id = queue.shift(); try { const r = await kdApi.gradeWeeks(id); if (r && r.weeks) res[id] = proc[id] ? { ...proc[id], publish: r.weeks } : r.weeks; } catch { if (proc[id]) res[id] = proc[id]; } done++; onProgress('Недели групп', done, ids.length); } };
    await Promise.all([worker(), worker(), worker()]);
    out.weeks = await api.kundolukWeeks({ weeks: res });
  }
  return out;
}
