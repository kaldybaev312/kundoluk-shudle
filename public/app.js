// Kundoluk+ · Расписание — интерфейс
import { DAYS, DAYS_SHORT, weekLabel, addDays, fmtDM, hueOf, toMin, isoDate, mondayOf, parseIso, overlaps, addMin, localNow } from '../lib/util.js';
import { diffMarks, diffLessons } from '../lib/diff.js';
import { subjectList, teacherSimilar } from '../lib/names.js';
import { groupSpan, slotEnd } from '../lib/bells.js';
import { canTeach, availOf, availLabel } from '../lib/avail.js';
import { matchGroupRule } from '../lib/rules.js';
import { groupInfo } from '../lib/groupinfo.js';
import { weekPlan, groupCourse, dayHoursOf, practiceHoursOf, isAway, COURSE_NAMES, periodLabel, dayLimits, workDaysOf, workDaysSrc, trainingLabel } from '../lib/calendar.js';
import { KD, syncFromKundoluk } from './kundoluk.js';
import { sortCaptures, writeAll, bellFor } from './kundoluk-push.js';
import { createArchiveUI } from './archive-ui.js';
import { createPlanUI } from './plan-ui.js';
import { createSettingsUI } from './settings-ui.js';
import { createOfficeUI } from './office-ui.js';

let api;
const S = {
  boot: null, dir: null, settings: null, weekId: null, week: null,
  tab: 'draft', view: 'groups', section: 'all', search: '', showChanges: false,
  pub: null, pubVersion: null, pubCompare: true, draftPub: null,
  load: null, loadTab: 'teachers', loadDirty: false, loadRows: null,
  dirTab: 'groups', dayF: 'all', imp: null, conflictsOpen: false, cFilter: 'all', flash: new Set(), selected: null, gen: null, genOpts: null,
};

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const G = () => new Map(S.dir.groups.map((g) => [g.id, g]));
const T = () => new Map(S.dir.teachers.map((t) => [t.id, t]));
const tNames = (ids, tm = T()) => (ids || []).map((id) => (tm.get(id) || {}).short || '?').join(', ');
const BELLS = () => [...(S.settings.kundolukBells || []), ...(S.settings.localBells || [])];
const strict = () => api.mode !== 'local' && !!(S.dir && S.dir.groups.some((g) => g.kundolukId));
const UNIT = { pair: 'пар', day: 'дн. П/О', none: '' };
const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return n + ' ' + (m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 10 || h >= 20) ? b : c); };

// ---------- служебное ----------
function toast(msg, type = '') {
  const el = document.createElement('div'); el.className = 'toast ' + type; el.textContent = msg;
  document.body.appendChild(el); setTimeout(() => el.remove(), type === 'err' ? 6000 : 3200);
}
async function busy(label, fn) {
  const el = document.createElement('div'); el.className = 'loading'; el.innerHTML = `<div><span class="spinner"></span>${esc(label)}</div>`;
  document.body.appendChild(el);
  await new Promise((r) => setTimeout(r, 20));
  try { return await fn(); } finally { el.remove(); }
}
async function act(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg); return r; } catch (e) {
    if (e.auth) { loginModal(); return; }
    toast(e.message || String(e), 'err'); throw e;
  }
}
// no — подпись второй кнопки; с ней щелчок мимо окна возвращает null («ничего не делать»)
function ask(msg, ok = 'Да', no = '') {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'modal-bg'; el.style.zIndex = 75;
    el.innerHTML = `<div class="modal" style="width:440px"><div class="bd" style="padding-top:18px">${esc(msg)}</div><div class="ft"><button class="btn" data-x="0">${esc(no || 'Отмена')}</button><button class="btn primary" data-x="1">${esc(ok)}</button></div></div>`;
    el.addEventListener('click', (e) => { const b = e.target.closest('[data-x]'); if (b || e.target === el) { e.stopPropagation(); el.remove(); resolve(b ? b.dataset.x === '1' : no ? null : false); } });
    document.body.appendChild(el);
    el.querySelector('[data-x="1"]').focus();
  });
}
let dlCap = null;
try { if (window.claude && window.claude.use) window.claude.use('downloads').then((x) => { dlCap = x; }, () => {}); } catch { /* вне Claude */ }
async function download(blob, name) {
  if (dlCap) {
    try { await dlCap.save({ filename: name, data: blob }); } catch (e) { if (e && e.code !== 'declined') toast('Не удалось сохранить файл: ' + (e.message || e.code), 'err'); }
    return;
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// ---------- запуск ----------
export async function start(apiImpl) {
  api = apiImpl;
  document.body.innerHTML = `
  <header class="top">
    <div class="top-row">
      <div class="brand"><div class="logo">K+</div>Kundoluk+ <small>· Расписание</small>${api.mode === 'local' ? '<span class="badge warn" title="Демо-версия: всё работает в браузере, данные хранятся только здесь. Серверная версия — в архиве проекта.">демо · данные в браузере</span>' : ''}</div>
      <div class="week">
        <button class="btn ghost" data-act="week-prev" title="Предыдущая неделя">‹</button>
        <label class="label" title="Выбрать неделю"><span id="weekLabel">…</span><input type="date" id="weekDate"></label>
        <button class="btn ghost" data-act="week-next" title="Следующая неделя">›</button>
        <button class="btn sm" data-act="week-now" id="weekNow" title="Перейти к текущей неделе" hidden>Сегодня</button>
      </div>
      <div class="spacer"></div>
      <button class="kdchip" id="kdChip" data-act="kd-connect" hidden></button>
      <div class="status" id="status"></div>
      <button class="btn" data-act="undo" id="undoBtn" title="Отменить (Ctrl+Z)">↶ Отменить</button>
      <button class="btn primary" data-act="publish" id="pubBtn">Опубликовать</button>
    </div>
    <nav class="tabs" id="tabs"></nav>
  </header>
  <main id="main"></main>
  <aside class="drawer" id="drawer"></aside>
  <div id="modal"></div>`;
  bindEvents();
  KD.init({ enabled: api.mode !== 'local' });
  KD.on((ev) => {
    renderKdChip();
    if (ev.type === 'login' && ev.fresh) {
      toast('Вход в Kundoluk выполнен ✓');
      if ($('#kdModal')) openKdModal();
    }
    if (ev.type === 'logout' && ev.reason) toast(ev.reason, 'err');
    if (ev.type === 'error') toast(ev.message, 'err');
    if (ev.type === 'status' && $('#kdModal')) openKdModal();
    if (S.tab === 'dir' && S.dirTab === 'kundoluk' && !$('#modal .modal')) render();
  });
  renderKdChip();
  await boot();
}

// ---------- Kundoluk: вход через мост ----------
function renderKdChip() {
  const c = $('#kdChip'); if (!c) return;
  if (api.mode === 'local') { c.hidden = true; return; }
  c.hidden = false;
  const i = KD.info();
  if (!i) { c.className = 'kdchip off'; c.textContent = '⚡ Войти в Kundoluk'; c.title = 'Вход через закладку «⚡ Мост расписания» на сайте Kundoluk'; return; }
  const until = i.exp.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (KD.alive()) { c.className = 'kdchip on'; c.textContent = `Kundoluk ✓ мост · до ${until}`; c.title = 'Запросы к Kundoluk идут через вашу вкладку kundoluk.edu.gov.kg'; }
  else { c.className = 'kdchip warn'; c.textContent = 'Kundoluk: мост не подключён'; c.title = 'Откройте kundoluk.edu.gov.kg и нажмите там «⚡ Мост расписания»'; }
}
function openKdModal() {
  const i = KD.info();
  const steps = `<ol style="margin:6px 0 0;padding-left:20px;line-height:1.7">
      <li>Перетащите кнопку <b>«⚡ Мост расписания»</b> на панель закладок (один раз).</li>
      <li>Откройте <b>kundoluk.edu.gov.kg</b> и войдите (аккаунт с доступом к расписанию и нагрузке).</li>
      <li>На странице Kundoluk нажмите закладку — внизу появится зелёная плашка «Мост расписания включён».</li>
      <li>Вкладку Kundoluk не закрывайте, пока работаете. Обновили — нажмите закладку ещё раз.</li></ol>`;
  const bm = `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:12px 0"><a class="btn primary" href="${esc(KD.bookmarklet())}" draggable="true" title="Перетащите на панель закладок" onclick="event.preventDefault();return false">⚡ Мост расписания</a><span class="hint">← перетащите на панель закладок</span><button class="btn" data-act="kd-open">Открыть Kundoluk ↗</button></div>`;
  let body;
  if (!i) body = `<p style="margin-top:0">Вход — как в программе для преподавателей: токен берётся с вашей вкладки Kundoluk, пароль не нужен. Запросы к Kundoluk идут из вашего браузера (сервер программы за границей сайт не пускает).</p>${bm}${steps}`;
  else body = `<div class="note ${KD.alive() ? 'ok' : 'warn'}">${KD.alive() ? `Вход выполнен, мост работает${KD.direct() ? ' (напрямую)' : ' (через сервер программы)'}.` : 'Вход выполнен, но мост не отвечает: откройте вкладку Kundoluk и нажмите закладку ещё раз.'} Сессия до ${i.exp.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}.${i.director ? ' Роль: директор.' : ''}${!i.load ? ' <b>У аккаунта нет доступа к нагрузке.</b>' : ''}</div>
      ${KD.alive() ? '' : bm + steps}
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><button class="btn primary" data-act="kd-sync" ${KD.alive() ? '' : 'disabled'}>⟳ Загрузить группы, преподавателей и нагрузку</button><button class="btn danger" data-act="kd-logout">Выйти из Kundoluk</button></div>`;
  openModal(`<div id="kdModal"><div class="hd"><h3>Kundoluk</h3></div><div class="bd">${body}</div><div class="ft"><button class="btn" data-act="close">Закрыть</button></div></div>`);
}
async function runKdSync(opts = {}) {
  if (!KD.alive()) { openKdModal(); return; }
  const el = document.createElement('div'); el.className = 'loading'; el.innerHTML = '<div><span class="spinner"></span><span id="kdProg">Kundoluk…</span></div>';
  document.body.appendChild(el);
  try {
    const r = await syncFromKundoluk(api, { ...opts, onProgress: (t, d, n) => { const p = $('#kdProg'); if (p) p.textContent = n > 1 ? `${t} (${d}/${n})` : t; } });
    S.kdReport = { at: new Date(), ...r };
    S.impNeedKd = false;
    const parts = [];
    if (r.directory) parts.push(`групп ${r.directory.groups}, преподавателей ${r.directory.teachers}, кабинетов ${r.directory.rooms}`);
    if (r.load) parts.push(`нагрузка: ${r.load.groups} групп, ${r.load.rows} строк, ${r.load.hours} ч/год`);
    toast('Из Kundoluk загружено: ' + parts.join(' · '));
    closeModal();
    await refreshDir(); S.load = await api.loadReport(S.weekId); S.loadRows = null; S.loadDirty = false;
    if (S.tab !== 'load') { S.tab = 'dir'; S.dirTab = 'kundoluk'; }
    await loadWeek();
  } catch (e) {
    toast(e.message || String(e), 'err');
    if (e.bridge || e.auth) openKdModal();
  } finally { el.remove(); }
}

// где остановились (вкладка, неделя) — чтобы обновление страницы не возвращало в начало
const NAV = 'kplus-nav';
function saveNav() { try { sessionStorage.setItem(NAV, JSON.stringify({ weekId: S.weekId, tab: S.tab, view: S.view, section: S.section, oneG: S.oneG, loadTab: S.loadTab, dirTab: S.dirTab, grTab: S.grTab, setTab: S.setTab, plTab: S.pl && S.pl.tab })); } catch { /* хранилище недоступно */ } }
function readNav() { try { return JSON.parse(sessionStorage.getItem(NAV)) || null; } catch { return null; } }

async function boot() {
  try { S.boot = await api.bootstrap(); } catch (e) { if (e.auth) return loginModal(); throw e; }
  api.pl3Status().then((p) => { S.pl3 = p; }).catch(() => {});
  S.dir = S.boot.dir; S.settings = S.boot.settings;
  if (!S.weekId) {
    const ws = S.boot.weeks, cur = S.boot.currentWeek, nav = readNav();
    if (nav && /^\d{4}-\d\d-\d\d$/.test(nav.weekId || '')) for (const [k, v] of Object.entries(nav)) if (v != null) S[k] = v;
    // текущая неделя; если её ещё нет, а следующие уже готовятся — ближайшая из них
    if (!S.weekId) S.weekId = ws.includes(cur) ? cur : ws.find((w) => w > cur) || cur;
    if (!nav && !ws.length) S.tab = 'import';
  }
  await loadWeek();
}

async function loadWeek() {
  const id = S.weekId;
  $('#weekLabel').textContent = weekLabel(id);
  const withLoad = S.tab === 'load' || S.tab === 'draft' || S.tab === 'plan' || S.view === 'teachers';
  const [week, load, att] = await Promise.all([api.getWeek(id), withLoad ? api.loadReport(id).catch(() => null) : null, api.attention(id).catch(() => null)]);
  if (S.weekId !== id) return; // пока грузили, выбрали другую неделю
  S.week = week; S.load = load; S.att = att; S.pub = null; S.draftPub = null;
  if (S.tab === 'published') await loadPub();
  if (S.showChanges && S.week.published) S.draftPub = await api.getVersion(S.weekId);
  render();
}
// другая неделя: несохранённую нагрузку предлагаем сохранить, а не теряем
async function goWeek(id) {
  if (S.loadDirty) {
    const a = await ask('Изменения нагрузки не сохранены. Сохранить их?', 'Сохранить', 'Не сохранять');
    if (a === null) return;
    if (a) await act(() => api.saveLoad(readLoadRows()), 'Нагрузка сохранена');
    S.loadRows = null; S.loadDirty = false;
  }
  S.weekId = id; S.pubVersion = null; await loadWeek();
}
async function loadPub(v) { S.pub = S.week.published ? await api.getVersion(S.weekId, v || S.pubVersion) : null; }
let AR = null;
const ar = () => AR || (AR = createArchiveUI({ S, api, $, $$, toast, act, busy, openModal, closeModal, download, render, plural, refreshDir, loadWeek }));
let PL = null, ST = null, OF = null;
const of = () => OF || (OF = createOfficeUI({ S, api, $, $$, toast, act, ask, busy, download, openModal, closeModal, render, plural, refreshDir, loadWeek }));
const pl = () => PL || (PL = createPlanUI({ S, api, $, $$, toast, act, busy, download, openModal, closeModal, render, plural, refreshDir, loadWeek }));
const st = () => ST || (ST = createSettingsUI({ S, api, $, $$, toast, act, render, refreshDir, renderSetup, renderPl3Card, renderAccess: () => of().renderAccess(), renderBackups: () => of().renderBackups(), renderYear: () => of().renderYear(), onSaved: () => PL && PL.stale() }));
async function refreshDir() { const b = await api.bootstrap(); S.boot = b; S.dir = b.dir; S.settings = b.settings; }

function loginModal() {
  openModal(`<div class="hd"><h3>Вход</h3></div><div class="bd"><div class="field"><label>Пароль завуча</label><input type="password" id="pw" class="inp" autofocus></div></div>
  <div class="ft"><a class="btn ghost" href="/vhod">Я не завуч</a><div class="spacer"></div><button class="btn primary" data-act="login">Войти</button></div>`);
  setTimeout(() => $('#pw') && $('#pw').focus(), 50);
}

// ---------- отрисовка ----------
const SCROLL = '.gridwrap, .one-wrap, .yearwrap, .ar-grid-wrap, .ar-list, .journal';
let lastKey = '';
function render() {
  // настройки поменялись — пересчитать проверку недели, как только вернулись к расписанию
  if (S.stale && S.tab !== 'settings') { S.stale = false; loadWeek().catch((e) => toast(e.message || String(e), 'err')); }
  renderTop();
  const m = $('#main');
  const key = [S.tab, S.view, S.dirTab, S.grTab, S.setTab, S.loadTab, S.pl && S.pl.tab].join('|');
  const keep = key === lastKey ? { y: window.scrollY, box: $$(SCROLL, m).map((x) => [x.scrollLeft, x.scrollTop]), det: $$('details', m).map((x) => x.open) } : null;
  lastKey = key;
  if (S.tab === 'draft' || S.tab === 'published') m.innerHTML = renderSchedule();
  else if (S.tab === 'load') m.innerHTML = renderLoad();
  else if (S.tab === 'plan') m.innerHTML = pl().renderPlan();
  else if (S.tab === 'dir') m.innerHTML = renderDir();
  else if (S.tab === 'settings') m.innerHTML = st().renderSettings();
  else if (S.tab === 'import') m.innerHTML = renderImport();
  else if (S.tab === 'archive') m.innerHTML = ar().renderArchive();
  // большая таблица занимает экран целиком — одна полоса прокрутки вместо двух
  m.classList.toggle('fit', !!m.querySelector(':scope > .gridwrap, :scope > .yearwrap'));
  if (keep) {
    const bx = $$(SCROLL, m); if (bx.length === keep.box.length) bx.forEach((x, i) => { [x.scrollLeft, x.scrollTop] = keep.box[i]; });
    const dt = $$('details', m); if (dt.length === keep.det.length) dt.forEach((x, i) => { x.open = keep.det[i]; });
    window.scrollTo(0, keep.y);
  } else window.scrollTo(0, 0);
  saveNav();
  renderDrawer();
  if (S.flash.size) {
    const first = $$('.lesson.flash')[0] || $$('.chip.flash')[0];
    if (first) first.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
    setTimeout(() => { S.flash.clear(); $$('.flash').forEach((x) => x.classList.remove('flash')); }, 3000);
  }
}

function renderTop() {
  const w = S.week;
  $('#weekLabel').textContent = weekLabel(S.weekId);
  $('#weekDate').value = S.weekId;
  $('#weekNow').hidden = S.weekId === S.boot.currentWeek;
  const cs = w.conflictSummary;
  let st;
  if (!w.published) st = `<span class="dot none"></span><span class="txt">Не опубликовано</span>`;
  else if (w.pendingChanges.total) st = `<span class="dot pend"></span><span class="txt">Опубликовано v${w.published.version} · в черновике ${plural(w.pendingChanges.total, 'изменение', 'изменения', 'изменений')}</span>`;
  else st = `<span class="dot ok"></span><span class="txt">Опубликовано v${w.published.version} · ${new Date(w.published.publishedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>`;
  $('#status').innerHTML = st;
  const ub = $('#undoBtn'); ub.disabled = !w.canUndo; ub.title = w.canUndo ? 'Отменить: ' + w.undoLabel : 'Нечего отменять';
  $('#pubBtn').disabled = !w.draft.length || (w.published && !w.pendingChanges.total);
  ub.hidden = $('#pubBtn').hidden = S.tab !== 'draft' && S.tab !== 'published';
  const tabs = [
    ['draft', 'Черновик', cs.error ? `<span class="badge err">${cs.error}</span>` : cs.warn ? `<span class="badge warn">${cs.warn}</span>` : ''],
    ['published', 'Опубликовано', w.published ? `<span class="badge ok">v${w.published.version}</span>` : ''],
    ['load', 'Нагрузка', S.loadDirty ? '<span class="badge warn" title="Есть несохранённые изменения">не сохранено</span>' : ''],
    ['plan', 'План на год', ''],
    ['archive', 'Архив и отчёты', ''],
    ['dir', 'Справочники', ''],
    ['import', 'Импорт Excel', ''],
    ['settings', '⚙ Настройки', ''],
  ];
  $('#tabs').innerHTML = tabs.map(([k, n, b]) => `<button class="tab ${S.tab === k ? 'on' : ''}" data-act="tab" data-v="${k}">${n} ${b}</button>`).join('');
  document.documentElement.style.setProperty('--top', $('.top').offsetHeight + 'px');
}

function visibleGroups(lessons) {
  const has = new Set(lessons.map((l) => l.groupId));
  return S.dir.groups.filter((g) => has.has(g.id) || (!g.inactive && S.tab === 'draft' && (g.slots || []).length));
}
function sectionsOf(groups) {
  const m = new Map();
  for (const g of [...groups].sort((a, b) => (a.sectionOrder ?? 99) - (b.sectionOrder ?? 99) || (a.order ?? 0) - (b.order ?? 0) || a.code.localeCompare(b.code))) {
    const k = g.section || 'Прочие группы';
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(g);
  }
  return m;
}

function scheduleData() {
  const draft = S.tab === 'draft';
  const lessons = draft ? S.week.draft : (S.pub ? S.pub.lessons : []);
  const conf = new Map();
  // на карточках: красным — ошибки (преподаватель/группа в двух местах, выходной), пунктиром — кабинет
  if (draft) for (const c of S.week.conflicts) {
    if (c.severity === 'info' || c.type === 'teacherDay' || c.type === 'practice') continue;
    for (const id of c.lessonIds) if (conf.get(id) !== 'error') conf.set(id, c.severity);
  }
  let marks = {}, removed = [];
  if (draft && S.showChanges && S.draftPub) ({ marks, removed } = diffMarks(S.draftPub.lessons, lessons));
  if (!draft && S.pub && S.pubCompare && S.pub.prevLessons) ({ marks, removed } = diffMarks(S.pub.prevLessons, lessons));
  return { draft, lessons, conf, marks, removed };
}

function renderSchedule() {
  const draft = S.tab === 'draft';
  if (!draft && !S.week.published) return `<div class="empty-state"><h2>Эта неделя ещё не опубликована</h2><p>Составьте черновик и нажмите «Опубликовать» — здесь появится версия, которую видят преподаватели и студенты.</p></div>`;
  const d = scheduleData();
  const groups = visibleGroups(d.lessons);
  const secs = sectionsOf(groups);
  if (draft && !d.lessons.length && !groups.length) {
    return `<div class="empty-state"><h2>Черновик на ${esc(weekLabel(S.weekId))} пуст</h2>
      <p>${S.boot.weeks.length ? 'Программа возьмёт прошлую неделю и поменяет только то, что нужно по нагрузке.' : 'Загрузите Excel-файлы расписания или составьте неделю по нагрузке.'}</p>
      <div style="display:flex;gap:8px;justify-content:center;margin-top:14px;flex-wrap:wrap">
      ${S.boot.weeks.length ? '<button class="btn primary" data-act="prep-this">Подготовить неделю</button><button class="btn" data-act="gen-open">⚡ Составить с нуля</button><button class="btn" data-act="tab" data-v="import">Импорт Excel</button>'
    : '<button class="btn primary" data-act="tab" data-v="import">Импорт Excel</button><button class="btn" data-act="gen-open">⚡ Составить по нагрузке</button>'}</div></div>`;
  }
  const cs = S.week.conflictSummary;
  const verSel = !draft ? `<select class="inp" data-act="pub-version">${S.week.versions.slice().reverse().map((v) => `<option value="${v.version}" ${S.pub && S.pub.version === v.version ? 'selected' : ''}>v${v.version} · ${new Date(v.publishedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}${v.note ? ' · ' + esc(v.note) : ''}</option>`).join('')}</select>
      ${S.pub && S.pub.prevLessons ? `<label class="check"><input type="checkbox" data-act="pub-compare" ${S.pubCompare ? 'checked' : ''}> изменения к v${S.pub.prevVersion}</label>` : ''}` : '';
  const toolbar = `<div class="toolbar">
    <div class="seg">${[['groups', 'Все группы'], ['group1', 'Одна группа'], ['teachers', 'Преподаватели'], ['rooms', 'Кабинеты']].map(([k, n]) => `<button class="${S.view === k ? 'on' : ''}" data-act="view" data-v="${k}">${n}</button>`).join('')}</div>
    <select class="inp" data-act="section"><option value="all">Все разделы</option>${[...secs.keys()].map((k) => `<option ${S.section === k ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select>
    ${S.view === 'groups' ? `<select class="inp" data-act="day-f" title="Показать один день"><option value="all">Вся неделя</option>${DAYS.map((x, i) => `<option value="${i}" ${String(S.dayF) === String(i) ? 'selected' : ''}>${x}</option>`).join('')}</select>` : ''}
    <input type="search" placeholder="Поиск: группа, преподаватель, предмет, каб." value="${esc(S.search)}" data-act="search">
    ${verSel}
    <div class="spacer"></div>
    ${draft ? `${S.week.published ? `<label class="check"><input type="checkbox" data-act="show-changes" ${S.showChanges ? 'checked' : ''}> показать изменения</label>` : ''}
      <button class="btn" data-act="conflicts">Проверка ${cs.error ? `<span class="badge err">${cs.error}</span>` : ''}${cs.warn ? `<span class="badge warn">${cs.warn}</span>` : ''}${!cs.error && !cs.warn ? '<span class="badge ok">✓</span>' : ''}</button>
      <button class="btn" data-act="multi-open" title="Составить сразу все недели месяца или несколько недель вперёд">Составить на месяц…</button>
      <button class="btn" data-act="more">Ещё…</button>` : `<button class="btn" data-act="day-open" title="Отметить, что прошло не по расписанию: от этого зависят прочитанные часы">✓ Как прошёл день</button><button class="btn" data-act="copy-next">Скопировать на след. неделю</button>${api.publicUrl() ? `<a class="btn" href="${api.publicUrl()}" target="_blank">Публичная страница ↗</a>` : ''}`}
    <button class="btn" data-act="excel-open" title="Неделя или сразу весь месяц — в формате лицея">⬇ Excel…</button>
  </div>`;
  const legend = (S.showChanges && draft) || (!draft && S.pubCompare && S.pub && S.pub.prevLessons) ? `<div class="legend" style="margin:-4px 0 10px"><span><i style="background:var(--ok)"></i>добавлено</span><span><i style="background:var(--warn)"></i>изменено</span><span><i style="background:var(--err)"></i>удалено</span></div>` : '';
  let body;
  if (S.view === 'groups') body = renderGroupGrid(d, secs);
  else if (S.view === 'group1') body = renderOneGroup(d);
  else body = renderResourceGrid(d, S.view);
  return (draft ? renderStepper() : '') + toolbar + legend + body;
}


// ---------- шаги недели: что сделано и что дальше ----------
function renderStepper() {
  const w = S.week, cs = w.conflictSummary, at = S.att || { items: [], states: {} };
  const n = w.draft.length, att = at.items.filter((x) => x.sev !== 'info').length, st = at.states || {};
  const subs = (st.substitute || 0) + (st.subjectSwap || 0), canc = st.cancelled || 0;
  const pend = w.published ? w.pendingChanges.total : n;
  const steps = [
    { k: 'draft', t: 'Черновик', ok: n > 0, v: n ? plural(n, 'занятие', 'занятия', 'занятий') : 'пусто', act: n ? ['gen-open', 'Составить'] : ['prep-this', 'Подготовить'], tip: 'Составить: недостающее по нагрузке добавляется без окон, лишнее убирается. Закреплённые 🔒 не трогаются.' },
    { k: 'check', t: 'Проверка', ok: n > 0 && !cs.error, bad: cs.error > 0, v: cs.error ? plural(cs.error, 'ошибка', 'ошибки', 'ошибок') : cs.warn ? `${cs.warn} предупр.` : 'без ошибок', act: ['conflicts', 'Открыть'], tip: 'Ошибки блокируют публикацию: преподаватель или группа в двух местах, урок в нерабочее время.' },
    { k: 'att', t: 'Внимание', ok: n > 0 && !att, bad: at.items.some((x) => x.sev === 'err'), v: att ? plural(att, 'пункт', 'пункта', 'пунктов') : 'всё в порядке', act: ['att-open', 'Смотреть'], tip: 'Нагрузка недели, отставание до конца года, анкеты, настройка — одним списком.' },
    at.requests ? { k: 'subs', t: 'Замены', ok: false, bad: true, v: plural(at.requests, 'заявка', 'заявки', 'заявок'), act: ['rq-open', 'Ответить'], tip: 'Преподаватели сообщили, что не смогут провести занятия. Подберите замену или отклоните.' } : { k: 'subs', t: 'Замены', ok: true, v: subs || canc ? `замен ${subs}${canc ? `, не проведено ${canc}` : ''}` : 'нет', act: ['absence', 'Замена…'], tip: 'Заболел преподаватель — выберите его и дни: программа подберёт замены на все его уроки.' },
    { k: 'pub', t: 'Публикация', ok: !!w.published && !w.pendingChanges.total, v: w.published ? (pend ? `v${w.published.version} + ${pend} изм.` : `v${w.published.version}`) : 'не опубликовано', act: n && (!w.published || pend) ? ['publish', 'Опубликовать'] : null, tip: 'Опубликованную версию видят преподаватели (по своей ссылке) и журнал Kundoluk+.' },
    (() => { const v = kdVersion(), p = v && v.kundoluk, ok = !!p && !p.errors; return { k: 'kd', t: 'Kundoluk', ok, bad: !!p && p.errors > 0, v: p ? (ok ? `записано ${p.ok}` : `замечаний ${p.errors}`) : 'не записано', act: v && n ? ['kd-go', p ? 'Открыть' : 'Записать'] : null, tip: 'Опубликованная неделя записывается в Kundoluk через мост, в отдельный жүгүртмө каждой группы. Публикуете там вы сами.' }; })(),
  ];
  const next = steps.find((x) => !x.ok && x.act);
  return `<div class="stepper">${steps.map((x, i) => `<div class="step ${x.ok ? 'done' : x.bad ? 'bad' : ''} ${next === x ? 'next' : ''}" title="${esc(x.tip)}"><span class="num">${x.ok ? '✓' : i + 1}</span><div class="txt"><b>${x.t}</b><span>${esc(x.v)}</span></div>${x.act ? `<button class="btn sm ${next === x ? 'primary' : 'ghost'}" data-act="${x.act[0]}">${x.act[1]}</button>` : ''}</div>`).join('<i class="arr">›</i>')}</div>`;
}

function matchSearch(l, gm, tm) {
  const q = S.search.trim().toLowerCase();
  if (!q) return true;
  const g = gm.get(l.groupId) || {};
  return [g.code, l.subject, l.subjectFull, l.room, tNames(l.teacherIds, tm)].some((x) => String(x || '').toLowerCase().includes(q));
}

function lessonCard(l, d, gm, tm, opts = {}) {
  const cls = ['lesson'];
  const c = d.conf.get(l.id); if (c === 'error') cls.push('c-err'); else if (c === 'warn') cls.push('c-warn');
  if (d.marks[l.id] === 'added') cls.push('m-add'); else if (d.marks[l.id] === 'changed') cls.push('m-chg');
  if (S.flash.has(l.id)) cls.push('flash');
  if (S.selected === l.id) cls.push('sel');
  if (opts.ghost) cls.push('ghost');
  if (l.cancelled) cls.push('cancelled');
  const dim = S.search && !matchSearch(l, gm, tm) ? ' style="opacity:.3;--h:' + hueOf(l.subject) + '"' : ` style="--h:${hueOf(l.subject)}"`;
  const drag = d.draft && !opts.ghost ? 'draggable="true"' : '';
  const g = gm.get(l.groupId) || {};
  const tm2 = opts.rowTime !== undefined && l.start && l.start !== opts.rowTime ? `<span class="tm">${l.start}</span>` : '';
  return `<div class="${cls.join(' ')}" data-id="${l.id}" ${drag}${dim} title="${esc(l.subjectFull || l.subject)}${l.start ? ' · ' + l.start + '–' + l.end : ''}">
    <div class="l-sub">${esc(l.subject)}${l.subgroup ? `<span class="sg">${l.subgroup} п/г</span>` : ''}${l.locked ? '<span class="lock">🔒</span>' : ''}${tm2}</div>
    <div class="l-meta"><span class="l-t" ${l.substituteFor ? `title="Замена вместо: ${esc(tNames(l.substituteFor, tm))}"` : ''}>${l.substituteFor ? '<b class="subst">⇄</b> ' : ''}${esc(tNames(l.teacherIds, tm)) || '<i class="muted">без преп.</i>'}</span><span class="l-r">${esc(l.room)}</span></div></div>`;
}

const rowIndex = (g, start) => {
  const slots = g.slots || [];
  let i = slots.indexOf(start);
  if (i < 0 && start) { let best = 1e9; slots.forEach((s, k) => { const dd = Math.abs(toMin(s) - toMin(start)); if (dd < best) { best = dd; i = k; } }); }
  return i < 0 ? 0 : i;
};

function renderGroupGrid(d, secs) {
  const gm = G(), tm = T();
  const load = S.load;
  const planned = new Map();
  // план в парах: пары + дни П/О × пар в дне
  const dayPairs = (g) => dayHoursOf(g, S.settings) / (S.settings.hoursPerPair || 2);
  if (load) for (const r of load.rows) { const g = gm.get(r.groupId) || {}; const n = r.need && r.need.unit === 'day' ? r.weekPairs * dayPairs(g) : r.need && r.need.unit === 'none' ? 0 : (r.weekPairs ?? r.pairsPerWeek); planned.set(r.groupId, (planned.get(r.groupId) || 0) + n); }
  const cell = new Map(), practice = new Map(), count = new Map();
  for (const l of d.lessons) {
    const g = gm.get(l.groupId); if (!g) continue;
    if (l.allDay) { practice.set(l.groupId + '|' + l.day, l); if (l.kind !== 'practice') count.set(l.groupId, (count.get(l.groupId) || 0) + dayPairs(g)); continue; }
    const k = l.groupId + '|' + l.day + '|' + rowIndex(g, l.start);
    if (!cell.has(k)) cell.set(k, []); cell.get(k).push(l);
    count.set(l.groupId, (count.get(l.groupId) || 0) + 1);
  }
  // структура дня группы: сколько пар, где окна
  const limOf = (gid, day) => dayLimits(gm.get(gid), addDays(S.weekId, day), S.settings);
  const dayIdx = new Map();
  for (const k of cell.keys()) { const [gid, dd, pp] = k.split('|'); const kk = gid + '|' + dd; if (!dayIdx.has(kk)) dayIdx.set(kk, new Set()); dayIdx.get(kk).add(+pp); }
  const dayMark = (gid, day, p) => {
    const set = dayIdx.get(gid + '|' + day); if (!set || !set.size) return '';
    const mn = Math.min(...set), mx = Math.max(...set);
    if (p > mn && p < mx && !set.has(p)) return 'hole';
    const lim = limOf(gid, day);
    if (p === mx + 1 && set.size < lim.min) return 'short';
    if (p === mx && set.size > lim.max) return 'long';
    return '';
  };
  const ghosts = new Map();
  for (const l of d.removed) {
    const g = gm.get(l.groupId); if (!g || l.allDay) continue;
    const k = l.groupId + '|' + l.day + '|' + rowIndex(g, l.start);
    if (!ghosts.has(k)) ghosts.set(k, []); ghosts.get(k).push(l);
  }
  let html = '';
  const daysShown = S.dayF === 'all' ? [0, 1, 2, 3, 4, 5] : [+S.dayF];
  const plans = new Map(S.dir.groups.map((g) => [g.id, weekPlan(g, S.weekId, S.settings)]));
  // 1 и 2 смена — отдельными таблицами, чтобы строки пар совпадали по звонкам
  const shiftOf = (g) => { if (g.shiftManual) return g.shiftManual; if (g.ruleShift) return g.ruleShift; const m = String(g.bellName || '').match(/(\d)\D{0,3}смен/i); return m ? +m[1] : g.shift || 1; };
  const parts = [];
  for (const [sec, gsAll] of secs) {
    const by = new Map();
    for (const g of gsAll) { const k = shiftOf(g); if (!by.has(k)) by.set(k, []); by.get(k).push(g); }
    const ks = [...by.keys()].sort();
    for (const k of ks) parts.push([sec, ks.length > 1 ? `${sec} · ${k} смена` : sec, by.get(k)]);
  }
  for (const [sec, title, gsAll] of parts) {
    if (S.section !== 'all' && S.section !== sec) continue;
    const q = S.search.trim().toLowerCase();
    const gs = q ? gsAll.filter((g) => g.code.toLowerCase().includes(q) || d.lessons.some((l) => l.groupId === g.id && matchSearch(l, gm, tm))) : gsAll;
    if (!gs.length) continue;
    const N = Math.max(4, ...gs.map((g) => (g.slots || []).length));
    const tpl = gs[0].slots || [];
    html += `<div class="section-title">${esc(title)} <span class="badge">${plural(gs.length, 'группа', 'группы', 'групп')}</span></div>`;
    html += `<table class="grid gg"><thead><tr><th class="c-day">День</th><th class="c-pair">Пара</th>`;
    for (const g of gs) {
      const n = count.get(g.id) || 0, p = planned.get(g.id);
      const sp = g.slots && g.slots[0] ? groupSpan(g, S.settings.lessonMinutes || 80) : null;
      const shift = sp ? `${sp.start}–${sp.end}` : '';
      html += `<th class="gh"><div class="code"><a href="#" data-act="card-g" data-id="${g.id}" title="Карточка группы">${esc(g.code)}</a>${g.kundolukId ? '<span title="Связана с Kundoluk" class="badge acc">K</span>' : ''}</div><div class="nm" title="${esc(g.name || '')}${g.bellName ? ' · звонки: ' + esc(g.bellName) : ''}">${esc(g.name || '')}${shift ? ' · ' + shift : ''}${g.bellName ? ' 🔔' : ''}</div>
        ${p ? `<div class="meter ${n > p + (S.settings.topUpDays === false ? 0 : 2) ? 'over' : ''}" title="В расписании ${Math.round(n)} из ${Math.round(p)} пар по нагрузке (день П/О считается по часам)"><i style="width:${Math.min(100, (n / p) * 100)}%"></i></div>` : ''}</th>`;
    }
    html += '</tr></thead><tbody>';
    for (const day of daysShown) {
      for (let p = 0; p < N; p++) {
        html += `<tr class="${p === 0 ? 'day-start' : ''}">`;
        if (p === 0) html += `<th class="c-day" rowspan="${N}">${DAYS_SHORT[day]}<span class="dd">${fmtDM(addDays(S.weekId, day))}</span></th>`;
        html += `<th class="c-pair">${p + 1}<small>${tpl[p] || ''}</small></th>`;
        for (const g of gs) {
          const pr = practice.get(g.id + '|' + day);
          if (pr) {
            if (p === 0) {
              const c = d.conf.get(pr.id);
              const tr = pr.kind !== 'practice';
              html += `<td class="practice ${tr ? 'training' : pr.dual ? 'dual' : ''} ${c === 'error' ? 'c-err' : ''} ${d.marks[pr.id] ? 'm-' + (d.marks[pr.id] === 'added' ? 'add' : 'chg') : ''}" rowspan="${N}" data-id="${pr.id}" data-g="${g.id}" data-d="${day}" ${d.draft ? `data-act="edit" ${tr ? 'draggable="true"' : ''}` : ''} style="--h:${hueOf(pr.subject)}">${esc(pr.subject)}${pr.locked ? ' 🔒' : ''}<small>${tr ? 'производственное обучение · весь день' : pr.dual ? 'группа на предприятии' : 'производственная практика'}</small>${tr ? `<small><b>${esc(tNames(pr.teacherIds, tm)) || 'без мастера'}</b>${pr.room ? ' · ' + esc(pr.room) : ''}</small>` : ''}</td>`;
            }
            continue;
          }
          const stDay = (plans.get(g.id) || [])[day];
          if ((stDay === 'off' || stDay === 'holiday' || isAway(stDay)) && !dayIdx.has(g.id + '|' + day)) {
            if (p === 0) html += `<td class="dayoff" rowspan="${N}">${stDay === 'holiday' ? 'каникулы' : isAway(stDay) ? `${stDay === 'dual' ? 'дуальное: на предприятии' : 'П/П по графику'}<br><small>Ещё… → «Расставить П/П»</small>` : `не учится<br><small>${workDaysOf(g, S.settings).includes(day) ? 'по графику' : 'не рабочий день'}</small>`}</td>`;
            continue;
          }
          const k = g.id + '|' + day + '|' + p;
          const ls = (cell.get(k) || []).sort((a, b) => (a.subgroup || 0) - (b.subgroup || 0));
          const gh = ghosts.get(k) || [];
          const time = (g.slots || [])[p];
          const inSlot = p < (g.slots || []).length;
          const mk = ls.length ? '' : dayMark(g.id, day, p);
          const cnt = (dayIdx.get(g.id + '|' + day) || new Set()).size, lim = mk ? limOf(g.id, day) : null;
          html += `<td class="cell ${mk}" data-g="${g.id}" data-d="${day}" data-t="${time || ''}" ${mk === 'hole' ? 'title="Окно у группы"' : mk === 'short' ? `title="В этот день ${cnt} ${cnt === 1 ? 'пара' : 'пары'} — меньше ${lim.min}"` : ''}>${ls.map((l) => lessonCard(l, d, gm, tm, { rowTime: tpl[p] || '' })).join('')}${gh.map((l) => lessonCard(l, d, gm, tm, { ghost: true })).join('')}${mk === 'hole' ? '<span class="mk">окно</span>' : mk === 'short' ? `<span class="mk">${cnt} из ${lim.min}+</span>` : ''}${d.draft && inSlot && !ls.length ? '<button class="add" data-act="add" title="Добавить урок">+</button>' : ''}</td>`;
        }
        html += '</tr>';
      }
    }
    html += '</tbody></table>';
  }
  return html ? `<div class="gridwrap ${d.draft ? '' : 'ro'}">${html}</div>` : `<div class="empty-state"><h2>Ничего не найдено</h2></div>`;
}



// ---------- pl3service (СКУД лицея) ----------
function renderPl3Card() {
  const p = S.pl3;
  const last = p && p.last;
  return `<div class="card" style="margin-top:14px"><div class="hd"><h3>pl3service — СКУД лицея</h3><div class="spacer"></div>${p && p.configured ? `<span class="badge ok">подключено${p.url ? ' · ' + esc(p.url) : ''}</span>` : '<span class="badge">не подключено</span>'}</div><div class="bd">
    <p class="hint" style="margin-top:0"><b>Туда</b> — опубликованное расписание: pl3service по нему считает опоздания и ранний уход преподавателей, табель. <b>Оттуда</b> — кто сегодня не пришёл по СКУД: в окне «Замены» одной кнопкой.</p>
    ${p && p.configured ? `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button class="btn sm" data-act="pl3-send" ${S.week && S.week.published ? '' : 'disabled title="Сначала опубликуйте неделю"'}>⇪ Отправить неделю ${esc(weekLabel(S.weekId))}</button><button class="btn sm" data-act="pl3-staff">Кто сегодня не пришёл</button>
      <label class="check"><input type="checkbox" data-act="pl3-auto" ${S.settings.pl3AutoSend !== false ? 'checked' : ''}> отправлять автоматически после каждой публикации</label></div>
      ${last ? `<p class="hint">${last.error ? `<span class="st-over">Последняя отправка не удалась: ${esc(last.error)}</span>` : `Последняя отправка: ${new Date(last.at).toLocaleString('ru-RU')} — ${esc(weekLabel(last.weekId))}, уроков ${last.lessons}${(last.unmatched || []).length ? `. Не нашлись в СКУД: ${esc(last.unmatched.slice(0, 8).join(', '))}${last.unmatched.length > 8 ? '…' : ''} — сопоставьте в pl3service → Сотрудники` : ''}`}</p>` : ''}`
    : `<p class="hint">${p && p.demo ? 'В демо-версии связи нет.' : 'На сервере расписания задайте переменные <code>PL3_URL</code> (адрес pl3service) и <code>PL3_API_KEY</code> (тот же ключ, что <code>SCHEDULE_API_KEY</code> в pl3service), перезапустите — появятся кнопки.'}</p>`}
  </div></div>`;
}
async function loadStaffDay(box) {
  box.innerHTML = '<span class="spinner"></span>';
  try {
    const r = await api.pl3StaffDay();
    const bad = r.staff.filter((x) => x.teacherId && (x.status === 'absent' || x.status === 'late') && x.lessonsToday);
    const unk = r.staff.filter((x) => !x.teacherId && x.status === 'absent').length;
    box.innerHTML = bad.length ? `<div class="hint">По СКУД на ${esc(fmtDM(r.date))} (${DAYS_SHORT[r.day] || ''}):</div>${bad.map((x) => `<button class="btn sm ${x.status === 'absent' ? 'danger' : ''}" data-act="abs-pick" data-t="${x.teacherId}" data-day="${r.day}" data-w="${r.weekId}">${esc(x.short)} — ${x.status === 'absent' ? (x.reason ? 'нет (' + esc(x.reason) + ')' : 'не пришёл') : 'опоздал на ' + x.late + ' мин'} · уроков ${x.lessonsToday}</button>`).join(' ')}${unk ? `<div class="hint">Ещё ${unk} не пришедших не сопоставлены с преподавателями расписания.</div>` : ''}` : `<div class="note ok">По СКУД все преподаватели с уроками на сегодня на месте${r.scheduleLoaded ? '' : ' (в pl3service ещё нет расписания на сегодня — отправьте неделю)'}.</div>`;
  } catch (e) { box.innerHTML = `<div class="note err">${esc(e.message)}</div>`; }
}

// ---------- одна группа: неделя целиком, крупно ----------
function renderOneGroup(d) {
  const gm = G(), tm = T();
  const gs = S.dir.groups.filter((g) => !g.inactive).sort((a, b) => a.code.localeCompare(b.code, 'ru', { numeric: true }));
  if (!gs.length) return '<div class="empty-state"><h2>Нет групп</h2></div>';
  if (!S.oneG || !gm.get(S.oneG)) S.oneG = gs[0].id;
  const g = gm.get(S.oneG), i = gs.indexOf(g);
  const slots = g.slots && g.slots.length ? g.slots : ['08:00', '09:30', '11:00', '12:30'];
  const lm = S.settings.lessonMinutes || 80;
  const plan = weekPlan(g, S.weekId, S.settings);
  const ls = d.lessons.filter((l) => l.groupId === g.id);
  const rows = S.load ? S.load.rows.filter((r) => r.groupId === g.id && r.need && r.need.unit !== 'none') : [];
  let html = `<div class="one-hd"><button class="btn" data-act="one-g" data-v="${gs[(i - 1 + gs.length) % gs.length].id}">‹</button>
    <select class="inp" data-act="one-sel">${gs.map((x) => `<option value="${x.id}" ${x.id === g.id ? 'selected' : ''}>${esc(x.code)}${x.name ? ' — ' + esc(x.name) : ''}</option>`).join('')}</select>
    <button class="btn" data-act="one-g" data-v="${gs[(i + 1) % gs.length].id}">›</button>
    <span class="hint">${esc(g.bellName || '')} · ${slots.map((t) => t).join(', ')}</span><div class="spacer"></div>
    ${d.draft ? `<button class="btn sm" data-act="card-g" data-id="${g.id}">Карточка группы</button>` : ''}</div>
  <div class="one-wrap"><table class="grid one"><thead><tr><th class="c-pair">Пара</th>`;
  const dayCnt = [];
  for (let day = 0; day < 6; day++) {
    const dl = ls.filter((l) => l.day === day);
    const whole = dl.find((l) => l.allDay);
    const n = whole ? null : new Set(dl.filter((l) => !l.allDay).map((l) => l.start)).size;
    dayCnt.push({ whole, n, st: plan[day] });
    const lim = dayLimits(g, addDays(S.weekId, day), S.settings);
    const bad = n != null && n > 0 && (n < lim.min || n > lim.max);
    html += `<th>${DAYS[day]} <span class="muted">${fmtDM(addDays(S.weekId, day))}</span><div class="dcnt ${bad ? 'bad' : n ? 'ok' : ''}">${whole ? esc(whole.subject) + ' — весь день' : plan[day] !== 'study' && !n ? (plan[day] === 'holiday' ? 'каникулы' : plan[day] === 'practice' ? 'П/П' : plan[day] === 'dual' ? 'на предприятии' : 'нет занятий') : n ? plural(n, 'пара', 'пары', 'пар') : 'нет пар'}</div></th>`;
  }
  html += '</tr></thead><tbody>';
  for (let p = 0; p < slots.length; p++) {
    html += `<tr><th class="c-pair">${p + 1}<small>${slots[p]}–${slotEnd(g, slots[p], lm)}</small></th>`;
    for (let day = 0; day < 6; day++) {
      const dc = dayCnt[day];
      if (dc.whole) { if (p === 0) { const pr = dc.whole; html += `<td class="practice ${pr.kind !== 'practice' ? 'training' : pr.dual ? 'dual' : ''}" rowspan="${slots.length}" data-id="${pr.id}" data-g="${g.id}" data-d="${day}" ${d.draft ? `data-act="edit" ${pr.kind !== 'practice' ? 'draggable="true"' : ''}` : ''} style="--h:${hueOf(pr.subject)}">${esc(pr.subject)}<small>${esc(tNames(pr.teacherIds, tm))}</small></td>`; } continue; }
      const cl = ls.filter((l) => !l.allDay && l.day === day && l.start === slots[p]).sort((a, b) => (a.subgroup || 0) - (b.subgroup || 0));
      const idx = [...new Set(ls.filter((l) => !l.allDay && l.day === day).map((l) => slots.indexOf(l.start)).filter((x) => x >= 0))];
      const hole = !cl.length && idx.length && p > Math.min(...idx) && p < Math.max(...idx);
      html += `<td class="cell ${hole ? 'hole' : ''}" data-g="${g.id}" data-d="${day}" data-t="${slots[p]}">${cl.map((l) => lessonCard(l, d, gm, tm, {})).join('')}${hole ? '<span class="mk">окно</span>' : ''}${d.draft && !cl.length ? '<button class="add" data-act="add" title="Добавить урок">+</button>' : ''}</td>`;
    }
    html += '</tr>';
  }
  html += '</tbody></table></div>';
  if (rows.length) {
    html += `<div class="card" style="margin-top:12px"><div class="hd"><h3>Нагрузка группы на неделю</h3><span class="hint">перетащите урок: зелёный — свободно, синий — поменять местами, жёлтый — появится окно, красный — преподаватель или кабинет занят</span></div><div class="bd"><div class="need-chips">${rows.map((r) => { const st = r.scheduled < r.weekPairs ? 'under' : r.scheduled > r.weekPairs ? 'over' : 'ok'; return `<span class="nchip ${st}" title="${esc(tNames(r.teacherIds, tm))}">${esc(r.subject)}${r.subgroup ? ` (${r.subgroup} п/г)` : ''} <b>${r.scheduled}/${r.weekPairs}</b>${r.need.unit === 'day' ? ' дн.' : ''}</span>`; }).join('')}</div></div></div>`;
  }
  return html;
}

function renderResourceGrid(d, kind) {
  const gm = G(), tm = T();
  const rows = new Map();
  const keyOf = (l) => (kind === 'teachers' ? l.teacherIds || [] : l.room ? [l.room] : []);
  for (const l of d.lessons) {
    if (l.allDay && (l.kind === 'practice' || (kind === 'rooms' && !l.room))) continue;
    if (S.section !== 'all' && (gm.get(l.groupId) || {}).section !== S.section) continue;
    for (const k of keyOf(l)) { if (!rows.has(k)) rows.set(k, []); rows.get(k).push(l); }
  }
  if (kind === 'teachers' && S.load) for (const t of S.load.teachers) if (!rows.has(t.teacherId) && t.planned) rows.set(t.teacherId, []);
  const q = S.search.trim().toLowerCase();
  const nameOf = (k) => (kind === 'teachers' ? (tm.get(k) || {}).short || '?' : k);
  let keys = [...rows.keys()].sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'ru', { numeric: true }));
  if (q) keys = keys.filter((k) => nameOf(k).toLowerCase().includes(q) || rows.get(k).some((l) => matchSearch(l, gm, tm)));
  const loadBy = new Map(S.load ? S.load.teachers.map((t) => [t.teacherId, t]) : []);
  let html = `<div class="gridwrap ${d.draft ? '' : 'ro'}"><table class="grid wide"><thead><tr><th class="c-name">${kind === 'teachers' ? 'Преподаватель' : 'Кабинет'}</th>${DAYS.map((x, i) => `<th>${x} <span class="muted">${fmtDM(addDays(S.weekId, i))}</span></th>`).join('')}<th>${kind === 'teachers' ? 'Пар / план' : 'Пар'}</th></tr></thead><tbody>`;
  for (const k of keys) {
    const ls = rows.get(k);
    const t = kind === 'teachers' ? tm.get(k) || {} : null;
    const uniq = new Set(ls.filter((l) => !l.allDay).map((l) => l.day + '|' + l.start + '|' + l.subject + '|' + l.room)).size;
    const lt = loadBy.get(k);
    const sub = kind === 'teachers' ? `<small>${esc(t.full || '')}${t.room ? ' · каб. ' + esc(t.room) : ''}</small>` : '';
    html += `<tr><td class="c-name">${esc(nameOf(k))}${sub}</td>`;
    for (let day = 0; day < 6; day++) {
      const st = (l) => (l.allDay ? groupSpan(gm.get(l.groupId) || {}).s : toMin(l.start));
      const dl = ls.filter((l) => l.day === day).sort((a, b) => st(a) - st(b));
      const av = t ? availOf(t, day) : null, off = av === 'off';
      html += `<td class="dcell ${off ? 'off' : ''}" ${off ? 'title="Не приходит в этот день"' : ''}>${av && !off ? `<small class="muted">${esc(availLabel(av))}</small>` : ''}${off && !dl.length ? '<small class="muted">не приходит</small>' : ''}${dl.map((l) => {
        const c = d.conf.get(l.id);
        const g = gm.get(l.groupId) || {};
        const other = kind === 'teachers' ? (l.room || '') : tNames(l.teacherIds, tm);
        const sp = l.allDay ? groupSpan(g) : null;
        return `<div class="chip ${c === 'error' ? 'c-err' : c === 'warn' ? 'c-warn' : ''} ${S.flash.has(l.id) ? 'flash' : ''}" style="--h:${hueOf(l.subject)}" data-id="${l.id}" ${d.draft ? 'data-act="edit"' : ''} title="${esc(l.subject)} · ${esc(g.code)} · ${sp ? 'весь день ' + sp.start + '–' + sp.end : l.start + '–' + l.end}"><b>${sp ? 'день' : l.start}</b>${esc(g.code)}<span>${esc(l.subject)}${other ? ' · ' + esc(other) : ''}</span></div>`;
      }).join('')}</td>`;
    }
    const st = lt ? (uniq > lt.planned ? 'st-over' : uniq < lt.planned ? 'st-under' : 'st-ok') : '';
    html += `<td class="loadcell"><span class="${st}">${uniq}</span>${lt ? ' / ' + lt.planned : ''}</td></tr>`;
  }
  html += '</tbody></table></div>';
  if (keys.length) return html;
  if (S.search.trim() || S.section !== 'all') return '<div class="empty-state"><h2>Ничего не найдено</h2><p>Измените поиск или выберите «Все разделы».</p></div>';
  return kind === 'rooms'
    ? '<div class="empty-state"><h2>Кабинеты у занятий не указаны</h2><p>Впишите кабинет преподавателю в его карточке — новые занятия получат его сами.</p><button class="btn primary" data-act="goto-dir" data-dir="teachers">Открыть преподавателей</button></div>'
    : '<div class="empty-state"><h2>Занятий пока нет</h2></div>';
}

// ---------- проверка ----------
function renderDrawer() {
  const dr = $('#drawer');
  dr.classList.toggle('open', S.conflictsOpen && S.tab === 'draft');
  if (!S.conflictsOpen) return;
  if (S.drawerMode === 'att') {
    const at = S.att || { items: [] };
    const SEV = { err: 'error', warn: 'warn', info: 'info' };
    const areas = [...new Set(at.items.map((x) => x.area))];
    dr.innerHTML = `<div class="hd"><h3>Что требует внимания</h3><button class="btn ghost" data-act="conflicts">✕</button></div>
      <div class="filters"><button class="btn sm primary">Внимание <span class="badge">${at.items.length}</span></button><button class="btn sm" data-act="drawer-mode" data-v="conf">Конфликты уроков <span class="badge ${S.week.conflictSummary.error ? 'err' : ''}">${S.week.conflicts.length}</span></button></div>
      <div class="bd">${at.items.length ? areas.map((a) => `<div class="att-area">${esc(a)}</div>` + at.items.filter((x) => x.area === a).map((x) => `<div class="citem"><span class="sev ${SEV[x.sev]}"></span><div style="flex:1">${esc(x.text)}</div>${x.action ? `<button class="btn sm" data-act="${x.action.act}" ${x.action.dir ? `data-dir="${x.action.dir}"` : ''} ${x.action.tab ? `data-v="${x.action.tab}"` : ''}>${{ 'goto-dir': 'Открыть', 'goto-load': 'К нагрузке', 'pl-goto': 'К плану', 'goto-set': 'Настроить', 'gen-open': 'Составить', 'rq-open': 'Ответить', 'day-open': 'Отметить', 'ar-errors': 'Исправить', 'goto-grp': 'Открыть', conflicts: 'Показать', tab: 'Открыть' }[x.action.act] || '→'}</button>` : ''}</div>`).join('')).join('') : '<div class="note ok">Всё в порядке 👍</div>'}</div>`;
    return;
  }
  const cs = S.week.conflicts;
  const list = cs.filter((c) => S.cFilter === 'all' || c.severity === S.cFilter);
  const s = S.week.conflictSummary;
  dr.innerHTML = `<div class="hd"><h3>Проверка расписания</h3><button class="btn ghost" data-act="conflicts">✕</button></div>
   <div class="filters"><button class="btn sm" data-act="drawer-mode" data-v="att">Внимание <span class="badge">${(S.att || { items: [] }).items.length}</span></button><button class="btn sm primary">Конфликты уроков</button></div>
   <div class="filters">${[['all', 'Все', cs.length, ''], ['error', 'Ошибки', s.error, 'err'], ['warn', 'Предупр.', s.warn, 'warn'], ['info', 'Инфо', s.info, '']].map(([k, n, c, cl]) => `<button class="btn sm ${S.cFilter === k ? 'primary' : ''}" data-act="cfilter" data-v="${k}">${n} <span class="badge ${cl}">${c}</span></button>`).join('')}</div>
   <div class="bd">${list.length ? list.slice(0, 400).map((c) => `<div class="citem" data-act="goto" data-ids="${c.lessonIds.join(',')}"><span class="sev ${c.severity}"></span><div>${esc(c.msg)}</div></div>`).join('') : '<div class="note ok">Конфликтов нет 👍</div>'}
   <p class="hint" style="padding:8px">Ошибки: преподаватель/группа в двух местах, нерабочий день. Предупреждения: кабинет занят дважды${S.settings.strictRooms ? '' : ' (строгая проверка кабинетов выключена в настройках)'}, больше N пар в день, уроки в день практики. Инфо: объединённые занятия (поток) и уроки без преподавателя.</p></div>`;
}

// ---------- редактор урока ----------
function busyMaps(lessons, excludeId, day, start, groupId, allDay) {
  const gm = G();
  const lm = S.settings.lessonMinutes || 80;
  const g0 = gm.get(groupId) || {};
  let s, e;
  if (allDay) { const sp = groupSpan(g0, lm); s = sp.s; e = sp.e; } else { s = toMin(start); e = toMin(slotEnd(g0, start, lm)); }
  const teachers = new Map(), rooms = new Map();
  for (const l of lessons) {
    if (l.id === excludeId || l.cancelled || l.day !== +day || (l.allDay && l.kind === 'practice')) continue;
    const g = gm.get(l.groupId) || {};
    let a1, a2;
    if (l.allDay) { const sp = groupSpan(g, lm); a1 = sp.s; a2 = sp.e; } else { a1 = toMin(l.start); a2 = l.end ? toMin(l.end) : a1 + lm; }
    if (!overlaps(a1, a2, s, e)) continue;
    for (const t of l.teacherIds || []) teachers.set(t, g.code);
    if (l.room) rooms.set(l.room, g.code);
  }
  return { teachers, rooms };
}

function openEditor(init) {
  const l = init.id ? { ...S.week.draft.find((x) => x.id === init.id) } : { groupId: init.groupId, day: +init.day, start: init.start, subject: '', teacherIds: [], room: '', subgroup: 0, locked: false };
  const gm = G();
  const loadRows = S.load ? S.load.rows : null;
  // режим Kundoluk: предмет выбирается из нагрузки группы (строка нагрузки = предмет + преподаватель)
  const kdMode = strict() && loadRows && (gm.get(l.groupId) || {}).kundolukId;
  const subjects = [...new Set([...S.week.draft.map((x) => x.subject), ...subjectList().map((x) => x.short)])].sort();
  const rooms = [...new Set([...S.dir.rooms.map((r) => r.name), ...S.week.draft.map((x) => x.room).filter(Boolean)])].sort((a, b) => a.localeCompare(b, 'ru', { numeric: true }));
  openModal(`<div class="hd"><h3>${init.id ? 'Урок' : 'Новый урок'}</h3>${l.source ? `<span class="badge">${{ excel: 'из Excel', auto: 'автогенерация', manual: 'вручную', copy: 'копия' }[l.source] || l.source}</span>` : ''}</div>
  <div class="bd" id="ed">
    <div class="row3">
      <div class="field"><label>Группа</label><select class="inp" name="groupId">${S.dir.groups.filter((g) => !g.inactive || g.id === l.groupId).sort((a, b) => a.code.localeCompare(b.code)).map((g) => `<option value="${g.id}" ${g.id === l.groupId ? 'selected' : ''}>${esc(g.code)}</option>`).join('')}</select></div>
      <div class="field"><label>День</label><select class="inp" name="day">${DAYS.map((d, i) => `<option value="${i}" ${i === +l.day ? 'selected' : ''}>${d}</option>`).join('')}</select></div>
      <div class="field"><label>Время</label><select class="inp" name="start"></select><input class="inp" name="customStart" type="time" value="08:00" style="display:none"></div>
    </div>
    ${kdMode ? '<div class="field"><label>Предмет (из нагрузки Kundoluk)</label><select class="inp" name="loadRowId"></select></div>' : `<div class="field"><label>Предмет</label><input class="inp" name="subject" list="dl-subj" value="${esc(l.subject)}" placeholder="Напр.: Алгебра, П/О, Ф/В, П/П (практика на весь день)" autocomplete="off"><datalist id="dl-subj">${subjects.map((s) => `<option value="${esc(s)}">`).join('')}</datalist></div>`}
    <div class="row2">
      <div class="field"><label>Преподаватель</label><select class="inp" name="t1"></select></div>
      <div class="field"><label>2-й преподаватель <span class="muted">(необязательно)</span></label><select class="inp" name="t2"></select></div>
    </div>
    <div class="row2">
      <div class="field"><label>Кабинет</label><input class="inp" name="room" list="dl-rooms" value="${esc(l.room)}" autocomplete="off"><datalist id="dl-rooms">${rooms.map((r) => `<option value="${esc(r)}">`).join('')}</datalist></div>
      <div class="field"><label>Подгруппа</label><select class="inp" name="subgroup">${[[0, 'Вся группа'], [1, '1 подгруппа'], [2, '2 подгруппа']].map(([v, n]) => `<option value="${v}" ${+l.subgroup === v ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    </div>
    <label class="check"><input type="checkbox" name="locked" ${l.locked ? 'checked' : ''}> 🔒 Закрепить (автогенерация не будет двигать)</label>
    <div id="ed-note"></div>
    ${init.id ? `<div class="subst-box">${l.cancelled ? `<div class="note warn">✕ Не проведён: ${esc(l.cancelled.reason || '')} — часы не засчитаны, догоняются в следующие недели <button class="btn sm" data-act="cancel-undo" data-id="${l.id}">Проведён</button></div>` : ''}${l.substituteFor ? `<div class="note">⇄ Замена вместо <b>${esc(tNames(l.substituteFor))}</b> <button class="btn sm" data-act="sub-undo" data-id="${l.id}">Вернуть</button></div>` : ''}<button class="btn sm" data-act="sub-find" data-id="${l.id}">🔁 Найти замену</button> ${l.cancelled ? '' : `<input class="inp" id="cancel-why" placeholder="Причина (болеет, командировка…)" style="width:220px"> <button class="btn sm" data-act="cancel-do" data-id="${l.id}" title="Часы не засчитаются — программа догонит их в следующие недели">✕ Не проведён</button>`}<div id="ed-subs"></div></div>` : ''}
  </div>
  <div class="ft">${init.id ? '<button class="btn danger" data-act="ed-del" style="margin-right:auto">Удалить</button>' : ''}<button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="ed-save">Сохранить</button></div>`);
  const ed = $('#ed');
  const f = (n) => ed.querySelector(`[name=${n}]`);
  const rowOf = () => (kdMode && f('loadRowId') ? loadRows.find((r) => r.id === f('loadRowId').value) : null);
  const isWhole = () => { const r = rowOf(); return r ? r.kind !== 'lesson' : /^П\/[ПО]$/i.test((f('subject') || {}).value || '') || !!l.allDay && !f('subject'); };
  const fillRows = () => {
    if (!kdMode) return;
    const gid = f('groupId').value;
    const rs = loadRows.filter((r) => r.groupId === gid);
    // какие предметы группе ещё нужно поставить и свободен ли их преподаватель в это время
    const g = gm.get(gid) || {};
    const day = +f('day').value, st = f('start').value && f('start').value !== '__custom' ? f('start').value : (l.start || (g.slots || [])[0]);
    const info = rs.map((r) => {
      const whole = r.kind !== 'lesson';
      const bm = busyMaps(S.week.draft, l.id, day, st, gid, whole);
      const busyIn = (r.teacherIds || []).map((t) => bm.teachers.get(t)).find(Boolean);
      const lm = S.settings.lessonMinutes || 80;
      const sp = whole ? groupSpan(g, lm) : { s: toMin(st || '08:00'), e: toMin(slotEnd(g, st || '08:00', lm)) };
      const away = (r.teacherIds || []).some((t) => !canTeach(S.dir.teachers.find((x) => x.id === t), day, sp.s, sp.e));
      const left = r.need && r.need.unit !== 'none' ? r.weekPairs - r.scheduled : 0;
      return { r, busyIn, away, left };
    }).sort((a, b) => (b.left > 0) - (a.left > 0) || (!a.busyIn && !a.away ? 0 : 1) - (!b.busyIn && !b.away ? 0 : 1) || b.left - a.left);
    const best = info.find((x) => x.left > 0 && !x.busyIn && !x.away) || info.find((x) => x.left > 0) || info[0];
    const cur = f('loadRowId').value || l.loadRowId || (rs.find((r) => r.subject === l.subject) || {}).id || (!l.id && best ? best.r.id : '');
    f('loadRowId').innerHTML = rs.length ? info.map(({ r, busyIn, away, left }) => `<option value="${r.id}" ${r.id === cur ? 'selected' : ''}>${left > 0 ? '● ' : ''}${esc(r.subject)}${r.subgroup ? ' (подгр. ' + r.subgroup + ')' : ''} — ${esc(tNames(r.teacherIds)) || 'вакансия'}${r.need && r.need.unit !== 'none' ? ` · ${left > 0 ? 'нужно ещё ' + left : 'план выполнен'} (${r.scheduled}/${r.weekPairs})` : ''}${busyIn ? ' · занят: ' + busyIn : away ? ' · не приходит' : ''}</option>`).join('') : '<option value="">У группы нет нагрузки в Kundoluk</option>';
    if (!f('loadRowId').dataset.init && !l.id) { const r = rowOf(); if (r) { f('t1').value = (r.teacherIds || [])[0] || ''; if (r.room) f('room').value = r.room; } }
    f('loadRowId').dataset.init = '1';
  };
  const fillTimes = () => {
    const g = gm.get(f('groupId').value) || {};
    const lm = S.settings.lessonMinutes || 80;
    const times = [...new Set([...(g.slots || []), ...(l.start ? [l.start] : [])])].sort();
    f('start').innerHTML = (isWhole() ? '<option value="">Весь день</option>' : '') + times.map((t, i) => `<option value="${t}" ${t === (f('start').dataset.v || l.start) ? 'selected' : ''}>${(g.slots || []).indexOf(t) >= 0 ? (g.slots.indexOf(t) + 1) + ' пара · ' : ''}${t}–${slotEnd(g, t, lm)}</option>`).join('') + '<option value="__custom">Другое время…</option>';
    f('start').disabled = isWhole();
  };
  const fillTeachers = () => {
    const gid = f('groupId').value;
    const row = rowOf();
    const subj = row ? row.subject : f('subject').value.trim();
    const bm = busyMaps(S.week.draft, l.id, f('day').value, f('start').value || (gm.get(gid) || {}).slots?.[0] || '08:00', gid, isWhole());
    const rec = row ? row.teacherIds || [] : loadRows ? loadRows.filter((r) => r.groupId === gid && (!subj || r.subject === subj)).flatMap((r) => r.teacherIds) : [];
    const recSet = new Set(rec);
    const opts = (sel) => {
      const all = [...S.dir.teachers].filter((t) => !strict() || t.kundolukId || recSet.has(t.id)).sort((a, b) => (recSet.has(b.id) - recSet.has(a.id)) || a.short.localeCompare(b.short, 'ru'));
      return '<option value="">— нет —</option>' + all.map((t) => {
        const b = bm.teachers.get(t.id);
        const lbl = `${recSet.has(t.id) ? '★ ' : ''}${t.short}${b ? ' — занят(а): ' + b : ''}${!b && !canTeach(t, +f('day').value, ...(() => { const g = gm.get(gid) || {}; const lm = S.settings.lessonMinutes || 80; if (isWhole()) { const sp = groupSpan(g, lm); return [sp.s, sp.e]; } const st = f('start').value && f('start').value !== '__custom' ? f('start').value : (g.slots || ['08:00'])[0]; return [toMin(st), toMin(slotEnd(g, st, lm))]; })()) ? ' — не приходит (явка)' : ''}`;
        return `<option value="${t.id}" ${t.id === sel ? 'selected' : ''}>${esc(lbl)}</option>`;
      }).join('');
    };
    const v1 = f('t1').value || l.teacherIds[0] || '', v2 = f('t2').value || l.teacherIds[1] || '';
    f('t1').innerHTML = opts(v1); f('t2').innerHTML = opts(v2);
    // заметки
    const notes = [];
    const b1 = bm.teachers.get(f('t1').value); if (b1) notes.push(`<div class="note err">Преподаватель в это время ведёт ${esc(b1)}</div>`);
    const rb = bm.rooms.get(f('room').value.trim()); if (rb && rb !== (gm.get(gid) || {}).code) notes.push(`<div class="note warn">Кабинет ${esc(f('room').value)} в это время занят: ${esc(rb)}</div>`);
    const whole = isWhole();
    const occ = S.week.draft.filter((x) => x.id !== l.id && x.groupId === gid && x.day === +f('day').value && (whole || x.allDay || x.start === f('start').value) && (whole || x.allDay || +f('subgroup').value === 0 || !x.subgroup || x.subgroup === +f('subgroup').value));
    if (occ.length) notes.push(`<div class="note warn">${whole ? 'В этот день у группы уже есть' : 'У группы в эту пару уже есть'}: ${occ.map((x) => esc(x.subject) + (x.start ? ' ' + x.start : '')).join(', ')}</div>`);
    const lr = row || (loadRows && subj ? loadRows.find((r) => r.groupId === gid && r.subject === subj) : null);
    if (lr && lr.need && lr.need.taught != null) notes.push(`<div class="note">${esc(lr.subjectFull || lr.subject)}: ${lr.hoursYear} ч/год, прочитано ≈${lr.need.taught} ч, осталось ${lr.need.remaining} ч → на эту неделю ${lr.weekPairs} ${UNIT[lr.need.unit]}, в черновике ${lr.scheduled}${lr.room ? ', обычно каб. ' + esc(lr.room) : ''}</div>`);
    else if (lr) notes.push(`<div class="note">По нагрузке: ${esc(subj)} — ${lr.weekPairs ?? lr.pairsPerWeek} пар/нед, в черновике ${lr.scheduled}${lr.room ? ', обычно каб. ' + esc(lr.room) : ''}</div>`);
    $('#ed-note').innerHTML = notes.join('');
  };
  fillRows(); fillTimes(); fillTeachers();
  ed.addEventListener('change', (e) => {
    if (e.target.name === 'start') f('customStart').style.display = e.target.value === '__custom' ? '' : 'none';
    if (e.target.name === 'groupId') { fillRows(); fillTimes(); }
    if (e.target.name === 'day' || e.target.name === 'start') fillRows();
    if (e.target.name === 'loadRowId') {
      const r = rowOf();
      if (r) { f('t1').value = (r.teacherIds || [])[0] || ''; if (r.room && !f('room').value) f('room').value = r.room; if (r.subgroup) f('subgroup').value = r.subgroup; }
      fillTimes();
    }
    if (e.target.name === 'subject') fillTimes();
    if (e.target.name === 'subject' && loadRows) {
      const rows = loadRows.filter((r) => r.groupId === f('groupId').value && r.subject === f('subject').value.trim());
      if (rows.length === 1) { f('t1').value = rows[0].teacherIds[0] || ''; if (rows[0].room && !f('room').value) f('room').value = rows[0].room; }
    }
    fillTeachers();
  });
  ed.addEventListener('input', (e) => { if (e.target.name === 'room') fillTeachers(); });
  S._edit = { l, read: () => {
    const r = rowOf();
    const whole = isWhole();
    return { ...l, groupId: f('groupId').value, day: +f('day').value, allDay: whole, start: whole ? null : f('start').value === '__custom' ? f('customStart').value : f('start').value, subject: r ? r.subject : f('subject').value.trim(), loadRowId: r ? r.id : kdMode ? null : l.loadRowId || null, teacherIds: [f('t1').value, f('t2').value].filter(Boolean), room: f('room').value.trim(), subgroup: +f('subgroup').value, locked: f('locked').checked };
  } };
  setTimeout(() => (f('subject') || f('loadRowId')).focus(), 50);
}

// ---------- публикация ----------
async function openPublish() {
  const p = await act(() => api.publishPreview(S.weekId));
  if (!p) return;
  let kd = '';
  if (api.mode !== 'local') {
    const plan = await api.kundolukPlan(S.weekId, 'draft').catch(() => null);
    const stat = plan ? `готово к записи ${plan.ready} из ${plan.total} уроков${plan.problems.length ? ` (${esc(plan.problems[0].msg)}${plan.problems.length > 1 ? ' и др.' : ''})` : ''}` : '';
    if (!KD.loggedIn()) kd = `<div class="note">Kundoluk: <a href="#" data-act="kd-connect">войдите через «⚡»</a>, чтобы публикация сразу шла в Kundoluk.${stat ? ' ' + stat + '.' : ''}</div>`;
    else kd = `<div class="note">Kundoluk: ${stat}. После публикации запишите неделю туда: шаг «Kundoluk» → «Записать».</div>`;
  }
  const gm = G(), tm = T();
  const lbl = (l) => `${esc((gm.get(l.groupId) || {}).code)} · ${DAYS_SHORT[l.day]} ${l.allDay ? 'весь день' : l.start}`;
  const what = (l) => `${esc(l.subject)}${l.teacherIds && l.teacherIds.length ? ' (' + esc(tNames(l.teacherIds, tm)) + ')' : ''}${l.room ? ' ' + esc(l.room) : ''}`;
  const lines = [
    ...p.diff.changed.map((c) => `<div class="diffl"><span class="tag chg">изм.</span> <span class="k">${lbl(c.after)}:</span> ${what(c.before)} → <b>${what(c.after)}</b></div>`),
    ...p.diff.added.map((l) => `<div class="diffl"><span class="tag add">+</span> <span class="k">${lbl(l)}:</span> ${what(l)}</div>`),
    ...p.diff.removed.map((l) => `<div class="diffl"><span class="tag del">−</span> <span class="k">${lbl(l)}:</span> <s>${what(l)}</s></div>`),
  ];
  const first = !p.prevVersion;
  openModal(`<div class="hd"><h3>Публикация: ${esc(weekLabel(S.weekId))}</h3></div><div class="bd">
    ${first ? `<div class="note">Первая публикация недели — будет опубликовано ${plural(S.week.draft.length, 'занятие', 'занятия', 'занятий')}.</div>` : `<div class="kpis"><div class="kpi"><b>${p.diff.changed.length}</b><span>изменено</span></div><div class="kpi"><b>${p.diff.added.length}</b><span>добавлено</span></div><div class="kpi"><b>${p.diff.removed.length}</b><span>удалено</span></div><div class="kpi"><b>v${p.prevVersion + 1}</b><span>новая версия</span></div></div>
    <div style="max-height:260px;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:6px 10px">${lines.slice(0, 300).join('') || '<span class="muted">Нет изменений</span>'}</div>`}
    ${p.conflicts.error ? `<div class="note err"><b>${p.conflicts.error} ошибок в расписании.</b> ${p.errors.slice(0, 4).map((c) => esc(c.msg)).join('; ')}${p.conflicts.error > 4 ? '…' : ''}</div><label class="check"><input type="checkbox" id="pub-force"> Опубликовать несмотря на ошибки</label>` : p.conflicts.warn ? `<div class="note warn">${plural(p.conflicts.warn, 'предупреждение', 'предупреждения', 'предупреждений')} (кабинеты, лимиты) — публикации не мешают.</div>` : '<div class="note ok">Конфликтов нет.</div>'}
    ${kd}
    <div class="field" style="margin-top:10px"><label>Комментарий к версии</label><input class="inp" id="pub-note" placeholder="Напр.: замена Асанбаевой во вторник"></div>
  </div><div class="ft"><button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="pub-do">Опубликовать</button></div>`);
}

// ---------- автогенерация ----------
function openGenerate() {
  const secs = sectionsOf(S.dir.groups.filter((g) => !g.inactive && (g.slots || []).length));
  const o = S.genOpts || { mode: 'fill', days: [0, 1, 2, 3, 4, 5], iterations: 80000, sections: [...secs.keys()], seed: 1 };
  S.genOpts = o;
  openModal(`<div class="hd"><h3>⚡ Составить расписание</h3></div><div class="bd" id="gen">
    <p style="margin-top:0">Каждый учебный день группы — один блок пар подряд с 1-й пары смены, <b>без окон</b>. Сколько пар в какой день — ровно по нагрузке недели. Учитываются звонки, явка и занятость преподавателей и кабинетов. Закреплённые 🔒 не трогаются. Результат сначала покажется здесь, потом — «Применить».</p>
    ${S.dir.groups.some((x) => !x.inactive && (x.maxPairs || x.minPairs || x.ruleMaxPairs)) || (S.settings.maxPairsByDay || []).some(Boolean) ? '<p class="hint">У части групп или дней заданы свои пределы пар — они важнее общих.</p>' : ''}
    <div class="row3"><div class="field"><label>Пар в день у группы: от</label><input class="inp" type="number" min="1" max="6" name="minP" value="${S.settings.minPairsPerDay || 3}"></div><div class="field"><label>до</label><input class="inp" type="number" min="1" max="8" name="maxP" value="${S.settings.maxPairsPerDay || 4}"></div>
    <div class="field"><label>Качество</label><select class="inp" name="iter">${[['30000', 'Быстро (~1 с)'], ['80000', 'Обычно (~2 с)'], ['best', 'Лучшее из 4 вариантов (~8 с)']].map(([v, n]) => `<option value="${v}" ${String(o.quality || '80000') === v ? 'selected' : ''}>${n}</option>`).join('')}</select></div></div>
    <details class="adv"><summary>Дополнительно: режим, разделы, дни, качество</summary>
    <p class="hint">Расставляет занятия по <b>нагрузке${strict() ? ' Kundoluk' : ''}</b>${strict() ? ': сколько на эту неделю — по часам в год минус уже прочитанные' : ''} (вкладка «Нагрузка»). П/О — целым днём, время пар — по звонкам группы; занятость преподавателей и кабинетов считается по реальному времени (конец 4-й пары 1 смены пересекается с началом 2 смены), плюс выходные дни преподавателей, дни практики П/П, лимит пар в день, окна и равномерность. Закреплённые 🔒 не трогаются. Результат попадёт в черновик — его можно отменить.</p>
    <div class="field"><label>Режим</label>
      <label class="check"><input type="radio" name="mode" value="fill" ${o.mode === 'fill' ? 'checked' : ''}> Дозаполнить — оставить уроки черновика, добавить недостающие по нагрузке</label>
      <label class="check"><input type="radio" name="mode" value="rebuild" ${o.mode === 'rebuild' ? 'checked' : ''}> Пересобрать с нуля (кроме закреплённых и практики)</label></div>
    <div class="field"><label>Как делить пары по дням</label><select class="inp" name="shape"><option value="even" ${(o.dayShape || S.settings.dayShape) !== 'dense' ? 'selected' : ''}>ровно — больше учебных дней, но короче</option><option value="dense" ${(o.dayShape || S.settings.dayShape) === 'dense' ? 'selected' : ''}>плотно — меньше учебных дней, но длиннее</option></select></div>
    <div class="field"><label>Разделы</label>${[...secs.keys()].map((k) => `<label class="check"><input type="checkbox" name="sec" value="${esc(k)}" ${o.sections.includes(k) ? 'checked' : ''}> ${esc(k)} <span class="muted">(${secs.get(k).length})</span></label>`).join('')}</div>
    <div class="field"><label>Учебные дни</label><div class="wd-chips">${DAYS_SHORT.map((d, i) => `<label class="check" style="margin-right:6px"><input type="checkbox" name="day" value="${i}" ${o.days.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}</div></div>
    </details>
    <div id="gen-res"></div>
  </div><div class="ft" id="gen-ft"><button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="gen-run">Составить</button></div>`);
}
function readGenOpts() {
  const g = $('#gen');
  const o = S.genOpts;
  o.mode = g.querySelector('[name=mode]:checked').value;
  o.sections = $$('[name=sec]:checked', g).map((x) => x.value);
  o.days = $$('[name=day]:checked', g).map((x) => +x.value);
  o.quality = g.querySelector('[name=iter]').value;
  o.dayShape = g.querySelector('[name=shape]').value;
  o.iterations = o.quality === 'best' ? 80000 : +o.quality;
  const minP = +g.querySelector('[name=minP]').value || 3, maxP = Math.max(minP, +g.querySelector('[name=maxP]').value || 4);
  const ids = S.dir.groups.filter((x) => o.sections.includes(x.section || 'Прочие группы')).map((x) => x.id);
  return { mode: o.mode, days: o.days, iterations: o.iterations, attempts: o.quality === 'best' ? 4 : 1, groupIds: ids, seed: o.seed, minPairs: minP, maxPairs: maxP, dayShape: o.dayShape };
}
async function runGenerate() {
  const opts = readGenOpts();
  if (!opts.groupIds.length) return toast('Выберите хотя бы один раздел', 'err');
  if (opts.minPairs !== (S.settings.minPairsPerDay || 3) || opts.maxPairs !== (S.settings.maxPairsPerDay || 4)) { await act(() => api.saveSettings({ minPairsPerDay: opts.minPairs, maxPairsPerDay: opts.maxPairs }), `Теперь для всех недель: ${opts.minPairs}–${opts.maxPairs} пар в день`); S.settings.minPairsPerDay = opts.minPairs; S.settings.maxPairsPerDay = opts.maxPairs; if (PL) PL.stale(); }
  let res;
  try { res = await busy('Составляю расписание…', () => api.generate(S.weekId, opts)); } catch (e) {
    $('#gen-res').innerHTML = `<div class="note err">${esc(e.message)}</div>${/Нагрузка пуста/.test(e.message) ? '<button class="btn" data-act="load-derive">Сформировать нагрузку из черновика</button>' : ''}`;
    return;
  }
  S.gen = res;
  const gm = G(), tm = T();
  const un = res.unplaced.reduce((s, u) => s + u.count, 0);
  $('#gen-res').innerHTML = `<div class="kpis"><div class="kpi"><b>${res.created}</b><span>расставлено</span></div><div class="kpi"><b>${res.kept}</b><span>оставлено</span></div><div class="kpi"><b class="${un ? 'st-over' : 'st-ok'}">${un}</b><span>не поместилось</span></div><div class="kpi"><b class="${res.conflictSummary.error ? 'st-over' : 'st-ok'}">${res.conflictSummary.error}</b><span>ошибок после</span></div><div class="kpi"><b class="${res.stats.windows ? 'st-over' : 'st-ok'}">${res.stats.windows}</b><span>окон</span></div><div class="kpi"><b class="${res.stats.shortDays + res.stats.longDays ? 'st-over' : 'st-ok'}">${res.stats.shortDays + res.stats.longDays}</b><span>дней не ${res.stats.minPairs}–${res.stats.maxPairs} пар</span></div></div>
   <div class="hint">Изменений к черновику: +${res.diff.added} / ~${res.diff.changed} / −${res.diff.removed} · ${res.stats.units} занятий в работе · ${(res.stats.ms / 1000).toFixed(1)} с${res.stats.attempts > 1 ? ` · лучший из ${res.stats.attempts} вариантов` : ''}</div>
   ${res.stats.badDays && res.stats.badDays.length ? `<div class="note warn"><b>Дни вне правила ${res.stats.minPairs}–${res.stats.maxPairs} пар без окон:</b> ${res.stats.badDays.map((b) => `${esc((gm.get(b.groupId) || {}).code)} ${DAYS_SHORT[b.day]} — ${b.pairs} ${b.windows ? `, окон ${b.windows}` : ''}`).join('; ')}<br><span class="hint">Обычно причина — у группы на неделю меньше ${res.stats.minPairs} пар по нагрузке, или закреплённые уроки стоят с разрывом.</span></div>` : ''}
   ${un ? `<div class="note warn"><b>Не поместилось:</b><br>${res.unplaced.map((u) => `${esc((gm.get(u.groupId) || {}).code)} — ${esc(u.subject)} (${esc(tNames(u.teacherIds, tm))}) ×${u.count}: ${esc(u.reason)}`).join('<br>')}</div>` : ''}
   ${res.trimmed && res.trimmed.length ? `<div class="note">Группе по нагрузке нужно больше, чем пар в неделе — урезано (меньше всего «отстающие» предметы): ${res.trimmed.map((x) => `${esc(x.groupCode)} ${esc(x.subject)} −${x.by}`).join(', ')}</div>` : ''}
   ${res.topped && res.topped.length ? `<div class="note">Взято вперёд, чтобы дни были полными (следующая неделя станет легче): ${res.topped.map((x) => `${esc(x.groupCode)} ${esc(x.subject)} +${x.by}`).join(', ')}</div>` : ''}
   ${res.extra.length ? `<div class="note">Сверх нагрузки удалено: ${res.extra.map((x) => `${esc((gm.get(x.groupId) || {}).code)} ${esc(x.subject)} ×${x.count}`).join(', ')}</div>` : ''}`;
  $('#gen-ft').innerHTML = `<button class="btn" data-act="close">Отмена</button><button class="btn" data-act="gen-again">↻ Другой вариант</button><button class="btn primary" data-act="gen-apply">Применить к черновику</button>`;
}

// ---------- нагрузка ----------
function renderLoad() {
  if (!S.load) return '<div class="empty-state"><span class="spinner"></span></div>';
  const gm = G(), tm = T();
  const rows = S.loadRows || S.load.rows;
  const hpp = S.load.hoursPerPair, hd = S.load.trainingDayHours || 6;
  const st = strict();
  const q = S.search.trim().toLowerCase();
  const head = `<div class="toolbar"><div class="seg">${[['teachers', 'По преподавателям'], ['rows', 'По группам'], ['progress', 'Выполнение к концу года']].map(([k, n]) => `<button class="${S.loadTab === k ? 'on' : ''}" data-act="load-tab" data-v="${k}">${n}</button>`).join('')}</div>
    <input type="search" placeholder="Поиск" value="${esc(S.search)}" data-act="search">
    <div class="spacer"></div>
    ${st ? '' : '<button class="btn" data-act="load-derive" title="Пересчитать нагрузку групп по текущему черновику">↻ Из черновика</button>'}
    ${api.mode !== 'local' ? '<button class="btn" data-act="load-kundoluk" title="Группы, преподаватели, нагрузка и звонки из Kundoluk">⟳ Из Kundoluk</button>' : ''}
    ${S.loadTab === 'rows' ? `<button class="btn primary" data-act="load-save" ${S.loadDirty ? '' : 'disabled'}>Сохранить</button>` : ''}</div>`;
  if (!rows.length) return head + (st ? `<div class="empty-state"><h2>Нагрузка не загружена</h2><p>Нагрузка берётся из Kundoluk: часы в год по каждому предмету группы и кто его ведёт. По ней работают импорт Excel, автогенерация и учёт прочитанных часов.</p><button class="btn primary" data-act="load-kundoluk">⟳ Загрузить из Kundoluk</button></div>`
    : `<div class="empty-state"><h2>Нагрузка не заполнена</h2><p>Нагрузка — сколько пар в неделю у каждой группы по каждому предмету и с каким преподавателем. По ней работает автогенерация и проверка «план / факт».<br>Быстрый старт: импортируйте Excel и нажмите «Из черновика» — строки посчитаются по текущему расписанию, дальше правьте числа.</p></div>`);
  const bc = S.settings.dayHoursByCourse || {};
  const explain = `<p class="hint">На неделю = (часов в год − прочитано) ÷ оставшиеся недели теории × доля учебных дней этой недели. Прочитано — точка отсчёта (введено вручную, зафиксировано или из анкеты) плюс опубликованные после неё недели; без точки отсчёта — по плану, по доле прошедших учебных дней. Недели теории: если у группы задан график П/П (Справочники → Группы → График) — точно по учебным дням графика и каникулам; иначе — оценка (каникулы ${S.settings.holidayWeeks ?? 2} нед., минус оставшиеся часы П/П). Дробная норма чередуется по неделям (1,5 → 1, 2, 1, 2…). Пара = ${hpp} ч; день П/О и П/П: 1 курс ${bc.c1 ?? 6} ч, 2 курс ${bc.c2 ?? 7} ч, 10 мес. ${bc.m10 ?? 7} ч.</p>`;
  if (S.loadTab === 'progress') {
    const rk = S.load.risk || { groups: [], teachers: [] };
    const maxMiss = S.load.maxMissHours ?? 4;
    const list = S.load.rows.filter((r) => r.need && r.need.remaining != null && r.need.unit !== 'none')
      .filter((r) => !q || (gm.get(r.groupId) || {}).code?.toLowerCase().includes(q) || r.subject.toLowerCase().includes(q) || tNames(r.teacherIds, tm).toLowerCase().includes(q))
      .sort((a, b) => (b.need.lag || 0) - (a.need.lag || 0));
    const behind = list.filter((r) => (r.need.lag || 0) > 4).length, overMiss = list.filter((r) => (r.need.missed || 0) > maxMiss).length;
    return head + `<div class="kpis"><div class="kpi"><b>${behind}</b><span>предметов отстают больше 4 ч</span></div><div class="kpi"><b>${overMiss}</b><span>сорвано больше лимита (${maxMiss} ч)</span></div><div class="kpi ${rk.groups.length ? 'bad' : ''}"><b>${rk.groups.length}</b><span>групп: не успевают по парам</span></div><div class="kpi ${rk.teachers.length ? 'bad' : ''}"><b>${rk.teachers.length}</b><span>преподавателей: перегружены до конца года</span></div></div>
      ${rk.groups.length || rk.teachers.length ? `<div class="note err">Не успевают к концу года: ${[...rk.groups.map((g) => `${esc(g.code)} — нужно ${g.needPairs} пар, свободно ~${g.capPairs}`), ...rk.teachers.map((t) => `${esc(t.short)} — нужно ${t.needPairs} пар, может ~${t.capPairs}`)].join('; ')}. Добавьте дни/пары (Справочники), уменьшите практику или поделите часы между преподавателями.</div>` : '<div class="note">По оставшимся часам и свободным парам все группы и преподаватели успевают к концу года.</div>'}
      <div class="card"><table class="tlist"><thead><tr><th>Группа</th><th>Предмет</th><th>Преподаватель</th><th>Ч/год</th><th title="Сколько должно быть прочитано к этой неделе по равномерному плану">Должно быть</th><th>Прочитано</th><th>Отставание</th><th title="Уроки «не проведён» без замены">Сорвано</th><th>Осталось</th><th title="Недель теории до конца года (план — с резервом)">Недель</th><th>На эту неделю</th></tr></thead><tbody>
      ${list.map((r) => { const n = r.need; const g = gm.get(r.groupId) || {}; const lag = n.lag || 0; return `<tr><td>${esc(g.code || '')}</td><td title="${esc(r.subjectFull || '')}">${esc(r.subject)}</td><td>${esc(tNames(r.teacherIds, tm)) || '<span class="muted">вакансия</span>'}</td><td>${r.hoursYear}</td><td>${n.expected ?? ''}</td><td>${n.taught}</td><td class="${lag > 8 ? 'st-over' : lag > 2 ? 'st-under' : 'st-ok'}">${lag > 0 ? '−' + lag : lag < 0 ? '+' + -lag : '0'} ч</td><td class="${(n.missed || 0) > maxMiss ? 'st-over' : ''}">${n.missed || 0}${n.missed ? ' / ' + maxMiss : ''}</td><td>${n.remaining}</td><td class="muted">${n.weeksLeft} / ${n.weeksReal}</td><td>${r.weekPairs} ${UNIT[n.unit]}</td></tr>`; }).join('')}
      </tbody></table></div>
      <p class="hint">Как программа не даёт хвостов к концу года: каждую неделю она заново считает «осталось часов ÷ осталось недель» и план заканчивает на ${S.settings.reserveWeeks ?? 2} нед. раньше (резерв, Настройки). Не проведённый урок (✕) не засчитывается — его часы сами раскладываются на следующие недели, а генерация ставит предметы с отставанием в первую очередь. Пропускать без замены можно не больше ${maxMiss} ч на предмет — дальше в «Отсутствует преподаватель» остаётся только замена: тем же предметом, другим предметом группы (⇄, отстающий — первым) или свободным преподавателем.</p>`;
  }
  if (S.loadTab === 'teachers') {
    const max = S.settings.defaultMaxPerDay || 4;
    const list = S.load.teachers.filter((t) => !q || ((tm.get(t.teacherId) || {}).short || '').toLowerCase().includes(q))
      .sort((a, b) => b.hoursPlanned - a.hoursPlanned);
    return head + `<div class="card"><table class="tlist"><thead><tr><th>Преподаватель</th><th>Групп</th><th>Ч/год</th><th>Прочитано ≈</th><th>На неделю</th><th>В черновике</th><th>Часы в неделю (план / факт)</th><th>По дням Пн–Сб</th><th>Статус</th></tr></thead><tbody>
    ${list.map((t) => {
      const tt = tm.get(t.teacherId) || {};
      const mx = tt.maxPerDay || max;
      const d = t.hoursScheduled - t.hoursPlanned;
      const stt = d > 0 ? `<span class="st-over">перебор +${d} ч</span>` : d < 0 ? `<span class="st-under">не хватает ${-d} ч</span>` : '<span class="st-ok">✓ по плану</span>';
      const fmt = (p, dd) => [p ? p + ' пар' : '', dd ? dd + ' дн. П/О' : ''].filter(Boolean).join(' + ') || '0';
      return `<tr><td><b>${esc(tt.short)}</b> <span class="muted">${esc(tt.full || '')}</span></td><td>${t.groups}</td><td>${t.hoursYear || '<span class="muted">—</span>'}</td><td>${t.taught || '<span class="muted">—</span>'}</td><td class="nowrap">${fmt(t.planned, t.plannedDays)}</td><td class="nowrap">${fmt(t.scheduled, t.scheduledDays)}</td><td class="nowrap">${t.hoursPlanned} / ${t.hoursScheduled} ч</td>
        <td><span class="bars" title="${t.perDay.join(' · ')}">${t.perDay.map((n) => `<i class="${n > mx ? 'hi' : ''}" style="height:${Math.max(2, n * 3.5)}px"></i>`).join('')}</span> <span class="muted">${t.perDay.join(' ')}</span></td><td>${stt}</td></tr>`;
    }).join('')}</tbody></table></div>${explain}`;
  }
  // по группам
  const subjects = [...new Set([...rows.map((r) => r.subject), ...subjectList().map((x) => x.short)])].sort();
  const teachersSorted = [...S.dir.teachers].filter((t) => !st || t.kundolukId).sort((a, b) => a.short.localeCompare(b.short, 'ru'));
  const byG = new Map();
  for (const r of rows) { if (!byG.has(r.groupId)) byG.set(r.groupId, []); byG.get(r.groupId).push(r); }
  const sched = new Map(S.load.rows.map((r) => [r.id, r.scheduled]));
  let html = head + `<datalist id="dl-subj2">${subjects.map((x) => `<option value="${esc(x)}">`).join('')}</datalist><div class="card"><table class="tlist"><thead><tr><th>Предмет</th><th>Преподаватель</th><th title="Часов в год по нагрузке Kundoluk">Ч/год</th><th title="Прочитано часов (Kundoluk или расчёт)">Прочит.</th><th>Осталось</th><th title="Недель теории до конца года">Недель</th><th title="Сколько поставить на эту неделю — можно задать вручную">На неделю</th><th>В черновике</th><th>Кабинет</th><th>П/г</th><th></th></tr></thead><tbody>`;
  const groupsSorted = [...byG.keys()].map((id) => gm.get(id)).filter(Boolean).sort((a, b) => a.code.localeCompare(b.code));
  for (const g of groupsSorted) {
    let rs = byG.get(g.id);
    if (q) rs = rs.filter((r) => g.code.toLowerCase().includes(q) || r.subject.toLowerCase().includes(q) || (r.subjectFull || '').toLowerCase().includes(q) || tNames(r.teacherIds, tm).toLowerCase().includes(q));
    if (!rs.length) continue;
    const isKd = (r) => r.source === 'kundoluk';
    const val = (r) => (isKd(r) && !r.manual ? (r.weekPairs ?? 0) : (+r.pairsPerWeek || 0));
    const pairs = rs.filter((r) => !r.need || r.need.unit === 'pair').reduce((n, r) => n + val(r), 0);
    const days = rs.filter((r) => r.need && r.need.unit === 'day').reduce((n, r) => n + val(r), 0);
    const cap = ((g.slots || []).length || 4) * 6;
    const used = pairs + days * ((g.slots || []).length || 4);
    const gp = (S.load.groupPlans || {})[g.id] || {};
    const ghd = gp.dayHours || hd;
    html += `<tr><td colspan="11" style="background:#fafbfc"><b>${esc(g.code)}</b>${g.kundolukId ? ' <span class="badge acc" title="' + esc(g.kundolukName || '') + '">K</span>' : ''} <span class="muted">${esc(g.program || g.name || '')} · на неделю ${pairs} пар${days ? ' + ' + days + ' дн. П/О' : ''} = ${pairs * hpp + days * ghd} ч · день П/О ${ghd} ч, П/П ${gp.practiceHours || practiceHoursOf(g, S.settings)} ч${g.bellName ? ' · 🔔 ' + esc(g.bellName) : ''}</span> ${planChips(g)}${used > cap ? ` <span class="st-over">больше, чем пар в неделе (${cap}) — генерация урежет</span>` : ''} ${rs.some(isKd) ? `<button class="btn sm ghost" data-act="forecast" data-g="${g.id}">📈 Прогноз по неделям</button>` : ''} ${st ? '' : `<button class="btn sm ghost" data-act="load-add" data-g="${g.id}">+ строка</button>`}</td></tr>`;
    for (const r of rs) {
      const sc = sched.get(r.id);
      const n = r.need || {};
      const want = val(r);
      const stc = sc == null || n.unit === 'none' ? '' : sc > want ? 'st-over' : sc < want ? 'st-under' : 'st-ok';
      html += `<tr data-row="${r.id}">
        <td>${isKd(r) ? `<span title="${esc(r.subjectFull || r.subject)}">${esc(r.subject)}</span>${r.subgroup ? ` <span class="muted">подгр. ${r.subgroup}</span>` : ''}<div class="hint" style="max-width:260px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(r.subjectFull || '')}</div>` : `<input class="inp" data-f="subject" list="dl-subj2" value="${esc(r.subject)}" title="${esc(r.subjectFull || r.subject)}">`}</td>
        <td><select class="inp" data-f="teacher"><option value="">${isKd(r) ? 'вакансия' : '—'}</option>${teachersSorted.map((t) => `<option value="${t.id}" ${r.teacherIds[0] === t.id ? 'selected' : ''}>${esc(t.short)}</option>`).join('')}</select>${r.teacherFrom === 'excel' ? '<div class="hint">по расписанию</div>' : ''}</td>
        <td>${r.hoursYear ?? '<span class="muted">—</span>'}</td>
        <td>${isKd(r) ? `<input class="inp num" type="number" min="0" data-f="taughtManual" value="${r.taughtManual ?? ''}" placeholder="${n.taught ?? ''}" title="${r.taughtManual != null ? 'Введено вручную на неделю ' + esc(weekLabel(r.taughtAsOf || S.weekId)) + ' — дальше прибавляются поставленные часы. Очистите, чтобы считать автоматически.' : 'Сколько часов уже прочитано (до этой недели). Пусто — расчёт: ' + (n.taughtKd ? 'по Kundoluk' : 'по плану + опубликованные недели')}" ${r.taughtManual != null ? 'style="border-color:var(--warn)"' : ''}>${n.taughtManual ? `<div class="hint">сейчас ${n.taught}</div>` : ''}` : n.taught ?? '—'}</td>
        <td>${n.remaining ?? '—'}</td>
        <td class="muted">${n.unit === 'none' ? '' : n.weeksLeft ?? ''}</td>
        <td class="nowrap">${n.away ? '<span class="muted" title="Дуальный период: этот предмет читают на предприятии">🏭 на предприятии</span>' : n.unit === 'none' ? '<span class="muted">практика — по графику</span>' : `<input class="inp num" type="number" min="0" max="30" data-f="pairsPerWeek" value="${want}" ${r.manual ? 'title="Задано вручную" style="border-color:var(--warn)"' : isKd(r) ? `title="Расчёт: ${n.perWeek ?? ''} ${UNIT[n.unit] || ''}/нед"` : ''}> <span class="muted">${UNIT[n.unit] || 'пар'}</span>${r.manual && isKd(r) ? ` <button class="btn sm ghost" data-act="load-auto" data-id="${r.id}" title="Вернуть расчёт по часам">↺</button>` : ''}`}</td>
        <td class="${stc}">${sc ?? '—'}</td>
        <td><input class="inp" style="width:70px" data-f="room" value="${esc(r.room || '')}"></td>
        <td>${isKd(r) ? (r.subgroup || '—') : `<select class="inp" data-f="subgroup">${[0, 1, 2].map((v) => `<option ${+r.subgroup === v ? 'selected' : ''} value="${v}">${v || '—'}</option>`).join('')}</select>`}</td>
        <td>${isKd(r) ? '' : `<button class="btn sm ghost" data-act="load-del" data-id="${r.id}" title="Удалить">✕</button>`}</td></tr>`;
    }
  }
  html += `</tbody></table></div>${st ? '' : `<div style="margin-top:10px"><select class="inp" id="load-newg"><option value="">Добавить группу в нагрузку…</option>${S.dir.groups.filter((g) => !byG.has(g.id)).map((g) => `<option value="${g.id}">${esc(g.code)}</option>`).join('')}</select></div>`}${explain}`;
  return html;
}

// ---------- справочники ----------
function renderDir() {
  const tabs = [['groups', 'Группы'], ['teachers', 'Преподаватели'], ['subjects', 'Предметы и кабинеты'], ['kundoluk', 'Kundoluk']];
  const alias = { survey: 'teachers', shifts: 'groups', graph: 'groups', rooms: 'subjects', setup: 'groups' };
  if (alias[S.dirTab]) { if (S.dirTab === 'shifts') S.grTab = 'shifts'; if (S.dirTab === 'graph') S.grTab = 'graph'; if (S.dirTab === 'survey') S.tchTab = 'survey'; S.dirTab = alias[S.dirTab]; }
  const html = `<div class="subtabs"><div class="seg">${tabs.map(([k, n]) => `<button class="${S.dirTab === k ? 'on' : ''}" data-act="dir-tab" data-v="${k}">${n}</button>`).join('')}</div></div>`;
  return html + (S.dirTab === 'groups' ? renderGroupsTab() : S.dirTab === 'teachers' ? renderTeachersTab() : S.dirTab === 'subjects' ? renderSubjectsTab() : renderKdTab());
}

// подпись «откуда взялось»
const src = (t) => t ? `<span class="src" title="Откуда взято значение">${esc(t)}</span>` : '';

function renderGroupsTab() {
  const sub = S.grTab || 'list';
  let html = `<div class="seg sub2">${[['list', 'Список'], ['shifts', 'Смены и звонки'], ['rules', 'Правила групп'], ['graph', 'График из Kundoluk']].map(([k, n]) => `<button class="${sub === k ? 'on' : ''}" data-act="grp-tab" data-v="${k}">${n}</button>`).join('')}</div>`;
  if (sub === 'shifts') return html + renderShifts();
  if (sub === 'graph') return html + renderGraph();
  if (sub === 'rules') return html + renderGroupRules();
  const gs = [...S.dir.groups].sort((a, b) => (a.sectionOrder ?? 99) - (b.sectionOrder ?? 99) || a.code.localeCompare(b.code));
  const q = (S.grQ || '').toLowerCase();
  const list = gs.filter((g) => !q || [g.code, g.program, g.section, g.kundolukName].some((x) => String(x || '').toLowerCase().includes(q)));
  html += `<div class="card"><div class="hd"><h3>Группы (${gs.length})</h3><input type="search" class="inp" style="width:220px" placeholder="Поиск группы" value="${esc(S.grQ || '')}" data-act="gr-q"><div class="spacer"></div>${strict() ? '' : '<button class="btn sm" data-act="dir-add" data-k="groups">+ группа</button>'}<button class="btn sm danger" data-act="g-del-sel">Удалить отмеченные</button></div>
    <p class="hint" style="margin:0 14px 6px">Серым — откуда взято значение. Чтобы поменять — откройте группу (клик по строке). Для многих групп сразу удобнее «Правила групп» или «Смены и звонки».</p>
    <table class="tlist hover"><thead><tr><th></th><th>Группа</th><th>Курс</th><th>Смена</th><th>Звонки</th><th>Ч/день П/О</th><th>Пар в день</th><th>Эта неделя</th><th>Kundoluk</th><th></th></tr></thead><tbody>
    ${list.map((g) => { const i = groupInfo(g, S.settings), lim = dayLimits(g, null, S.settings); return `<tr class="${g.inactive ? 'muted' : ''}"><td><input type="checkbox" data-gsel="${g.id}"></td>
      <td><a href="#" data-act="card-g" data-id="${g.id}"><b>${esc(g.code)}</b></a><div class="hint">${esc(g.program || g.name || '')}</div></td>
      <td>${i.course.label} ${src(i.course.src)}</td><td>${i.shift.v ? i.shift.v + ' см.' : '—'} ${src(i.shift.src)}</td>
      <td>${esc(i.bell.v || '—')} ${src(i.bell.src)}</td><td>${i.dayHours.v} ${src(i.dayHours.src)}</td><td class="nowrap">${lim.min}–${lim.max}${g.maxPairs || g.minPairs ? ' ' + src('вручную') : g.ruleMaxPairs ? ' ' + src('правило') : ''}</td><td>${planChips(g)}</td>
      <td>${g.kundolukId ? '<span class="badge acc">✓</span>' : '<span class="badge warn" title="Не из Kundoluk">локальная</span>'}</td>
      <td class="nowrap"><button class="btn sm ghost" data-act="card-g" data-id="${g.id}">✎</button><button class="btn sm ghost" data-act="g-del" data-id="${g.id}" title="Удалить группу">✕</button></td></tr>`; }).join('')}</tbody></table></div>`;
  return html;
}

function openGroupCard(id) {
  const g = S.dir.groups.find((x) => x.id === id); if (!g) return;
  const i = groupInfo(g, S.settings), bells = BELLS();
  const fmt = (iso) => iso ? fmtDM(iso) : '';
  const rules = (S.settings.groupRules || []).filter((r) => (g.ruleIds || []).includes(r.id)).map((r) => `«${r.contains}»`).join(', ');
  const ps = [...(g.practice || [])].sort((a, b) => a.from.localeCompare(b.from));
  const names = [...new Set((g.kdWeeks || []).map((w) => w.jugurtmo).filter(Boolean))];
  const lim0 = dayLimits({ ...g, minPairs: null, maxPairs: null }, null, S.settings);
  openModal(`<div class="hd"><h3>Группа ${esc(g.code)}</h3><div class="spacer"></div>${g.kundolukId ? '<span class="badge acc">Kundoluk</span>' : ''}</div><div class="bd">
    <div class="seg" style="margin-bottom:10px">${[['main', 'Основное'], ['time', 'Смена и звонки'], ['graph', 'Неделя, П/О, П/П, дуальное']].map(([k, n], j) => `<button class="${j ? '' : 'on'}" data-act="gcard-tab" data-v="${k}">${n}</button>`).join('')}</div>
    <div data-pane="main">
      <div class="row2"><div class="field"><label>Специальность</label><input class="inp" name="name" value="${esc(g.name || '')}" placeholder="${esc(g.program || '')}"></div><div class="field"><label>Раздел (лист Excel)</label><input class="inp" name="section" value="${esc(g.section || '')}"></div></div>
      <div class="row2"><div class="field"><label>Курс ${src(i.course.src)}</label><select class="inp" name="courseManual"><option value="">авто: ${COURSE_NAMES[groupCourse({ ...g, courseManual: '' })]}</option>${Object.entries(COURSE_NAMES).map(([k, n]) => `<option value="${k}" ${g.courseManual === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
        <div class="field"><label>Свой кабинет</label><input class="inp" name="homeRoom" value="${esc(g.homeRoom || '')}"></div></div>
      <div class="row2"><div class="field"><label>Часов в дне П/О ${src(i.dayHours.src)}</label><input class="inp" type="number" min="1" max="12" name="dayHours" value="${g.dayHours || ''}" placeholder="${dayHoursOf({ ...g, dayHours: null }, S.settings)}"></div>
        <div class="field"><label>Часов в дне П/П ${src(i.practiceHours.src)}</label><input class="inp" type="number" min="1" max="12" name="practiceHours" value="${g.practiceHours || ''}" placeholder="${practiceHoursOf({ ...g, practiceHours: null }, S.settings)}"></div></div>
      <label class="check"><input type="checkbox" name="inactive" ${g.inactive ? 'checked' : ''}> Скрыть группу (не составлять расписание)</label>
      <p class="hint">${g.kundolukName ? `В Kundoluk: ${esc(g.kundolukName)}${g.program ? ' · ' + esc(g.program) : ''}${g.size ? ` · ${g.size} уч.` : ''}.` : 'Группа не связана с Kundoluk.'}${rules ? ` Подходит под правила: ${esc(rules)}.` : ''}</p>
    </div>
    <div data-pane="time" hidden>
      <div class="row2"><div class="field"><label>Смена ${src(i.shift.src)}</label><select class="inp" name="shiftManual"><option value="">авто${g.ruleShift || g.shift ? ': ' + (g.ruleShift || g.shift) + ' см.' : ''}</option><option value="1" ${+g.shiftManual === 1 ? 'selected' : ''}>1 смена</option><option value="2" ${+g.shiftManual === 2 ? 'selected' : ''}>2 смена</option></select></div>
      ${bells.length ? `<div class="field"><label>Звонки ${src(i.bell.src)}</label><select class="inp" name="bellId"><option value="">авто${g.bellId && !g.bellManual ? ': ' + esc(g.bellName || '') : ''}</option>${bells.map((b) => `<option value="${b.id}" ${g.bellManual && g.bellId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></div>` : '<div></div>'}</div>
      <div class="hint">Пары: ${i.bell.times.join(', ') || '—'}</div>
      ${names.length ? `<div class="field" style="margin-top:8px"><label>Жүгүртмө для публикации</label><select class="inp" name="jugurtmo"><option value="">авто</option>${names.map((n) => `<option ${g.kdJugurtmo === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>` : ''}
      <p class="hint">Порядок: вручную здесь → правило групп → Kundoluk → по времени из Excel.</p>
    </div>
    <div data-pane="graph" hidden>
      <div class="field"><label>Учебные дни ${src(workDaysSrc(g, S.settings))}</label><span class="daychips">${DAYS_SHORT.map((x, k) => `<label><input type="checkbox" name="wd" value="${k}" ${(g.workDays || []).includes(k) ? 'checked' : ''}><span>${x}</span></label>`).join('')}</span><span class="hint">Ничего не отмечено — как у всех: ${workDaysOf({ ...g, workDays: null }, S.settings).map((x) => DAYS_SHORT[x]).join(', ')}</span></div>
      <div class="row2"><div class="field"><label>Пар в день не меньше</label><input class="inp" type="number" min="1" max="8" name="minPairs" value="${g.minPairs || ''}" placeholder="${lim0.min}"></div><div class="field"><label>Пар в день не больше</label><input class="inp" type="number" min="1" max="8" name="maxPairs" value="${g.maxPairs || ''}" placeholder="${lim0.max}"></div></div>
      <div class="row2"><div class="field"><label>Учебный год с</label><input class="inp" type="date" name="yearStart" value="${fullMD(g.yearStart)}"></div><div class="field"><label>по</label><input class="inp" type="date" name="yearEnd" value="${fullMD(g.yearEnd)}"></div></div>
      <div style="margin-bottom:8px">Эта неделя: ${planChips(g)}</div>
      <div class="field"><label>План П/О</label><div>${(g.training || []).map((p) => `<span class="pchip">${fmt(p.from)}–${fmt(p.to)} · ${esc(trainingLabel(p).replace(/^П\/О: /, ''))}</span>`).join('') || '<span class="hint">Не задан — дни по часам нагрузки, в любые учебные дни.</span>'}</div></div>
      <div class="field"><label>График П/П и дуальное</label><div>${ps.map((p) => `<span class="pchip ${p.kind === 'dual' ? 'dual' : p.days.length ? '' : 'off'}">${fmt(p.from)}–${fmt(p.to)} · ${esc(p.days.length ? periodLabel(p) : (p.kind === 'holiday' ? 'каникулы' : p.kind === 'study' ? 'учёба' : 'без занятий'))} <span class="muted">${p.source === 'kundoluk' ? 'из Kundoluk' : 'вручную'}</span></span>`).join('') || '<span class="hint">Периодов П/П нет.</span>'}</div></div>
      <button class="btn sm" data-act="pl-goto" data-v="po" data-id="${g.id}">Настроить П/О, П/П, дуальное</button> <button class="btn sm" data-act="pl-goto" data-v="graph" data-id="${g.id}">График года</button>
    </div>
  </div><div class="ft"><button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="gcard-save" data-id="${g.id}">Сохранить</button></div>`, 'wide');
}

// «MM-DD» учебного года → полная дата для поля ввода
function fullMD(v) {
  const m = String(v || '').match(/(\d{2})-(\d{2})$/); if (!m) return '';
  const y0 = +S.weekId.slice(0, 4) - (+S.weekId.slice(5, 7) >= 8 ? 0 : 1);
  return `${+m[1] >= 8 ? y0 : y0 + 1}-${m[1]}-${m[2]}`;
}
function renderGroupRules() {
  const bells = BELLS();
  const gr = S.grRules || (S.settings.groupRules || []).map((r) => ({ ...r }));
  const groups = S.dir.groups.filter((g) => !g.inactive);
  const FIELDS = [['any', 'где угодно'], ['code', 'код группы'], ['section', 'раздел'], ['course', 'курс'], ['program', 'специальность']];
  return `<div class="card"><div class="hd"><h3>Правила групп: смена, звонки, часы дня П/О и П/П, рабочая неделя</h3><div class="spacer"></div><button class="btn sm" data-act="gr-rule-add">+ правило</button><button class="btn primary sm" data-act="gr-rule-save">Сохранить и применить</button></div><div class="bd">
    <p class="hint" style="margin-top:0">Задаётся один раз и подхватывает новые группы. Например: раздел «1 курс» → 2 смена; код «WEB» → звонки «2-смена»; курс «10 месяцев» → 7 ч в дне П/О. Ручной выбор в карточке группы важнее правила.</p>
    <table class="tlist"><thead><tr><th>Где искать</th><th>Содержит (через запятую)</th><th>Смена</th><th>Звонки</th><th>Ч/день П/О</th><th>Ч/день П/П</th><th>Учебные дни</th><th>Пар в день до</th><th>Жүгүртмө</th><th>Подходит</th><th></th></tr></thead><tbody>
    ${gr.map((r, i) => `<tr data-grr="${i}"><td><select class="inp" data-r="field">${FIELDS.map(([v, n]) => `<option value="${v}" ${r.field === v ? 'selected' : ''}>${n}</option>`).join('')}</select></td><td><input class="inp" data-r="contains" value="${esc(r.contains || '')}" placeholder="1 курс"></td>
      <td><select class="inp" data-r="shift"><option value="">—</option><option value="1" ${+r.shift === 1 ? 'selected' : ''}>1 смена</option><option value="2" ${+r.shift === 2 ? 'selected' : ''}>2 смена</option></select></td>
      <td><select class="inp" data-r="bellId"><option value="">—</option>${bells.map((b) => `<option value="${b.id}" ${r.bellId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></td>
      <td><input class="inp num" type="number" min="1" max="12" data-r="dayHours" value="${r.dayHours || ''}"></td>
      <td><input class="inp num" type="number" min="1" max="12" data-r="practiceHours" value="${r.practiceHours || ''}"></td>
      <td><span class="daychips">${DAYS_SHORT.map((d, n) => `<label><input type="checkbox" data-dd="${n}" ${(r.workDays || []).includes(n) ? 'checked' : ''}><span>${d}</span></label>`).join('')}</span></td><td><input class="inp num" type="number" min="1" max="8" data-r="maxPairs" value="${r.maxPairs || ''}"></td><td><input class="inp" data-r="jugurtmo" value="${esc(r.jugurtmo || '')}" placeholder="1-смена" style="width:110px"></td>
      <td class="hint">${r.contains ? groups.filter((g) => matchGroupRule(r, g)).map((g) => esc(g.code)).slice(0, 8).join(', ') + (groups.filter((g) => matchGroupRule(r, g)).length > 8 ? '…' : '') || '—' : ''}</td><td><button class="btn sm ghost" data-act="gr-rule-del" data-i="${i}">✕</button></td></tr>`).join('') || '<tr><td colspan="10" class="muted">Правил нет — смена берётся из Kundoluk/Excel, рабочая неделя — из настроек</td></tr>'}
    </tbody></table></div></div>`;
}

function renderTeachersTab() {
  const sub = S.tchTab || 'list';
  let html = `<div class="seg sub2">${[['list', 'Список'], ['survey', 'Анкета и ответы']].map(([k, n]) => `<button class="${sub === k ? 'on' : ''}" data-act="tch-tab" data-v="${k}">${n}</button>`).join('')}</div>`;
  if (sub === 'survey') return html + renderSurvey();
    const ts = [...S.dir.teachers].sort((a, b) => a.short.localeCompare(b.short, 'ru'));
    const cnt = new Map(); for (const l of S.week.draft) for (const t of l.teacherIds || []) cnt.set(t, (cnt.get(t) || 0) + 1);
    const dups = [];
    for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) if (teacherSimilar(ts[i], ts[j]) && ts[i].id !== ts[j].id) dups.push([ts[i], ts[j]]);
    html += dups.length && !strict() ? `<div class="note warn"><b>Похожие преподаватели (возможно, опечатка в Excel):</b> ${dups.map(([a, b]) => `${esc(a.short)} ↔ ${esc(b.short)} <button class="btn sm" data-act="merge" data-from="${a.id}" data-to="${b.id}">объединить в «${esc(b.short)}»</button> <button class="btn sm" data-act="merge" data-from="${b.id}" data-to="${a.id}">в «${esc(a.short)}»</button>`).join('<br>')}</div>` : '';
  const sv = (S.survey && S.survey.links) || [];
  const svBy = new Map((Array.isArray(sv) ? sv : []).map((x) => [x.teacherId, x]));
  const q = (S.tQ || '').toLowerCase();
  const list = ts.filter((t) => !q || [t.short, t.full].some((x) => String(x || '').toLowerCase().includes(q)));
  html += `<div class="card"><div class="hd"><h3>Преподаватели (${ts.length})</h3><input type="search" class="inp" style="width:220px" placeholder="Поиск" value="${esc(S.tQ || '')}" data-act="t-q"><div class="spacer"></div>${strict() ? '' : '<button class="btn sm" data-act="dir-add" data-k="teachers">+ преподаватель</button>'}<button class="btn sm" data-act="absence">⇄ Отсутствует…</button></div>
    <table class="tlist hover"><thead><tr><th>Преподаватель</th><th>Явка</th><th>Кабинет</th><th>Макс. пар/день</th><th>Анкета</th><th>Пар в черновике</th><th></th></tr></thead><tbody>
    ${list.map((t) => { const s0 = svBy.get(t.id); const av = (t.avail || []).some(Boolean) ? (t.avail || []).map((a, i) => a ? DAYS_SHORT[i] + ': ' + availLabel(a) : '').filter(Boolean).join('; ') : 'весь день'; return `<tr>
      <td><a href="#" data-act="card-t" data-id="${t.id}"><b>${esc(t.short)}</b></a><div class="hint">${esc(t.full || '')}</div></td>
      <td class="hint">${esc(av.slice(0, 50))}${av.length > 50 ? '…' : ''}</td><td>${esc(t.room || '—')}</td><td>${t.maxPerDay || `<span class="muted">${S.settings.defaultMaxPerDay}</span>`}</td>
      <td>${s0 ? (s0.submittedAt ? '<span class="badge ok">ответил</span>' : '<span class="badge">ждём</span>') : '<span class="muted">—</span>'}</td><td>${cnt.get(t.id) || 0}</td>
      <td class="nowrap"><button class="btn sm ghost" data-act="card-t" data-id="${t.id}">✎</button><button class="btn sm ghost" data-act="absence" data-t="${t.id}" title="Отсутствует — подобрать замены">⇄</button></td></tr>`; }).join('')}</tbody></table></div>`;
  return html;
}

function openTeacherCard(id) {
  const t = S.dir.teachers.find((x) => x.id === id); if (!t) return;
  const rows = ((S.load && S.load.rows) || []).filter((r) => (r.teacherIds || []).includes(id));
  const gm = G();
  openModal(`<div class="hd"><h3>${esc(t.short)}</h3><div class="spacer"></div>${t.kundolukId ? '<span class="badge acc">Kundoluk</span>' : ''}</div><div class="bd">
    <div class="row3"><div class="field"><label>ФИО</label><input class="inp" name="full" value="${esc(t.full || '')}"></div><div class="field"><label>Кабинет</label><input class="inp" name="room" value="${esc(t.room || '')}"></div><div class="field"><label>Макс. пар в день</label><input class="inp" type="number" min="1" max="8" name="maxPerDay" value="${t.maxPerDay || ''}" placeholder="${S.settings.defaultMaxPerDay}"></div></div>
    <div class="field"><label>Явка — когда может вести</label>
    ${DAYS.map((d, i) => { const a = availOf({ avail: t.avail }, i); const m = !a ? 'all' : a === 'off' ? 'off' : 'time'; return `<div class="row3" style="align-items:center;margin-bottom:4px"><b>${d}</b><select class="inp" name="av-m${i}"><option value="all" ${m === 'all' ? 'selected' : ''}>весь день</option><option value="time" ${m === 'time' ? 'selected' : ''}>в часы…</option><option value="off" ${m === 'off' ? 'selected' : ''}>не приходит</option></select><span><input class="inp" type="time" name="av-f${i}" value="${a && a.from ? a.from : ''}" style="width:96px"> – <input class="inp" type="time" name="av-t${i}" value="${a && a.to ? a.to : ''}" style="width:96px"></span></div>`; }).join('')}</div>
    ${rows.length ? `<div class="field"><label>Нагрузка на эту неделю</label><table class="tlist"><thead><tr><th>Группа</th><th>Предмет</th><th>Нужно</th><th>Стоит</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc((gm.get(r.groupId) || {}).code || '')}</td><td>${esc(r.subject)}</td><td>${r.weekPairs}</td><td class="${r.scheduled < r.weekPairs ? 'st-under' : r.scheduled > r.weekPairs ? 'st-over' : 'st-ok'}">${r.scheduled}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${t.surveyToken ? (() => { const x = ((S.survey && S.survey.links) || []).find((y) => y.teacherId === t.id) || {}; return `<div class="field"><label>Анкета</label><div class="cl-row">${x.submittedAt ? `<span class="badge ok">ответил ${new Date(x.submittedAt).toLocaleDateString('ru')}</span>` : '<span class="badge">не отвечал</span>'}${x.editedByAdminAt ? ` <span class="badge acc">исправлено завучем ${new Date(x.editedByAdminAt).toLocaleDateString('ru')}</span>` : ''}<a class="btn sm" href="/s/${t.surveyToken}?by=admin" target="_blank" rel="noopener">✎ Открыть и исправить анкету</a><button class="btn sm ghost" data-act="ar-goto-rep" data-id="${t.id}">Отчёт по часам</button></div><div class="hint">Откроется та же анкета, что видит преподаватель, с его ответами. Сохранится с отметкой «исправлено завучем».</div></div>`; })() : ''}
  </div><div class="ft"><button class="btn" data-act="absence" data-t="${t.id}">⇄ Отсутствует…</button><div class="spacer"></div><button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="tcard-save" data-id="${t.id}">Сохранить</button></div>`, 'wide');
}

function renderSubjectsTab() {
  const sj = S.sjRules || (S.settings.subjectRules || []).map((r) => ({ ...r }));
  let html = of().renderRooms() + `<div class="card" style="margin-top:14px"><div class="hd"><h3>Правила предметов</h3><div class="spacer"></div><button class="btn sm" data-act="sj-rule-add">+ правило</button><button class="btn primary sm" data-act="sj-rule-save">Сохранить</button></div><div class="bd">
    <p class="hint" style="margin-top:0">Например: «Ф/В» → кабинет «с/з», не 1-й парой; «Информатика, ООП» → кабинет 2/208; «П/О» → только Вт, Чт. Пустые «Только дни» — любой день.</p>
    <table class="tlist"><thead><tr><th>Предмет содержит</th><th>Группа содержит</th><th>Кабинет</th><th>Не ставить пары</th><th>Только дни</th><th></th></tr></thead><tbody>
    ${sj.map((r, i) => `<tr data-sjr="${i}"><td><input class="inp" data-r="subject" value="${esc(r.subject || '')}" placeholder="Ф/В, физкульт"></td><td><input class="inp" data-r="group" value="${esc(r.group || '')}" placeholder="(все)"></td><td><input class="inp" data-r="room" value="${esc(r.room || '')}" style="width:80px"></td>
      <td>${[1, 2, 3, 4, 5, 6].map((n) => `<label class="check" style="display:inline-flex;margin-right:4px"><input type="checkbox" data-np="${n}" ${(r.notPairs || []).includes(n) ? 'checked' : ''}>${n}</label>`).join('')}</td>
      <td>${DAYS_SHORT.map((d, n) => `<label class="check" style="display:inline-flex;margin-right:4px"><input type="checkbox" data-dd="${n}" ${(r.days || []).includes(n) ? 'checked' : ''}>${d}</label>`).join('')}</td><td><button class="btn sm ghost" data-act="sj-rule-del" data-i="${i}">✕</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Правил нет</td></tr>'}
    </tbody></table></div></div><div style="height:14px"></div>`;
    const rs = [...S.dir.rooms].sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }));
    html += `<div class="card"><div class="hd"><h3>Кабинеты (${rs.length})</h3><div class="spacer"></div><button class="btn sm" data-act="dir-add" data-k="rooms">+ кабинет</button><button class="btn primary sm" data-act="dir-save" data-k="rooms">Сохранить</button></div><table class="tlist"><thead><tr><th>Кабинет</th><th>Мест</th><th>Описание</th><th title="Спортзал, актовый зал — несколько групп одновременно не считаются конфликтом">Общий</th><th></th></tr></thead><tbody>
    ${rs.map((r) => `<tr data-id="${r.id}"><td><input class="inp" style="width:90px" data-f="name" value="${esc(r.name)}"></td><td><input class="inp num" type="number" data-f="capacity" value="${r.capacity ?? ''}"></td><td><input class="inp" style="width:320px" data-f="description" value="${esc(r.description || '')}"></td><td><input type="checkbox" data-f="shared" ${r.shared || /с\/з/i.test(r.name) ? 'checked' : ''}></td><td><button class="btn sm ghost" data-act="dir-del" data-k="rooms" data-id="${r.id}">✕</button></td></tr>`).join('')}</tbody></table></div>`;
  return html;
}

function renderKdTab() {
  let html = '';
    const linkedG = S.dir.groups.filter((g) => g.kundolukId).length, linkedT = S.dir.teachers.filter((t) => t.kundolukId).length;
    const i = KD.info(), rep = S.kdReport;
    const plan = S.kdPlan;
    if (api.mode === 'local') {
      html += `<div class="note">В демо-версии (в браузере) Kundoluk недоступен. В серверной версии вход — через закладку «⚡ Мост расписания», как в программе для преподавателей.</div>`;
    } else {
      html += `<div class="cols"><div class="card"><div class="hd"><h3>Вход и мост</h3><div class="spacer"></div>${i ? `<span class="badge ${KD.alive() ? 'ok' : 'warn'}">${KD.alive() ? 'мост ✓' : 'мост не подключён'}</span>` : ''}</div><div class="bd">
        ${i ? `<p style="margin-top:0">Сессия Kundoluk до ${i.exp.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}${i.director ? ', роль: директор' : ''}.</p>` : '<p style="margin-top:0">Вход не выполнен.</p>'}
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn ${i ? '' : 'primary'}" data-act="kd-connect">${i ? 'Подробнее / выйти' : '⚡ Войти через Kundoluk'}</button><button class="btn primary" data-act="kd-sync" ${KD.alive() ? '' : 'disabled'}>⟳ Загрузить группы, преподавателей и нагрузку</button></div>
        <p class="hint">Группы и преподаватели из Excel привязываются к Kundoluk сами: по коду группы («ОПО 8/25» = «ОПО-8/25», «WEBp-26» = «ВЕБр-26») и по фамилии с инициалом; одна опечатка в букве тоже распознаётся. Связано: групп ${linkedG} из ${S.dir.groups.length}, преподавателей ${linkedT} из ${S.dir.teachers.length}.</p>
        ${rep ? `<div class="note ok">Загружено ${rep.at.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}: ${rep.directory ? `групп ${rep.directory.groups}, преподавателей ${rep.directory.teachers}, кабинетов ${rep.directory.rooms}` : ''}${rep.load ? `; нагрузка ${rep.load.year} г.: ${rep.load.groups} групп, ${rep.load.rows} строк, ${rep.load.hours} ч/год${rep.load.kept ? `, ручных правок сохранено ${rep.load.kept}` : ''}` : ''}</div>
          ${[...new Set([...(rep.directory ? rep.directory.fuzzy : []), ...(rep.load ? rep.load.fuzzy : [])])].length ? `<details open><summary class="hint">Связано по похожему написанию — проверьте</summary>${[...new Set([...(rep.directory ? rep.directory.fuzzy : []), ...(rep.load ? rep.load.fuzzy : [])])].map((x) => `<div class="hint">• ${esc(x)}</div>`).join('')}</details>` : ''}
          ${[...new Set([...(rep.load ? rep.load.groupsNew : []), ...(rep.directory ? rep.directory.groupsNew : [])])].length ? `<details><summary class="hint">Группы есть в Kundoluk, но не было в Excel</summary><div class="hint">${[...new Set([...(rep.load ? rep.load.groupsNew : []), ...(rep.directory ? rep.directory.groupsNew : [])])].map(esc).join(', ')}</div></details>` : ''}` : ''}
      </div></div>
      <div class="card"><div class="hd"><h3>Запись расписания в Kundoluk</h3></div><div class="bd">
        ${renderKdWrite()}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:8px 0"><button class="btn" data-act="kd-captures" ${i ? '' : 'disabled'}>Показать пойманные запросы</button>${(S.kdCaptures || []).length ? '<button class="btn" data-act="kd-copy">Скопировать</button>' : ''}<button class="btn" data-act="kd-plan">Проверить готовность черновика</button></div>
        ${S.kdCaptures && S.kdCaptures.length ? (() => { const c = sortCaptures(S.kdCaptures); return `<div class="note ${c.fresh.length ? 'ok' : 'warn'}">${c.known.length ? `Поймано и уже известно: ${c.known.map((k) => k.name).join(', ')}.<br>` : ''}${c.fresh.length ? `<b>Есть новые запросы: ${c.fresh.length}.</b> Если запись не удалась, нажмите «Скопировать» и пришлите их.` : ''}</div>`; })() : ''}${S.kdCaptures ? (S.kdCaptures.length ? `<div style="max-height:220px;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:6px 10px">${S.kdCaptures.map((c) => `<div class="diffl"><b>${esc(c.method)}</b> ${esc(c.path)} <span class="muted">→ ${c.status}</span><div class="hint" style="white-space:pre-wrap;word-break:break-all">${esc(String(c.body).slice(0, 300))}</div></div>`).join('')}</div>` : '<div class="hint">Пока ничего не поймано.</div>') : ''}
        ${plan ? `<div class="note ${plan.problems.length ? 'warn' : 'ok'}" style="margin-top:8px">Готово к записи: <b>${plan.ready}</b> из ${plan.total} уроков.${plan.problems.length ? '<br>' + plan.problems.slice(0, 8).map((p) => `• ${esc(p.msg)} — ${p.count}`).join('<br>') : ''}</div>` : ''}
      </div></div></div>`;
    }
    {
      const localG = S.dir.groups.filter((g) => !g.kundolukId).length, localT = S.dir.teachers.filter((t) => !t.kundolukId).length;
      const nMap = Object.keys(S.dir.subjectMap || {}).filter((k) => !k.endsWith('|auto')).length;
      const bells = BELLS();
      const cl = S.cleanup;
      html += `<div class="cols" style="margin-top:14px"><div class="card"><div class="hd"><h3>Только данные Kundoluk</h3></div><div class="bd">
        <p class="hint" style="margin-top:0">Когда группы загружены из Kundoluk, программа работает только с ними: Excel ничего не создаёт, а привязывает уроки к группам и строкам нагрузки Kundoluk.</p>
        <p class="hint">Локальных (не из Kundoluk): групп <b>${localG}</b>, преподавателей <b>${localT}</b>. Они остались от прошлых импортов Excel — из-за них расписание «раздваивалось».</p>
        <button class="btn" data-act="cleanup-dry" ${localG || localT ? '' : 'disabled'}>Убрать локальные…</button>
        ${cl ? `<div class="note warn" style="margin-top:8px">Будет удалено: групп ${cl.groups.length}${cl.groups.length ? ' (' + cl.groups.slice(0, 12).map(esc).join(', ') + (cl.groups.length > 12 ? '…' : '') + ')' : ''}, преподавателей ${cl.teachers.length}, строк своей нагрузки ${cl.loadRows}, уроков в черновиках ${cl.lessons}; у ${cl.lessonsTeacherless} уроков преподаватель заменится на преподавателя из нагрузки. Опубликованные версии не меняются.<div style="margin-top:6px"><button class="btn danger sm" data-act="cleanup-do">Удалить</button> <button class="btn sm" data-act="cleanup-cancel">Отмена</button></div></div>` : ''}
        ${(S.dir.removedKd || []).length ? `<p class="hint">Удалённые группы Kundoluk (не загружаются): ${S.dir.removedKd.map((x) => esc(x.code)).join(', ')} <button class="btn sm" data-act="kd-restore">Вернуть все</button></p>` : ''}
        <hr style="border:0;border-top:1px solid var(--line);margin:12px 0">
        <p class="hint" style="margin-top:0">Запомнено соответствий «предмет в Excel → предмет нагрузки»: <b>${nMap}</b>. Они подставляются при следующих импортах.</p>
        <button class="btn sm" data-act="forget-map" ${nMap ? '' : 'disabled'}>Забыть все</button>
      </div></div>
      <div class="card"><div class="hd"><h3>Звонки (${bells.length})</h3></div><div class="bd">${bells.length ? bells.map((b) => `<div style="margin-bottom:6px"><b>${esc(b.name)}</b> <span class="hint">${(b.hours || []).map((h) => h.lesson + ') ' + h.bell).join(' · ')}</span> <span class="muted">— групп: ${S.dir.groups.filter((g) => g.bellId === b.id).length}</span></div>`).join('') : '<p class="hint" style="margin:0">Звонки загрузятся вместе с данными из Kundoluk.</p>'}
        <p class="hint">Звонки группы: выбранные вручную (карточка группы) → правило → заданные в Kundoluk → подобранные по времени из Excel → по смене группы. Время уроков ставится по звонкам; П/О и П/П — весь день от первой до последней пары.</p></div></div></div>`;
    }
    html += `<div class="card" style="margin-top:14px"><div class="hd"><h3>Для журнала Kundoluk+</h3></div><div class="bd"><p style="margin-top:0">Опубликованное расписание отдаётся по публичному API — его читает журнал преподавателя и сайт:</p>
      <code style="display:block;white-space:pre-wrap;background:#f5f6f8;padding:8px;border-radius:6px">GET /api/public/schedule?week=${S.weekId}
  &teacher=&lt;id&gt; | &kundolukTeacherId=&lt;guid&gt;
  &group=&lt;id&gt; | &groupCode=WEB-7/26 | &kundolukGradeId=&lt;guid&gt;</code></div></div>`;
  html += '<p class="hint">Настройки, резервная копия, СКУД и журнал изменений — на вкладке <a href="#" data-act="tab" data-v="settings">⚙ Настройки</a>.</p>';
  return html;
}

// ---------- запись расписания в Kundoluk ----------
const kdState = () => (S.kd && S.kd.weekId === S.weekId ? S.kd : (S.kd && S.kd.on ? S.kd : (S.kd = { weekId: S.weekId })));
const kdName = (w) => `Kundoluk+ ${fmtDM(w)}–${fmtDM(addDays(w, 5))}`;
const kdVersion = () => ((S.week && S.week.versions) || []).slice(-1)[0] || null;
// что стоит поправить до записи: потом в Kundoluk придётся записывать заново
function kdChecks() {
  const ls = S.week.draft.filter((l) => l.kind !== 'practice' && !l.cancelled), out = [], noRoom = ls.filter((l) => !l.room).length;
  if (S.week.conflictSummary.error) out.push([`В черновике ${plural(S.week.conflictSummary.error, 'ошибка', 'ошибки', 'ошибок')}`, 'Показать', 'data-act="tab" data-v="draft"']);
  if (noRoom) out.push([`Без кабинета: ${plural(noRoom, 'занятие', 'занятия', 'занятий')} из ${ls.length} — в Kundoluk кабинет будет пустым`, 'Указать кабинеты', 'data-act="goto-dir" data-dir="subjects"']);
  const pp = S.dir.groups.filter((g) => !g.inactive && !g.ppAuto && (g.practice || []).some((p) => p.kind !== 'dual' && (p.days || []).length && p.source !== 'kundoluk')).length;
  if (pp) out.push([`Конец П/П не посчитан: ${plural(pp, 'группа', 'группы', 'групп')} — кто-то может учиться в дни практики`, 'Посчитать', 'data-act="pl-goto" data-v="po"']);
  if (!kdVersion()) out.push(['Неделя не опубликована в программе. Все группы сразу записываются только после публикации', 'К черновику', 'data-act="tab" data-v="draft"']); else if (S.week.pendingChanges.total) out.push([`После публикации вы изменили черновик (${S.week.pendingChanges.total}). В Kundoluk уйдёт опубликованное`, 'К черновику', 'data-act="tab" data-v="draft"']);
  return out;
}
function renderKdWrite() {
  const gs = S.dir.groups.filter((g) => g.kundolukId && !g.inactive && ((S.week && S.week.draft) || []).some((l) => l.groupId === g.id && l.kind !== 'practice')).sort((a, b) => a.code.localeCompare(b.code, 'ru', { numeric: true })), k = kdState(), on = KD.alive();
  if (k.on) return `<p style="margin-top:0"><b>Записываю неделю ${esc(weekLabel(k.weekId))}.</b> Не закрывайте эту вкладку и вкладку Kundoluk.</p><div id="kd-prog">${kdProg(k)}</div><button class="btn danger" data-act="kd-stop" ${k.stop ? 'disabled' : ''}>${k.stop ? 'Останавливаю…' : 'Остановить'}</button>`;
  if (!gs.length) return `<div class="note">В черновике ${esc(weekLabel(S.weekId))} нет уроков. Выберите неделю, где расписание составлено.</div>`;
  const ck = kdChecks(), r = k.res, why = (es) => Object.entries(es.reduce((m, e) => { m[e.error] = (m[e.error] || 0) + 1; return m; }, {})).map(([e, n]) => `${esc(e)}${n > 1 ? ` — ${n}` : ''}`).join('; ');
  return `<p style="margin-top:0">Программа создаёт у группы жүгүртмө <b>«${esc(kdName(S.weekId))}»</b>, записывает уроки и сверяет, что сохранилось. Ваши жүгүртмө и недели не меняются, <b>ничего не публикуется</b>.</p>
    ${ck.length ? `<div class="note warn"><b>До записи проверьте:</b>${ck.map(([t, n, at]) => `<div style="margin-top:4px">• ${esc(t)} <a href="#" ${at}>${n}</a></div>`).join('')}</div>` : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px"><button class="btn primary" data-act="kd-all" ${on && kdVersion() ? '' : 'disabled'}>Записать все группы — ${esc(weekLabel(S.weekId))}</button></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px"><select class="inp" id="kd-try-g">${gs.map((g) => `<option value="${g.id}" ${k.one === g.id ? 'selected' : ''}>${esc(g.code)}</option>`).join('')}</select><button class="btn" data-act="kd-try" ${on ? '' : 'disabled'}>Записать одну группу из черновика</button></div>
    ${on ? '' : '<p class="hint">Сначала включите мост: откройте Kundoluk и нажмите закладку «⚡».</p>'}
    ${k.old ? '<div class="note err"><b>Закладка «⚡ Мост расписания» старая.</b> Откройте «Подробнее / выйти», перетащите закладку на панель заново, нажмите её на сайте Kundoluk и повторите.</div>' : ''}
    ${r ? `${r.broken ? `<div class="note err"><b>Запись прервалась:</b> ${esc(r.broken)}. Включите мост и нажмите ту же кнопку: программа продолжит с того же места.</div>` : r.stopped ? '<div class="note warn"><b>Остановлено.</b> Нажмите ту же кнопку — программа продолжит с того же места.</div>' : ''}
      <div class="note ${r.items.some((x) => x.errors.length) ? 'warn' : 'ok'}"><b>Записано групп: ${r.items.filter((x) => x.ok && !x.errors.length && !x.stopped).length} из ${r.n}</b>, уроков ${r.items.reduce((n, x) => n + x.ok, 0)}.${r.items.some((x) => x.noRoom) ? ' У части уроков в программе нет кабинета.' : ''}${r.replaced ? ` Замен: ${r.replaced} — в Kundoluk их оформляют отдельно, записан постоянный преподаватель.` : ''}</div>
      ${r.problems && r.problems.length ? `<div class="note warn"><b>Не отправлено уроков: ${r.problems.reduce((n, x) => n + x.count, 0)}</b> — ${r.problems.slice(0, 6).map((x) => `${esc(x.msg)}${x.count > 1 ? ` (${x.count})` : ''}`).join('; ')}</div>` : ''}
      <div class="kdlist"><table class="tlist"><thead><tr><th>Группа</th><th>Жүгүртмө</th><th>Уроков</th><th></th></tr></thead><tbody>${r.items.map((x) => `<tr><td><b>${esc(x.code)}</b></td><td>${esc(x.name || '—')}</td><td class="nowrap">${x.ok} из ${x.total}</td><td>${x.errors.length ? `<span class="st-over">${why(x.errors)}</span>` : x.stopped ? 'не дописано' : x.skipped ? '<span class="muted">уже было записано</span>' : '<span class="st-ok">✓</span>'}</td></tr>`).join('')}</tbody></table></div>
      <p class="hint">Дальше — в Kundoluk: откройте недели группы, выберите для недели этот жүгүртмө и опубликуйте.</p>` : ''}`;
}
const kdProg = (k) => { const p = k.step; return p ? `<div style="height:8px;border-radius:6px;background:var(--line);overflow:hidden"><div style="height:100%;background:var(--acc);width:${Math.round(((p.i + (p.of ? p.k / p.of : 0)) / p.n) * 100)}%"></div></div><p class="hint">Группа ${p.i + 1} из ${p.n}: <b>${esc(p.code)}</b>${p.k ? `, урок ${p.k} из ${p.of}` : ''}</p>` : '<span class="spinner"></span>'; };
async function kdWrite(gid) {
  const k = kdState(), w = S.weekId, ver = gid ? 'draft' : (kdVersion() || {}).version; if (k.on) return; k.one = gid || k.one; k.old = false; k.res = null;
  if (!(await act(() => KD.canWrite()))) { k.old = KD.alive(); render(); return; }
  const plan = await act(() => api.kundolukPlan(w, ver)); if (!plan) return;
  const by = new Map(S.dir.groups.filter((g) => g.kundolukId && !g.inactive && (!gid || g.id === gid)).map((g) => [g.kundolukId, g])), gs = [];
  for (const [kid, g] of by) { const items = plan.items.filter((i) => i.gradeId === kid); if (items.length) gs.push({ groupId: g.id, code: g.code, gradeId: kid, items, bellId: bellFor(items, S.settings.kundolukBells || []) }); }
  if (!gs.length) { toast('Уроки не связаны с нагрузкой Kundoluk', 'err'); return; }
  gs.sort((a, b) => a.code.localeCompare(b.code, 'ru', { numeric: true })); const n = gs.reduce((x, g) => x + g.items.length, 0);
  if (!(await ask(`Записать в Kundoluk ${gid ? `группу ${gs[0].code}` : `групп: ${gs.length}`}, уроков: ${n}? У каждой группы появится жүгүртмө «${kdName(w)}». Ваши жүгүртмө и недели не изменятся, публикации не будет.`, 'Записать'))) return;
  Object.assign(k, { on: true, stop: false, step: null }); render();
  const rooms = new Map(S.dir.rooms.filter((x) => x.kundolukId).map((x) => [x.name, x.kundolukId])); let r = null;
  try { r = await writeAll(gs, { name: kdName(w), rooms, stop: () => k.stop, onStep: (p) => { k.step = p; const el = $('#kd-prog'); if (el) el.innerHTML = kdProg(k); } }); } catch (e) { r = { items: [], broken: e.message }; }
  Object.assign(k, { on: false, step: null, res: { ...r, n: gs.length, replaced: gid ? 0 : plan.replaced, problems: gid ? [] : plan.problems } });
  const bad = r.items.reduce((x, y) => x + y.errors.length, 0), done = !r.broken && !r.stopped;
  if (!gid && done) { await api.kundolukPushed(w, ver, { ok: r.items.reduce((x, y) => x + y.ok, 0), errors: bad }).catch(() => null); if (S.weekId === w) await loadWeek(); }
  toast(done ? (bad ? `Записано, замечаний: ${bad}` : 'Записано в Kundoluk') : 'Запись не закончена', done && !bad ? '' : 'err'); render();
}

// ---------- замены и явка ----------
function openAbsence(tid) {
  const ts = [...S.dir.teachers].filter((t) => !strict() || t.kundolukId).sort((a, b) => a.short.localeCompare(b.short, 'ru'));
  openModal(`<div class="hd"><h3>Отсутствует преподаватель — замены</h3></div><div class="bd">
    <div class="row2"><div class="field"><label>Преподаватель</label><select class="inp" id="abs-t"><option value="">—</option>${ts.map((t) => `<option value="${t.id}" ${t.id === tid ? 'selected' : ''}>${esc(t.short)}</option>`).join('')}</select></div>
    <div class="field"><label>Дни (${esc(weekLabel(S.weekId))})</label><div>${DAYS_SHORT.map((d, i) => `<label class="check" style="display:inline-flex;margin-right:6px"><input type="checkbox" name="abs-day" value="${i}">${d}</label>`).join('')}</div></div></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-act="abs-find">Подобрать замены</button><button class="btn" data-act="aw-open">🏥 Дольше недели — больничный, отпуск…</button>${S.pl3 && S.pl3.configured ? '<button class="btn" data-act="abs-skud">🔎 Кто не пришёл сегодня (СКУД)</button>' : ''}</div>
    <div id="abs-skud" style="margin-top:8px"></div>
    <p class="hint">Для каждого урока — свободные в это время преподаватели (по звонкам и явке), сначала те, кто ведёт этот предмет или эту группу и у кого рядом пара. Замены не пересекаются между собой.</p>
    <div id="abs-res"></div></div>
    <div class="ft"><button class="btn" data-act="close">Отмена</button><button class="btn primary" id="abs-apply" data-act="abs-apply" disabled>Поставить замены</button></div>`, 'wide');
}
function openAvail(id) {
  const t = S.dir.teachers.find((x) => x.id === id);
  openModal(`<div class="hd"><h3>Явка — ${esc(t.short)}</h3></div><div class="bd">
    <p class="hint" style="margin-top:0">Когда преподаватель может вести. Генерация и замены это учитывают, проверка покажет урок вне явки.</p>
    ${DAYS.map((d, i) => { const a = availOf({ avail: t.avail }, i); const m = !a ? 'all' : a === 'off' ? 'off' : 'time'; return `<div class="row3" style="align-items:center;margin-bottom:6px"><b>${d}</b><select class="inp" name="av-m${i}"><option value="all" ${m === 'all' ? 'selected' : ''}>весь день</option><option value="time" ${m === 'time' ? 'selected' : ''}>в часы…</option><option value="off" ${m === 'off' || (t.offDays || []).includes(i) ? 'selected' : ''}>не приходит</option></select><span><input class="inp" type="time" name="av-f${i}" value="${a && a.from ? a.from : ''}" style="width:96px"> – <input class="inp" type="time" name="av-t${i}" value="${a && a.to ? a.to : ''}" style="width:96px"></span></div>`; }).join('')}
  </div><div class="ft"><button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="avail-save" data-id="${id}">Сохранить</button></div>`);
}

// ---------- анкета преподавателей ----------
async function loadSurvey() {
  if (api.mode === 'local') { S.survey = { local: true }; return; }
  const [links, review, common] = await Promise.all([api.surveyLinks(), api.surveyReview(), api.surveyCommon({})]);
  S.survey = { links, review, common };
}
const surveyUrl = (t) => `${location.origin}/s/${t}`;
function renderSurvey() {
  const sv = S.survey;
  if (!sv) return '<div class="empty-state"><span class="spinner"></span></div>';
  if (sv.local) return '<div class="empty-state"><h2>Анкета работает на сервере</h2><p>Преподаватели открывают личные ссылки на вашем сайте (Render). В демо в браузере её нет.</p></div>';
  const done = sv.links.filter((x) => x.submittedAt).length, opened = sv.links.filter((x) => x.openedAt && !x.submittedAt).length;
  const nw = sv.review.filter((r) => r.status === 'new');
  const KIND = { hours: 'часы', vacancy: 'вакансия → ведёт', notMine: 'не ведёт', missing: 'нет в нагрузке', poDays: 'дни П/О', note: 'заметка' };
  const ACT = { hours: 'Принять часы', vacancy: 'Назначить', notMine: 'Убрать из строки', poDays: 'Сделать правило' };
  let html = `<div class="kpis"><div class="kpi"><b>${done}</b><span>ответили</span></div><div class="kpi"><b>${opened}</b><span>открыли, не отправили</span></div><div class="kpi"><b>${sv.links.length - done - opened}</b><span>не открывали</span></div><div class="kpi ${nw.length ? 'bad' : ''}"><b>${nw.length}</b><span>исправлений на проверку</span></div></div>
  ${renderCommonLink(sv)}
  <p class="hint">Можно и по-старому: каждому — личная ссылка без пароля (не пересылайте чужие). В анкете уже заполнены его нагрузка из Kundoluk и расписание. <b>Сразу в программу</b> попадают явка, кабинет, максимум пар, прочитанные часы и «могу заменить». <b>На проверку вам</b> — исправления нагрузки: принять в программе или исправить в Kundoluk.</p>`;
  if (nw.length) {
    html += `<div class="card"><div class="hd"><h3>На проверку (${nw.length})</h3></div><table class="tlist"><tbody>${nw.map((r) => `<tr><td class="nowrap"><b>${esc(r.teacher)}</b></td><td><span class="badge">${KIND[r.kind] || r.kind}</span> ${esc(r.text)}</td><td class="nowrap">${ACT[r.kind] ? `<button class="btn sm primary" data-act="sv-dec" data-t="${r.teacherId}" data-i="${r.id}" data-a="accept">${ACT[r.kind]}</button> ` : ''}<button class="btn sm" data-act="sv-dec" data-t="${r.teacherId}" data-i="${r.id}" data-a="done" title="Исправлено в Kundoluk / учтено">Учтено</button> <button class="btn sm ghost" data-act="sv-dec" data-t="${r.teacherId}" data-i="${r.id}" data-a="reject">Отклонить</button></td></tr>`).join('')}</tbody></table>
      <p class="hint" style="padding:0 12px">«Принять часы» — программа считает по исправленным часам (сохраняется и после загрузки из Kundoluk), но лучше исправить и в Kundoluk. «Нет в нагрузке» добавляется только в Kundoluk — после исправления нажмите «Загрузить» из Kundoluk.</p></div>`;
  }
  html += `<div class="card" style="margin-top:12px"><div class="hd"><h3>Ссылки (${sv.links.length})</h3><div class="spacer"></div><button class="btn sm" data-act="sv-copy-all" data-only="">Скопировать все</button><button class="btn sm" data-act="sv-copy-all" data-only="1">Скопировать для не ответивших</button></div>
    <table class="tlist"><thead><tr><th>Преподаватель</th><th>Строк нагрузки</th><th>Статус</th><th>Ссылка</th></tr></thead><tbody>
    ${sv.links.map((x) => `<tr><td><b>${esc(x.short)}</b> <span class="muted">${esc(x.full)}</span></td><td>${x.rows}</td><td>${x.submittedAt ? `<span class="st-ok">ответил ${new Date(x.submittedAt).toLocaleDateString('ru')}</span>${x.review ? ` · <span class="st-under">${x.review} на проверку</span>` : ''}` : x.openedAt ? '<span class="st-under">открыл</span>' : '<span class="muted">не открывал</span>'}</td>
      <td class="nowrap"><button class="btn sm ghost" data-act="sv-copy" data-u="${surveyUrl(x.token)}">📋 Копировать</button> <a class="btn sm ghost" href="${surveyUrl(x.token)}?by=admin" target="_blank" title="Открыть с ответами преподавателя и исправить">✎ Исправить</a> <a class="btn sm ghost" target="_blank" href="https://wa.me/?text=${encodeURIComponent(`${x.full || x.short}, заполните, пожалуйста, анкету для расписания (3–5 минут): ${surveyUrl(x.token)}`)}">WhatsApp</a></td></tr>`).join('')}
    </tbody></table></div>`;
  return html;
}

const commonUrl = (t) => `${location.origin}/s/c/${t}`;
const commonMsg = (u) => `Уважаемые преподаватели! Чтобы расписание составлялось без ошибок, заполните, пожалуйста, короткую анкету (5 минут, с телефона):\n${u}\n\nНайдите себя по фамилии — ваши группы и предметы уже подставлены, нужно только проверить: в какие дни и часы вы можете вести, сколько часов уже прочитано, что в нагрузке не так. После анкеты там же будет ваше расписание — сохраните страницу в закладки.`;
function renderCommonLink(sv) {
  const c = sv.common || {};
  const notYet = sv.links.filter((x) => x.rows && !x.submittedAt);
  return `<div class="card common-link"><div class="hd"><h3>Одна ссылка для всех</h3><div class="spacer"></div>${c.enabled ? '<span class="badge ok">включена</span>' : '<span class="badge">выключена</span>'}</div><div class="bd">
    <p style="margin-top:0">Отправьте одну ссылку в общий чат преподавателей. Каждый вводит свою фамилию, видит свои группы и предметы из Kundoluk, нажимает «Это я» — и заполняет свою анкету.</p>
    <div class="cl-row"><input class="inp" readonly value="${esc(commonUrl(c.token || ''))}" onclick="this.select()"><button class="btn primary" data-act="sv-common-copy">📋 Скопировать с текстом</button><button class="btn" data-act="sv-common-copy" data-plain="1">Только ссылку</button></div>
    <details><summary class="hint">Текст сообщения</summary><pre class="cl-msg">${esc(commonMsg(commonUrl(c.token || '')))}</pre></details>
    <div class="cl-row" style="margin-top:8px"><label class="check"><input type="checkbox" data-act="sv-common-on" ${c.enabled ? 'checked' : ''}> ссылка работает</label><button class="btn sm ghost" data-act="sv-common-regen" title="Старая ссылка перестанет работать">Заменить ссылку</button>
    ${notYet.length ? `<button class="btn sm" data-act="sv-remind">Напоминание тем, кто не ответил (${notYet.length})</button>` : ''}</div>
    <p class="hint">Ссылка общая, поэтому найти можно любого преподавателя. Каждый ответ виден в журнале, а исправления нагрузки всё равно идут вам на проверку. Если ссылка ушла не туда — «Заменить ссылку».</p>
  </div></div>`;
}

// ---------- настройка один раз ----------
const WD = ['понедельник', 'вторник', 'среду', 'четверг', 'пятницу', 'субботу', 'воскресенье'];
function renderSetup() {
  const st = S.setup;
  if (!st) return '<div class="empty-state"><span class="spinner"></span></div>';
  const ok = (b) => `<span class="badge ${b ? 'ok' : 'warn'}">${b ? '✓' : '!'}</span>`;
  const k = st.kundoluk, bells = BELLS();
  const ap = st.autopilot || {};
  const pubNeed = st.publish.groups.filter((x) => x.how === 'choose' || x.how === 'none');
  let html = `<p class="hint" style="margin-top:0">Здесь всё, что задаётся один раз. Дальше программа сама: берёт группы и нагрузку из Kundoluk, ставит смены и звонки по правилам, П/П — по графику, считает прочитанные часы, готовит каждую неделю и подбирает замены.</p>`;
  // 1. Kundoluk
  html += `<div class="card setup"><div class="hd"><h3>${ok(k.groups && k.loadRows)} 1. Данные из Kundoluk</h3><div class="spacer"></div><button class="btn sm" data-act="${KD.alive() ? 'kd-sync' : 'kd-connect'}" ${api.mode === 'local' ? 'disabled' : ''}>⟳ Загрузить</button></div><div class="bd">
    Групп ${k.groups}, преподавателей ${k.teachers}, строк нагрузки ${k.loadRows}, звонков ${k.bells}, график недель у ${k.weeks} групп${k.loadAt ? ` · загружено ${new Date(k.loadAt).toLocaleString('ru')}` : ''}.
    ${k.local ? `<div class="note warn">Есть ${k.local} групп не из Kundoluk — <a href="#" data-act="goto-dir" data-dir="kundoluk">убрать</a>.</div>` : ''}
    <div class="hint">Из расписаний Kundoluk ничего не берём — они заполнены неточно. Берём только справочники: группы, преподаватели, нагрузка (часы в год, кто ведёт), звонки и график учебного процесса.</div></div></div>`;
  // 2. правила групп
  html += `<div class="card setup"><div class="hd"><h3>${ok(st.shifts.withBell === st.shifts.groups)} 2. Смены, звонки, часы дня П/О</h3><div class="spacer"></div><button class="btn sm" data-act="goto-grp" data-v="rules">Правила групп</button><button class="btn sm" data-act="goto-grp" data-v="shifts">Смены и звонки</button></div><div class="bd">Звонки есть у ${st.shifts.withBell} из ${st.shifts.groups} групп: по правилам — ${st.shifts.byRule}, вручную — ${st.shifts.manual}, остальные — из Kundoluk или по времени Excel. Правило задаётся один раз («раздел 1 курс → 2 смена») и подхватывает новые группы.</div></div>`;
  // 3. график
  html += `<div class="card setup"><div class="hd"><h3>${ok(st.graph.groups || st.graph.holidays)} 3. График П/П и каникулы</h3><div class="spacer"></div><button class="btn sm" data-act="goto-set" data-v="week">Каникулы и рабочая неделя</button><button class="btn sm" data-act="pl-goto" data-v="graph">График года</button></div><div class="bd">График П/П задан у ${st.graph.groups} групп, каникул ${st.graph.holidays}, кодов недель Kundoluk сопоставлено ${st.graph.mapped}. Генерация сама ставит П/П на весь день и не ставит уроки в каникулы.</div></div>`;
  // 4. часы
  html += `<div class="card setup"><div class="hd"><h3>${ok(st.taught.fixed > 0)} 4. Прочитанные часы</h3></div><div class="bd">
    <p class="hint" style="margin-top:0">Как считается: точка отсчёта (зафиксированные или введённые часы, ответы анкеты) + наши опубликованные недели после неё. Расписания Kundoluk не учитываем — они заполнены неточно. Без точки отсчёта — по плану: доля прошедших учебных дней графика.</p>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button class="btn sm" data-act="fix-taught">Зафиксировать прочитанное на ${esc(weekLabel(S.weekId))}</button><label class="check"><input type="checkbox" id="fix-over"> перезаписать введённое вручную</label><button class="btn sm" data-act="goto-archive">📚 Прошлые недели из Excel (архив)</button></div>
    <p class="hint">Точка отсчёта есть у ${st.taught.fixed} из ${st.taught.rows} строк нагрузки. Поправить отдельный предмет — «Нагрузка → По группам», колонка «Прочит.».</p></div></div>`;
  // 5. явка
  html += `<div class="card setup"><div class="hd"><h3>${ok(st.teachers.avail > 0)} 5. Явка преподавателей</h3><div class="spacer"></div><button class="btn sm" data-act="goto-survey">📝 Анкета преподавателей</button><button class="btn sm" data-act="goto-dir" data-dir="teachers">Преподаватели</button></div><div class="bd">Проще всего — разослать анкету: каждый сам укажет явку, кабинет, прочитанные часы и проверит свою нагрузку. Явка задана у ${st.teachers.avail} из ${st.teachers.total} преподавателей (дни, время с–до). Её учитывают генерация и замены. Остальные — «весь день».</div></div>`;
  // 6. правила предметов
  html += `<div class="card setup"><div class="hd"><h3>${ok(st.subjects.rules > 0)} 6. Правила предметов</h3><div class="spacer"></div><button class="btn sm" data-act="goto-dir" data-dir="subjects">Открыть</button></div><div class="bd">Правил: ${st.subjects.rules}. Например: «Ф/В» → спортзал и не 1-й парой; «П/О» → только Вт, Чт.</div></div>`;
  // 7. публикация
  html += `<div class="card setup"><div class="hd"><h3>${ok(!pubNeed.length && st.publish.groups.length)} 7. Публикация в Kundoluk — какой жүгүртмө</h3></div><div class="bd">
    <p class="hint" style="margin-top:0">У каждой группы в Kundoluk свой жүгүртмө («1-смена», «2-смена»…). Выбирается сам: вручную → правило (Группы → Правила) → по смене группы → единственный. ${st.publish.groups.length - pubNeed.length} из ${st.publish.groups.length} групп определены.</p>
    ${pubNeed.length && pubNeed.every((x) => !x.names.length) ? `<div class="note warn">Жүгүртмө групп ещё не загружены — нажмите «⟳ Загрузить» в п. 1 (недели групп из Kundoluk).</div>` : pubNeed.length ? `<table class="tlist"><thead><tr><th>Группа</th><th>Жүгүртмө</th></tr></thead><tbody>${pubNeed.map((x) => `<tr><td>${esc(x.code)}</td><td>${x.names.length ? `<select class="inp" data-act="jug" data-g="${x.id}"><option value="">— выберите —</option>${x.names.map((n) => `<option>${esc(n)}</option>`).join('')}</select>` : '<span class="muted">в Kundoluk нет жүгүртмө (загрузите недели групп)</span>'}</td></tr>`).join('')}</tbody></table>` : ''}
    <p class="hint">Сама запись уроков в Kundoluk включится, когда будет пойман запрос сохранения урока в жүгүртмө.</p></div></div>`;
  // 8. автопилот
  html += `<div class="card setup"><div class="hd"><h3>${ok(ap.enabled)} 8. Автопилот недели</h3><div class="spacer"></div><button class="btn sm" data-act="goto-set" data-v="auto">Открыть</button></div><div class="bd">${ap.enabled ? `Включён: каждую неделю в ${WD[ap.weekday ?? 4]} после ${ap.hour ?? 15}:00 готовит черновик следующей недели.` : 'Выключен. Может каждую неделю сам готовить черновик следующей недели по прошлой неделе, графику и нагрузке.'}</div></div>`;
  return html;
}
const readRules = (sel) => $$(sel).map((tr) => { const o = {}; for (const el of $$('[data-r]', tr)) o[el.dataset.r] = el.value; o.notPairs = $$('[data-np]:checked', tr).map((x) => +x.dataset.np); o.days = $$('[data-dd]:checked', tr).map((x) => +x.dataset.dd); return o; });
// правила групп: отмеченные дни — это учебные дни
const readGrRules = () => readRules('tr[data-grr]').map(({ days, notPairs, ...r }, i) => ({ ...(S.grRules || S.settings.groupRules || [])[i], ...r, workDays: days }));

// ---------- смены и звонки ----------
function renderShifts() {
  const bells = BELLS();
  const howB = { manual: 'вручную', rule: 'по правилу', kundoluk: 'из Kundoluk', excel: 'по времени Excel', shift: 'по смене' };
  const shiftAuto = (g) => { if (g.ruleShift) return g.ruleShift; const m = String(g.bellName || '').match(/(\d)\D{0,3}смен/i); return g.shift || (m ? +m[1] : null); };
  const lb = S.editBells || (S.settings.localBells || []);
  let html = `<div class="cols"><div class="card"><div class="hd"><h3>Звонки</h3></div><div class="bd">
    ${(S.settings.kundolukBells || []).map((b) => `<div style="margin-bottom:6px"><b>${esc(b.name)}</b> <span class="badge acc">Kundoluk</span> <span class="hint">${(b.hours || []).map((h) => h.lesson + ') ' + h.bell).join(' · ')}</span> <span class="muted">— групп: ${S.dir.groups.filter((g) => g.bellId === b.id).length}</span> <button class="btn sm ghost" data-act="bell-copy" data-id="${b.id}" title="Сделать свои звонки на основе этих">⧉</button></div>`).join('') || '<p class="hint" style="margin-top:0">Звонки Kundoluk загрузятся вместе с данными из Kundoluk.</p>'}
    <hr style="border:0;border-top:1px solid var(--line);margin:10px 0">
    <b>Свои звонки</b> <span class="hint">— если нужных нет в Kundoluk (например, смена с 11:25)</span>
    ${lb.map((b, i) => `<div class="bell-ed" data-bi="${i}"><input class="inp" data-bf="name" value="${esc(b.name)}" placeholder="Название, напр. «Смена 11:25»" style="width:200px">
      ${[0, 1, 2, 3, 4, 5].map((k) => `<input class="inp" data-bf="h${k}" value="${esc(((b.hours || [])[k] || {}).bell || '')}" placeholder="${k + 1}) 08:00-09:20" style="width:110px">`).join('')}
      <button class="btn sm ghost" data-act="bell-del" data-i="${i}">✕</button> <span class="muted">групп: ${S.dir.groups.filter((g) => b.id && g.bellId === b.id).length}</span></div>`).join('')}
    <div style="margin-top:8px;display:flex;gap:6px"><button class="btn sm" data-act="bell-add">+ свои звонки</button><button class="btn primary sm" data-act="bell-save">Сохранить звонки</button></div>
  </div></div>
  <div class="card"><div class="hd"><h3>Как выбираются звонки группы</h3></div><div class="bd"><p class="hint" style="margin-top:0">1) выбранные вручную; 2) заданные группе в Kundoluk; 3) подобранные по времени из Excel (только «1-смена»/«2-смена»); 4) по смене группы — звонки, в названии которых номер смены.<br>Смену можно задать вручную — тогда звонки «по смене» берутся по ней. Время уроков ставится по звонкам, П/О и П/П — от первой до последней пары. В черновике 1 и 2 смена — отдельные таблицы.</p></div></div></div>`;
  const secs = sectionsOf(S.dir.groups.filter((g) => !g.inactive));
  html += `<div class="card" style="margin-top:14px"><div class="hd"><h3>Группы</h3><div class="spacer"></div>
    <span class="hint">Отмеченным:</span><select class="inp" id="sh-shift" style="width:110px"><option value="">смена —</option><option value="auto">авто</option><option value="1">1 смена</option><option value="2">2 смена</option></select>
    <select class="inp" id="sh-bell" style="width:170px"><option value="">звонки —</option><option value="auto">авто</option>${bells.map((b) => `<option value="${b.id}">${esc(b.name)}</option>`).join('')}</select>
    <button class="btn sm" data-act="sh-bulk">Применить</button><button class="btn primary sm" data-act="sh-save">Сохранить</button></div>
    <table class="tlist"><thead><tr><th><input type="checkbox" data-act="sh-all"></th><th>Группа</th><th>Смена</th><th>Звонки</th><th>Пары</th></tr></thead><tbody>`;
  for (const [sec, gs] of secs) {
    html += `<tr><td colspan="5" style="background:#fafbfc"><b>${esc(sec)}</b></td></tr>`;
    for (const g of gs) {
      const sa = shiftAuto(g);
      html += `<tr data-sh="${g.id}"><td><input type="checkbox" data-shsel="${g.id}"></td><td><b>${esc(g.code)}</b></td>
        <td><select class="inp" data-shf="shift" style="width:130px"><option value="">${sa ? 'авто: ' + sa + ' смена' : 'авто'}</option><option value="1" ${g.shiftManual === 1 ? 'selected' : ''}>1 смена</option><option value="2" ${g.shiftManual === 2 ? 'selected' : ''}>2 смена</option></select></td>
        <td><select class="inp" data-shf="bell" style="width:220px"><option value="">${g.bellId && !g.bellManual ? 'авто: ' + esc(g.bellName || '') + ' (' + (howB[g.bellHow] || '') + ')' : 'авто'}</option>${bells.map((b) => `<option value="${b.id}" ${g.bellManual && g.bellId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></td>
        <td class="hint nowrap">${(g.slots || []).map((t, i) => t + '–' + ((g.ends || [])[i] || '')).join(', ')}</td></tr>`;
    }
  }
  return html + '</tbody></table></div>';
}
function readBells() {
  return $$('.bell-ed').map((el) => {
    const i = +el.dataset.bi; const old = (S.editBells || S.settings.localBells || [])[i] || {};
    return { id: old.id, name: $('[data-bf=name]', el).value.trim(), hours: [0, 1, 2, 3, 4, 5].map((k) => ({ bell: $(`[data-bf=h${k}]`, el).value.trim() })).filter((h) => h.bell) };
  });
}

// ---------- график П/П ----------
const ST_LABEL = { study: '', practice: 'П/П', dual: 'Д', off: '—', holiday: 'кан.' };
function planChips(g) {
  const pl = weekPlan(g, S.weekId, S.settings);
  return `<span class="plan">${pl.map((st, i) => `<i class="st-${st}" title="${DAYS[i]}: ${{ study: 'учёба', practice: 'практика П/П', dual: 'дуальное, на предприятии', off: 'без занятий', holiday: 'каникулы' }[st]}">${DAYS_SHORT[i]}</i>`).join('')}</span>`;
}
function renderGraph() {
  const fmt = (iso) => iso ? fmtDM(iso) + '.' + iso.slice(2, 4) : '';
  let html = '<p class="hint" style="margin-top:0">Здесь — коды недель из Kundoluk. Сам график П/П: <a href="#" data-act="pl-goto" data-v="graph">План на год → График года</a>, каникулы: <a href="#" data-act="goto-set" data-v="week">Настройки → Рабочая неделя</a>.</p>';
  // недели из Kundoluk
  const codes = new Map();
  for (const g of S.dir.groups) for (const w of g.kdWeeks || []) { const c = codes.get(w.code) || { code: w.code, n: 0, groups: new Set(), weeks: new Set() }; c.n++; c.groups.add(g.id); c.weeks.add(w.weekId); codes.set(w.code, c); }
  const T = S.settings.kdWeekTypes || {};
  const MEAN = [['', '— не трогать'], ['study', 'учебная неделя (теория + П/О)'], ['practice_all', 'П/П вся неделя (Пн–Сб)'], ['practice_mf', 'П/П Пн–Пт, без учебных дней'], ['practice_mt', 'П/П Пн–Чт, Пт–Сб учёба'], ['holiday', 'каникулы'], ['off', 'без занятий']];
  html += `<div class="card"><div class="hd"><h3>График из Kundoluk</h3><div class="spacer"></div><button class="btn sm" data-act="kd-weeks" ${api.mode === 'local' || !KD.alive() ? 'disabled' : ''}>⟳ Загрузить недели групп</button></div><div class="bd">
    ${codes.size ? `<p class="hint" style="margin-top:0">Коды — из Kundoluk: «Расписание → График учебного процесса», у каждой недели группы два типа (первая и вторая половина недели). По датам похоже: <b>1_2</b> — обычная учебная неделя, <b>3_3</b> — производственная практика, <b>7_7</b> — каникулы (28.12–10.01), <b>6_6</b> — в конце года (аттестация/экзамены?), <b>0_0</b> — после окончания обучения. Проверьте по легенде на той странице. Укажите, что означает каждый код, — график П/П заполнится сам (периоды «из Kundoluk» заменяются, свои остаются).</p>
      <table class="tlist"><thead><tr><th>Код</th><th>Групп</th><th>Недели (пример)</th><th>Это</th></tr></thead><tbody>${[...codes.values()].sort((a, b) => b.n - a.n).map((c) => { const ws = [...c.weeks].sort(); return `<tr><td><b>${esc(c.code)}</b></td><td>${c.groups.size}</td><td class="hint">${ws.slice(0, 4).map(fmt).join(', ')}${ws.length > 4 ? ` … ${fmt(ws[ws.length - 1])} (${ws.length} нед.)` : ''}</td><td><select class="inp" data-act="kd-type" data-code="${esc(c.code)}">${MEAN.map(([k, n]) => `<option value="${k}" ${(T[c.code] || '') === k ? 'selected' : ''}>${n}</option>`).join('')}</select></td></tr>`; }).join('')}</tbody></table>
      <button class="btn primary sm" data-act="kd-graph" style="margin-top:8px">Заполнить график П/П по кодам</button>` : `<p class="hint" style="margin:0">${api.mode === 'local' ? 'В демо Kundoluk недоступен — задайте график вручную.' : 'Недели групп загружаются вместе с данными Kundoluk (или кнопкой справа). Тогда можно заполнить график по типам недель.'}</p>`}
  </div></div>`;
  return html;
}

// ---------- несколько недель сразу ----------
function openMulti() {
  const from = S.week.draft.length ? addDays(S.weekId, 7) : S.weekId;
  openModal(`<div class="hd"><h3>Составить на месяц</h3></div><div class="bd">
    <p style="margin-top:0">Программа готовит недели по очереди: каждая следующая учитывает часы, поставленные в предыдущих. Каникулы и П/П — по графику.</p>
    <label class="check"><input type="radio" name="mw-t" value="month" checked> весь месяц</label><label class="check"><input type="radio" name="mw-t" value="range"> несколько недель подряд</label>
    <div class="field" id="mw-month"><label>Месяц</label>${of().monthSel('mw-m', from.slice(0, 7) > of().curMonth() ? addDays(from, 5).slice(0, 7) : of().curMonth())}<span class="hint">Прошедшие недели не меняются.</span></div>
    <div class="row2" id="mw-range" hidden><div class="field"><label>Начиная с недели</label><input type="date" class="inp" id="mw-from" value="${from}"></div><div class="field"><label>Сколько недель</label><input type="number" class="inp" id="mw-n" min="1" max="20" value="4"></div></div>
    <div class="field"><label>За основу</label><label class="check"><input type="radio" name="mw-b" value="prev" checked> предыдущая неделя — меняется только нужное</label><label class="check"><input type="radio" name="mw-b" value="empty"> каждую неделю с нуля по нагрузке</label></div>
    <label class="check"><input type="checkbox" id="mw-force"> Пересоставить и те недели, где черновик уже есть (закреплённые 🔒 останутся)</label>
    <div id="mw-res"></div></div>
    <div class="ft" id="mw-ft"><button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="multi-run">Составить</button></div>`);
}
// недели месяца: все, где в этот месяц попадает хотя бы один день Пн–Сб (то же правило — в Excel на месяц)
function monthWeeks(m) {
  const out = []; for (let w = addDays(localNow(Date.parse(m + '-01T00:00:00Z')).weekId, -7); w.slice(0, 7) <= m; w = addDays(w, 7)) if ([0, 1, 2, 3, 4, 5].some((d) => addDays(w, d).slice(0, 7) === m)) out.push(w); return out;
}
async function runMulti() {
  const month = $('[name=mw-t]:checked').value === 'month' ? $('#mw-m').value : null, list = month ? monthWeeks(month).filter((w) => w >= localNow().weekId) : null;
  if (list && !list.length) return toast('Этот месяц уже прошёл', 'err');
  const n = list ? list.length : Math.max(1, Math.min(20, +$('#mw-n').value || 1)), v = list ? list[0] : $('#mw-from').value;
  if (!v) return toast('Укажите, с какой недели начать', 'err');
  const from = isoDate(mondayOf(parseIso(v))), basis = $('[name=mw-b]:checked').value, force = $('#mw-force').checked;
  const run = S.multi = { rows: [] };
  $('#mw-ft').innerHTML = '<button class="btn" data-act="multi-stop">Остановить</button>';
  const draw = (cur) => {
    const box = $('#mw-res'); if (!box) return;
    box.innerHTML = `<div class="meterline"><i style="width:${(run.rows.length / n) * 100}%"></i></div><table class="tlist"><thead><tr><th>Неделя</th><th>Занятий</th><th>Не поместилось</th><th>Ошибок</th><th></th></tr></thead><tbody>${run.rows.map((r) => `<tr><td class="nowrap">${esc(weekLabel(r.weekId))}</td>${r.error ? `<td colspan="3" class="st-over">${esc(r.error)}</td>` : r.skipped ? `<td colspan="3" class="muted">${esc(r.skipped)}</td>` : `<td>${r.lessons}</td><td class="${r.unplaced ? 'st-under' : 'st-ok'}">${r.unplaced}</td><td class="${r.errors ? 'st-over' : 'st-ok'}">${r.errors}</td>`}<td><button class="btn sm ghost" data-act="multi-goto" data-v="${r.weekId}">Открыть</button></td></tr>`).join('')}${cur ? `<tr><td>${esc(weekLabel(cur))}</td><td colspan="4"><span class="spinner"></span></td></tr>` : ''}</tbody></table>`;
  };
  for (let i = 0; i < n && S.multi === run; i++) {
    const w = addDays(from, 7 * i); draw(w);
    try { run.rows.push({ ...(await api.prepareWeek(w, { basis, force })), weekId: w }); } catch (e) { run.rows.push({ weekId: w, error: e.message || String(e) }); if (e.auth) { loginModal(); return; } }
  }
  draw(null); if (PL) PL.stale();
  if ($('#mw-ft')) $('#mw-ft').innerHTML = `${month ? '<button class="btn" data-act="mw-xlsx" data-m="' + month + '">⬇ Скачать месяц в Excel</button>' : ''}<button class="btn primary" data-act="close">Готово</button>`;
  if (S.multi === run) S.multi = null;
  S.boot = await api.bootstrap(); await loadWeek();
}

// ---------- импорт ----------
function renderImport() {
  if (S.impNeedKd) {
    return `<div class="empty-state"><h2>Сначала — данные из Kundoluk</h2><p>Группы, преподаватели и предметы берутся только из Kundoluk: Excel лишь раскладывает уроки по ним, ничего своего программа не создаёт.<br>Войдите через «⚡» и загрузите группы, преподавателей и нагрузку — потом снова перетащите Excel.</p>
      <div style="display:flex;gap:8px;justify-content:center;margin-top:14px"><button class="btn primary" data-act="${KD.alive() ? 'kd-sync' : 'kd-connect'}">${KD.alive() ? '⟳ Загрузить из Kundoluk' : '⚡ Войти в Kundoluk'}</button><button class="btn" data-act="imp-cancel">Назад</button></div></div>`;
  }
  if (!S.imp) {
    return `<div class="drop-zone" id="dz" data-act="pick-files"><div style="font-size:30px">📄</div><h2>Перетащите Excel-файлы расписания</h2>
      <p class="muted">Можно сразу несколько: «РАСПИСАНИЕ_10_мес», «2 курс», «1 курс контракт»… Все листы разбираются автоматически,<br>скрытые колонки со старыми данными пропускаются, «П/П» и «П/О» — на весь день.</p>
      <button class="btn primary">Выбрать файлы</button><input type="file" id="fileInp" multiple accept=".xlsx,.xls,.xlsm" hidden></div>
      ${strict() ? '<div class="note" style="margin-top:14px">Режим Kundoluk: уроки из Excel привязываются к группам, преподавателям и предметам <b>из Kundoluk</b> (нагрузка). Ничего нового не создаётся; ваши соответствия («Спецтех.» → предмет нагрузки, «САр-26» → «СА-26»…) запоминаются для следующих файлов. Время пар — по звонкам Kundoluk.</div>' : ''}
      <div class="card" style="margin-top:14px"><div class="bd"><b>Ожидаемый формат листа</b><p class="hint" style="margin:6px 0 0">Строка «Группа &lt;специальность&gt; &lt;код&gt;» над каждой группой → под ней «наименов. предмета | ФИО препод | № каб» → слева «Время начало пар» и «Дни недели» («14.12.26 Понедельник»). Для 2 смены — маркер «2 смена» и своя колонка времени справа. Неделя определяется по датам дней (или по заголовку «С 14 ПО 19 декабря»).</p></div></div>`;
  }
  const p = S.imp;
  const st = !!p.strict;
  const inc = p.include;
  const nLessons = p.parsed.filter((_, i) => inc.has(i)).reduce((s, x) => s + (x.lessons || []).length, 0);
  const teachersSorted = st ? p.kdTeachers : [...S.dir.teachers].sort((a, b) => a.short.localeCompare(b.short, 'ru'));
  const groupsSorted = st ? p.kdGroups : S.dir.groups;
  const warnCount = p.sheets.reduce((s, x) => s + x.warnings.length, 0);
  const open = st ? p.subjects.filter((x) => !x.rowId && (p.subjectMap[x.key] || '') !== 'skip') : [];
  const openN = open.reduce((n, x) => n + x.count, 0);
  const gSkip = p.groups.filter((g) => !g.duplicate && (p.groupMap[g.key] || 'skip') === 'skip');
  let html = `<div class="toolbar"><h3 style="margin:0">Предпросмотр импорта</h3><span class="badge acc">${plural(nLessons, 'урок', 'урока', 'уроков')}</span>${st ? `<span class="badge ${openN ? 'warn' : 'ok'}">${openN ? 'без предмета: ' + openN : 'все предметы найдены ✓'}</span>` : ''}${p.refreshing ? '<span class="spinner"></span>' : ''}<div class="spacer"></div><button class="btn" data-act="imp-cancel">Отмена</button></div>
  ${st ? `<div class="note">Режим Kundoluk: группы, преподаватели и предметы — только из Kundoluk. ${gSkip.length ? `Не загрузятся группы без пары в Kundoluk: <b>${gSkip.map((g) => esc(g.code)).join(', ')}</b>. ` : ''}Уроки, для которых не выбран предмет нагрузки, не загрузятся.</div>` : ''}
  <div class="cols"><div class="card"><div class="hd"><h3>Листы</h3><span class="muted">${warnCount ? plural(warnCount, 'замечание', 'замечания', 'замечаний') : ''}</span></div><div class="bd">
   ${p.sheets.map((s) => `<div style="padding:6px 0;border-bottom:1px solid var(--line)"><label class="check"><input type="checkbox" data-act="imp-sheet" data-i="${s.index}" ${inc.has(s.index) ? 'checked' : ''} ${s.ok ? '' : 'disabled'}> <b>${esc(s.file)}</b> · ${esc(s.sheet)}</label>
     ${s.ok ? `<div class="hint" style="margin-left:22px">${esc(s.section || s.title)} — ${s.groups} гр., ${s.lessons} ур.${s.weekId ? ' · неделя ' + esc(weekLabel(s.weekId)) : ''}</div>` : `<div class="note err" style="margin-left:22px">${esc(s.error)}</div>`}
     ${s.warnings.length ? `<details style="margin-left:22px"><summary class="hint">Замечания (${s.warnings.length})</summary>${s.warnings.map((w) => `<div class="hint">• ${w.ref ? '<b>' + esc(w.ref) + '</b> ' : ''}${esc(w.msg)}</div>`).join('')}</details>` : ''}</div>`).join('')}
  </div></div>
  <div class="card"><div class="hd"><h3>Куда загрузить</h3></div><div class="bd">
    <div class="field"><label>Неделя (понедельник)</label><input type="date" class="inp" id="imp-week" value="${p.weekId || S.weekId}"> <span class="hint">${p.weekId ? 'определено из файла: ' + esc(weekLabel(p.weekId)) : 'не определено — выберите'}</span></div>
    <div class="field"><label>Режим</label>
      <label class="check"><input type="radio" name="imp-mode" value="replaceGroups" checked> Заменить расписание этих групп в черновике</label>
      <label class="check"><input type="radio" name="imp-mode" value="replaceAll"> Заменить весь черновик недели</label>
      <label class="check"><input type="radio" name="imp-mode" value="merge"> Только добавить в пустые ячейки</label>
      ${api.importArchive ? `<label class="check"><input type="radio" name="imp-mode" value="archive" ${S.impArchive ? 'checked' : ''}> 📚 Архив: прошлые недели — каждый лист в свою неделю и сразу «проведено» (для учёта часов)</label>` : ''}</div>
    ${st ? '' : `<label class="check"><input type="checkbox" id="imp-load" ${S.dir.groups.length ? '' : 'checked'}> Обновить нагрузку этих групп по файлу (пар в неделю по предметам)</label>`}
    <div style="margin-top:12px"><button class="btn primary" data-act="imp-apply">Загрузить в черновик</button></div>
  </div></div></div>`;
  const howG = { exact: '✓', alias: '✓ запомнено', fuzzy: '≈ похоже' };
  html += `<div class="cols" style="margin-top:14px"><div class="card"><div class="hd"><h3>Группы (${p.groups.filter((g) => !g.duplicate).length})</h3><span class="hint">${st ? 'только группы Kundoluk · 🔔 звонки' : 'автопривязка по коду: «ВЕБр-26» = «WEBp-26»'}</span></div><div class="bd" style="max-height:420px;overflow:auto;padding:0"><table class="tlist"><thead><tr><th>Код в Excel</th><th>Уроков</th><th>Привязка</th>${st ? '<th>Звонки</th>' : ''}</tr></thead><tbody>
    ${p.groups.filter((g) => !g.duplicate).map((g) => `<tr ${st && (p.groupMap[g.key] || 'skip') === 'skip' ? 'style="background:#fff8ea"' : ''}><td><b>${esc(g.code)}</b> <span class="muted">${esc(g.name || '')}</span>${g.match ? ` <span class="hint">${howG[g.match.how] || ''}</span>` : ''}</td><td>${g.lessons}</td><td><select class="inp" data-act="imp-g" data-k="${esc(g.key)}">
      ${st ? '' : `<option value="new" ${p.groupMap[g.key] === 'new' ? 'selected' : ''}>＋ новая группа</option>`}
      <option value="skip" ${(p.groupMap[g.key] || 'skip') === 'skip' ? 'selected' : ''}>${st ? '— нет в Kundoluk, не загружать' : 'не загружать'}</option>
      ${groupsSorted.map((x) => `<option value="${x.id}" ${p.groupMap[g.key] === x.id ? 'selected' : ''}>${g.match && g.match.id === x.id ? '✓ ' : (g.suggestions || []).some((s) => s.id === x.id) ? '≈ ' : ''}${esc(x.code)}${x.kundolukName ? ' · ' + esc(x.kundolukName) : ''}</option>`).join('')}
      </select></td>${st ? `<td class="hint nowrap" title="${g.bell ? esc(g.bell.slots.join(', ')) : ''}">${g.bell ? `${esc(g.bell.name)} <span class="muted">(${{ manual: 'вручную', kundoluk: 'из Kundoluk', excel: 'по времени', shift: 'по смене' }[g.bell.how]})</span>` : '—'}</td>` : ''}</tr>`).join('')}
  </tbody></table></div></div>
  <div class="card"><div class="hd"><h3>Преподаватели (${p.teachers.length})</h3><span class="hint">по фамилии + инициалу</span></div><div class="bd" style="max-height:420px;overflow:auto;padding:0"><table class="tlist"><thead><tr><th>Как в Excel</th><th>Уроков</th><th>Привязка</th></tr></thead><tbody>
    ${p.teachers.sort((a, b) => (!!a.match - !!b.match) || (b.similarImport.length - a.similarImport.length) || a.short.localeCompare(b.short, 'ru')).map((t) => `<tr ${t.similarImport.length || t.ambiguous || (st && !t.match && !p.teacherMap[t.key]) ? 'style="background:#fff8ea"' : ''}><td><b>${esc(t.short)}</b>${t.variants.length > 1 ? `<div class="hint">${t.variants.map(esc).join(' / ')}</div>` : ''}${t.similarImport.length ? '<div class="hint" style="color:var(--warn)">похож на другого — возможно опечатка</div>' : ''}${t.match && t.match.how === 'fuzzy' ? '<div class="hint">≈ по похожему написанию</div>' : ''}</td><td>${t.count}</td>
      <td><select class="inp" data-act="imp-t" data-k="${esc(t.key)}">
      ${st ? `<option value="none" ${(p.teacherMap[t.key] || 'none') === 'none' ? 'selected' : ''}>— нет в Kundoluk: брать преподавателя из нагрузки</option>` : '<option value="new">＋ новый преподаватель</option>'}
      ${t.similarImport.map((k) => { const o = p.teachers.find((x) => x.key === k); return `<option value="${esc(k)}" ${p.teacherMap[t.key] === k ? 'selected' : ''}>⇄ это «${esc(o ? o.short : k)}» (объединить)</option>`; }).join('')}
      ${teachersSorted.map((x) => `<option value="${x.id}" ${p.teacherMap[t.key] === x.id ? 'selected' : ''}>${t.match && t.match.id === x.id ? '✓ ' : (t.suggestions || []).some((s) => s.id === x.id) ? '≈ ' : ''}${esc(x.short)}${x.full ? ' · ' + esc(x.full) : ''}</option>`).join('')}
      </select></td></tr>`).join('')}
  </tbody></table></div></div></div>`;
  if (st) {
    const howS = { memory: ['✓ запомнено', ''], exact: ['✓', ''], 'other-teacher': ['✓ другой преп. в нагрузке', 'warn'], abbr: ['≈ по сокращению', ''], teacher: ['≈ единственный спецпредмет преп.', ''], auto: ['авто', ''], guess: ['? догадка', 'warn'], none: ['не найден', 'err'], user: ['вручную', ''] };
    const list = S.impOnlyOpen ? p.subjects.filter((x) => !x.rowId || ['guess', 'other-teacher'].includes(x.how)) : p.subjects;
    html += `<div class="card" style="margin-top:14px"><div class="hd"><h3>Предметы → нагрузка Kundoluk (${p.subjects.length})</h3><label class="check" style="margin-left:12px"><input type="checkbox" data-act="imp-only-open" ${S.impOnlyOpen ? 'checked' : ''}> только требующие внимания</label><div class="spacer"></div><span class="hint">«Спецтех.» и сокращения связываются с предметами нагрузки; выбор запоминается</span></div>
      <div class="bd" style="max-height:520px;overflow:auto;padding:0"><table class="tlist"><thead><tr><th>Группа</th><th>В Excel</th><th>Преподаватель</th><th>Уроков</th><th>Предмет нагрузки</th><th></th></tr></thead><tbody>
      ${list.slice(0, 500).map((x) => { const sel = p.subjectMap[x.key] || x.rowId || ''; const h = howS[x.how] || ['', '']; return `<tr ${!x.rowId && sel !== 'skip' ? 'style="background:#fff8ea"' : ''}><td class="nowrap">${esc(x.groupCode)}</td><td><b>${esc(x.subject)}</b></td><td>${esc(x.teacher || '—')}</td><td>${x.count}</td>
        <td><select class="inp" data-act="imp-s" data-k="${esc(x.key)}" style="max-width:420px">
          ${!x.options.length ? '<option value="">У группы нет нагрузки в Kundoluk</option>' : ''}
          ${x.rowId == null ? '<option value="" selected>— выберите предмет —</option>' : ''}
          ${x.auto && x.auto.length > 1 ? `<option value="auto" ${sel === 'auto' ? 'selected' : ''}>авто: распределить между ${esc((x.autoLabels || []).join(' + '))}</option>` : ''}
          ${x.options.map((o) => `<option value="${o.id}" ${sel === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
          <option value="skip" ${sel === 'skip' ? 'selected' : ''}>не загружать</option></select></td>
        <td class="nowrap"><span class="hint ${h[1] ? 'st-' + (h[1] === 'err' ? 'over' : 'under') : ''}">${h[0]}</span></td></tr>`; }).join('')}
      </tbody></table>${list.length > 500 ? `<div class="hint" style="padding:8px">… и ещё ${list.length - 500}</div>` : ''}</div></div>`;
  }
  return html;
}

async function handleFiles(files) {
  files = [...files].filter((f) => /\.xls[xm]?$/i.test(f.name));
  if (!files.length) return toast('Нужны файлы .xlsx', 'err');
  S.impNeedKd = false;
  let res;
  try { res = await busy('Разбираю Excel…', () => api.parseFiles(files)); } catch (e) {
    if (e.code === 'NEED_KD') { S.impNeedKd = true; render(); return; }
    toast(e.message, 'err'); return;
  }
  const groupMap = {}, teacherMap = {};
  for (const g of res.groups) groupMap[g.key] = g.target || (g.match ? g.match.id : 'new');
  for (const t of res.teachers) teacherMap[t.key] = t.target || (t.match ? t.match.id : 'new');
  S.imp = { ...res, include: new Set(res.sheets.filter((s) => s.ok).map((s) => s.index)), groupMap, teacherMap, subjectMap: {} };
  if (S.impOnlyOpen == null) S.impOnlyOpen = res.strict && res.subjects.length > 40;
  render();
}

// пересчитать соответствия предметов после смены группы/преподавателя/листов
let impTimer = null;
function refreshImport() {
  const p = S.imp;
  if (!p || !p.strict || !api.previewImport) return;
  clearTimeout(impTimer);
  impTimer = setTimeout(async () => {
    p.refreshing = true; render();
    try {
      const r = await api.previewImport({ sheets: p.parsed, include: [...p.include], groupMap: p.groupMap, teacherMap: p.teacherMap, subjectMap: p.subjectMap });
      Object.assign(p, { groups: r.groups, teachers: r.teachers, subjects: r.subjects, stats: r.stats });
    } catch (e) { toast(e.message, 'err'); }
    p.refreshing = false; render();
  }, 250);
}

async function applyImport() {
  const p = S.imp;
  let wk = $('#imp-week').value;
  if (!wk) return toast('Выберите неделю', 'err');
  wk = isoDate(mondayOf(parseIso(wk)));
  const mode = $('[name=imp-mode]:checked').value;
  if (mode === 'archive') {
    const weeks = [...new Set(p.parsed.filter((s, i) => p.include.has(i) && s.ok && s.weekId).map((s) => s.weekId))].sort();
    if (!weeks.length) return toast('В файлах не найдены недели', 'err');
    if (!(await ask(`Загрузить архив: ${weeks.map(weekLabel).join(', ')}? Черновики этих недель заменятся и будут опубликованы как проведённые.`, 'Загрузить'))) return;
    const r = await act(() => busy('Загружаю архив…', () => api.importArchive({ sheets: p.parsed, include: [...p.include], groupMap: p.groupMap, teacherMap: p.teacherMap, subjectMap: p.subjectMap })));
    if (r) { toast(`Архив: ${r.weeks.map((x) => weekLabel(x.weekId) + ' — ' + x.lessons).join('; ')}`); S.imp = null; S.impArchive = false; S.load = null; }
    return;
  }
  const r = await act(() => busy('Загружаю в черновик…', () => api.applyImport({ weekId: wk, sheets: p.parsed, include: [...p.include], groupMap: p.groupMap, teacherMap: p.teacherMap, subjectMap: p.subjectMap, mode, updateLoad: !!($('#imp-load') && $('#imp-load').checked) })));
  if (!r) return;
  const sk = r.skipped ? r.skipped.noSubject + r.skipped.noGroup : 0;
  toast(`Загружено ${plural(r.lessons, 'урок', 'урока', 'уроков')} в ${plural(r.groups, 'группу', 'группы', 'групп')}${r.created.teachers ? `, новых преподавателей: ${r.created.teachers}` : ''}${r.loadUpdated ? `, строк нагрузки: ${r.loadUpdated}` : ''}${sk ? ` · не загружено ${sk} (нет в Kundoluk)` : ''}`, sk ? 'warn' : '');
  S.imp = null; S.weekId = wk; S.tab = 'draft';
  await refreshDir(); await loadWeek();
}

// ---------- модалки ----------
function openModal(html, cls = '') {
  $('#modal').innerHTML = `<div class="modal-bg" data-act="bg"><div class="modal ${cls}">${html}</div></div>`;
}
function closeModal() { $('#modal').innerHTML = ''; S._edit = null; if (S.multi) { S.multi = null; toast('Остановлено после текущей недели'); } }

// ---------- события ----------
function collectRows(k) {
  return $$(`#main tr[data-id]`).map((tr) => {
    const o = { id: tr.dataset.id };
    for (const el of $$('[data-f]', tr)) {
      const f = el.dataset.f;
      if (el.type === 'checkbox') o[f] = el.checked;
      else if (f === 'slots') o.slots = el.value.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean).map((x) => x.replace('-', ':').padStart(5, '0'));
      else if (el.type === 'number') o[f] = el.value === '' ? null : +el.value;
      else o[f] = el.value.trim();
    }
    const src = S.dir[k].find((x) => x.id === o.id);
    if (src && src.offDays) o.offDays = src.offDays;
    return o;
  });
}

function bindEvents() {
  // окно закрываем, только если и нажали, и отпустили мышь на фоне (иначе оно пропадало при выделении текста)
  let downOnBg = false;
  document.addEventListener('mousedown', (e) => { downOnBg = !!(e.target.dataset && e.target.dataset.act === 'bg'); }, true);
  window.addEventListener('beforeunload', (e) => { if (S.loadDirty || (S.kd && S.kd.on)) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) {
      const card = e.target.closest('.lesson');
      if (card && S.tab === 'draft' && !card.classList.contains('ghost')) { S.selected = card.dataset.id; openEditor({ id: card.dataset.id }); }
      return;
    }
    const a = el.dataset.act, v = el.dataset.v;
    if (el.tagName === 'A' && el.getAttribute('href') === '#') e.preventDefault();
    if (a && a.startsWith('ar-') && (await ar().onAct(a, el))) return;
    if (a && a.startsWith('pl-') && (await pl().onAct(a, el))) return;
    if (a && await of().onAct(a, el)) return;
    if (a && a.startsWith('st-') && (await st().onAct(a, el))) return;
    switch (a) {
      case 'bg': if (e.target === el && downOnBg) closeModal(); break;
      case 'close': closeModal(); break;
      case 'login': await act(() => api.login($('#pw').value)); closeModal(); await boot(); break;
      case 'tab':
        S.tab = v; S.search = ''; S.conflictsOpen = S.conflictsOpen && v === 'draft';
        if (v === 'published' && !S.pub) await loadPub();
        if ((v === 'load' || v === 'draft') && !S.load) S.load = await api.loadReport(S.weekId);
        render(); break;
      case 'week-prev': case 'week-next': await goWeek(addDays(S.weekId, a === 'week-prev' ? -7 : 7)); break;
      case 'week-now': await goWeek(S.boot.currentWeek); break;
      case 'goto-set': closeModal(); S.tab = 'settings'; S.conflictsOpen = false; if (v) S.setTab = v; render(); break;
      case 'multi-open': openMulti(); break;
      case 'multi-run': await runMulti(); break;
      case 'multi-stop': S.multi = null; el.disabled = true; el.textContent = 'Останавливаю…'; break;
      case 'multi-goto': closeModal(); S.tab = 'draft'; await goWeek(v); break;
      case 'view': S.view = v; if (v === 'teachers' && !S.load) S.load = await api.loadReport(S.weekId); render(); break;
      case 'conflicts': if (S.conflictsOpen && S.drawerMode === 'att') { S.drawerMode = 'conf'; renderDrawer(); break; } S.drawerMode = 'conf'; S.conflictsOpen = !S.conflictsOpen; renderDrawer(); break;
      case 'att-open': S.drawerMode = 'att'; S.conflictsOpen = true; S.att = await api.attention(S.weekId).catch(() => S.att); renderDrawer(); break;
      case 'drawer-mode': S.drawerMode = v; if (v === 'att') S.att = await api.attention(S.weekId).catch(() => S.att); renderDrawer(); break;
      case 'goto-load': S.tab = 'load'; S.conflictsOpen = false; if (v) S.loadTab = v; if (!S.load) S.load = await api.loadReport(S.weekId); render(); break;
      case 'prep-this': { const r = await act(() => busy('Готовлю неделю…', () => api.prepareWeek(S.weekId, {}))); if (r) { if (r.skipped) toast(r.skipped, 'warn'); else toast(`Готово: ${r.lessons} занятий, ошибок ${r.errors}`); await loadWeek(); } break; }
      case 'card-g': openGroupCard(el.dataset.id); break;
      case 'card-t': openTeacherCard(el.dataset.id); break;
      case 'gcard-save': {
        const id = el.dataset.id, g = S.dir.groups.find((x) => x.id === id); const m = $('#modal');
        const val = (n) => (m.querySelector(`[name=${n}]`) || {}).value;
        // только эта группа и только то, что есть в карточке
        const it = { id, name: val('name'), section: val('section'), shiftManual: val('shiftManual') ? +val('shiftManual') : null, courseManual: val('courseManual') || '', dayHours: +val('dayHours') || null, practiceHours: +val('practiceHours') || null, homeRoom: val('homeRoom'),
          workDays: $$('[name=wd]:checked', m).map((x) => +x.value), minPairs: +val('minPairs') || null, maxPairs: +val('maxPairs') || null, yearStart: val('yearStart').slice(5) || null, yearEnd: val('yearEnd').slice(5) || null };
        const lim = dayLimits({ ...g, minPairs: null, maxPairs: null }, null, S.settings);
        if (it.minPairs && it.minPairs > (it.maxPairs || lim.max)) { toast('Пар в день: «не меньше» больше, чем «не больше»', 'err'); break; }
        const hide = m.querySelector('[name=inactive]').checked; if (hide !== !!g.inactive) it.inactive = hide;
        const bs = m.querySelector('[name=bellId]'); if (bs && bs.value !== (g.bellManual ? g.bellId || '' : '')) it.bellId = bs.value;
        if (m.querySelector('[name=jugurtmo]')) it.kdJugurtmo = val('jugurtmo') || null;
        if (await act(() => api.saveDirectory({ groups: [it] }), 'Группа сохранена')) { closeModal(); if (PL) PL.stale(); await refreshDir(); await loadWeek(); }
        break;
      }
      case 'gcard-tab': $$('#modal [data-pane]').forEach((x) => (x.hidden = x.dataset.pane !== v)); $$('#modal [data-act=gcard-tab]').forEach((x) => x.classList.toggle('on', x.dataset.v === v)); break;
      case 'tcard-save': {
        const id = el.dataset.id, t = S.dir.teachers.find((x) => x.id === id), m = $('#modal');
        const val = (n) => (m.querySelector(`[name="${n}"]`) || {}).value;

        const avail = [0, 1, 2, 3, 4, 5].map((i) => { const md = val('av-m' + i); if (md === 'off') return 'off'; if (md === 'time') { const f = val('av-f' + i), to = val('av-t' + i); return f || to ? { from: f || null, to: to || null } : null; } return null; });
        if (await act(() => api.saveDirectory({ teachers: [{ id: t.id, full: val('full'), room: val('room'), maxPerDay: +val('maxPerDay') || null, avail, offDays: [] }] }), 'Сохранено')) { closeModal(); if (PL) PL.stale(); await refreshDir(); await loadWeek(); }
        break;
      }
      case 'goto-grp': S.tab = 'dir'; S.dirTab = 'groups'; S.grTab = v; render(); break;
      case 'one-g': S.oneG = v; render(); break;
      case 'pl3-auto': await api.saveSettings({ pl3AutoSend: el.checked }); S.settings.pl3AutoSend = el.checked; toast(el.checked ? 'Будет отправляться после публикации' : 'Автоотправка выключена'); break;
      case 'pl3-send': { const r = await act(() => busy('Отправляю в pl3service…', () => api.pl3Send(S.weekId))); if (r) { toast(`pl3service принял: ${r.lessons} уроков${(r.unmatched || []).length ? `, не найдено в СКУД ${r.unmatched.length}` : ''}`); } S.pl3 = await api.pl3Status().catch(() => S.pl3); render(); break; }
      case 'pl3-staff': openAbsence(); const bx = $('#abs-skud'); if (bx) await loadStaffDay(bx); break;
      case 'abs-skud': await loadStaffDay($('#abs-skud')); break;
      case 'abs-pick': {
        if (el.dataset.w && el.dataset.w !== S.weekId) { toast('Сегодня — другая неделя: переключаю'); S.weekId = el.dataset.w; await loadWeek(); openAbsence(el.dataset.t); }
        $('#abs-t').value = el.dataset.t; $$('[name=abs-day]').forEach((x) => (x.checked = x.value === el.dataset.day));
        $('[data-act=abs-find]').click(); break;
      }
      case 'grp-tab': S.grTab = v; render(); break;
      case 'tch-tab': S.tchTab = v; if (v === 'survey') await loadSurvey(); render(); break;
      case 'journal-load': S.journal = await api.journal().catch(() => []); render(); break;
      case 'cfilter': S.cFilter = v; renderDrawer(); break;
      case 'goto': S.flash = new Set(el.dataset.ids.split(',')); S.dayF = 'all'; if (S.view !== 'groups' && S.view !== 'teachers') S.view = 'groups'; S.section = 'all'; S.search = ''; render(); break;
      case 'add': { const td = el.closest('td'); openEditor({ groupId: td.dataset.g, day: +td.dataset.d, start: td.dataset.t }); break; }
      case 'edit': if (S.tab === 'draft' && el.dataset.id) openEditor({ id: el.dataset.id }); break;
      case 'ed-save': {
        const l = S._edit.read();
        if (!l.subject) return toast('Укажите предмет', 'err');
        await act(() => api.upsertLesson(S.weekId, l)); closeModal(); await loadWeek(); break;
      }
      case 'ed-del': await act(() => api.deleteLessons(S.weekId, [S._edit.l.id]), 'Урок удалён'); closeModal(); await loadWeek(); break;
      case 'undo': { const r = await act(() => api.undo(S.weekId)); if (r) toast('Отменено: ' + r.label); await loadWeek(); break; }
      case 'publish': await openPublish(); break;
      case 'pub-do': {
        const force = $('#pub-force') ? $('#pub-force').checked : false;
        if ($('#pub-force') && !force) return toast('Отметьте «Опубликовать несмотря на ошибки» или исправьте их', 'err');
        const r = await act(() => api.publish(S.weekId, { note: $('#pub-note').value, force }));
        if (!r) break;
        closeModal(); S.pubVersion = null;
        toast(`Опубликована версия v${r.version}`);
        await loadWeek();
        break;
      }
      case 'gen-open': if (!S.load) S.load = await api.loadReport(S.weekId); openGenerate(); break;
      case 'gen-run': await runGenerate(); break;
      case 'gen-again': S.genOpts.seed = (S.genOpts.seed || 1) + 1; await runGenerate(); break;
      case 'gen-apply': await act(() => api.applyGenerated(S.weekId, S.gen.lessons), 'Расписание сгенерировано — можно отменить кнопкой ↶'); closeModal(); S.gen = null; S.load = await api.loadReport(S.weekId); await loadWeek(); break;
      case 'export': { const r = await act(() => busy('Готовлю Excel…', () => api.exportXlsx(S.weekId, S.tab === 'published' ? 'published' : 'draft', S.pub ? S.pub.version : null))); if (r) download(r.blob, r.name); break; }
      case 'more': openModal(`<div class="hd"><h3>Черновик</h3></div><div class="bd" style="display:flex;flex-direction:column;gap:8px;align-items:flex-start">
          <button class="btn" data-act="absence">⇄ Отсутствует преподаватель — подобрать замены</button>
          <button class="btn" data-act="aw-open">🏥 Больничный или отпуск преподавателя — на срок</button>
          <button class="btn" data-act="day-open">✓ Как прошёл день</button>
          <button class="btn" data-act="rq-open">✋ Заявки преподавателей</button>
          <button class="btn" data-act="subs-journal">📋 Журнал замен</button>
          <button class="btn" data-act="apply-graph">📅 Расставить П/П по графику (и убрать уроки из дней практики и каникул)</button>
          <button class="btn" data-act="copy-prev">Скопировать прошлую неделю в черновик</button>
          <button class="btn" data-act="multi-open">Составить несколько недель…</button>
          ${S.week.published ? '<button class="btn" data-act="reset-pub">Вернуть черновик к опубликованной версии</button>' : ''}
          <button class="btn" data-act="lock-all">🔒 Закрепить все уроки черновика</button><button class="btn" data-act="unlock-all">Открепить все</button>
          <button class="btn danger" data-act="clear-draft">Очистить черновик (кроме 🔒)</button></div><div class="ft"><button class="btn" data-act="close">Закрыть</button></div>`); break;
      case 'copy-prev': case 'copy-next': {
        const from = a === 'copy-prev' ? addDays(S.weekId, -7) : S.weekId, to = a === 'copy-prev' ? S.weekId : addDays(S.weekId, 7);
        if (!(await ask(`Скопировать ${a === 'copy-prev' ? 'прошлую неделю' : 'эту неделю'} в черновик недели ${weekLabel(to)}? Текущий черновик той недели будет заменён (можно отменить).`))) return;
        const r = await act(() => api.copyWeek(from, to, 'published'));
        if (r) { toast(`Скопировано: ${r.count}`); closeModal(); S.weekId = to; S.tab = 'draft'; await loadWeek(); }
        break;
      }
      case 'sub-find': {
        const r = await act(() => api.substitutes(S.weekId, el.dataset.id)); if (!r) break;
        $('#ed-subs').innerHTML = r.length ? `<div class="subs">${r.slice(0, 12).map((c) => `<button class="sub-c" data-act="sub-pick" data-id="${el.dataset.id}" data-t="${c.teacherId}"><b>${esc(c.short)}</b><span>${esc(c.reasons.join(' · '))}</span></button>`).join('')}</div>` : '<div class="note warn">Свободных преподавателей в это время нет</div>';
        break;
      }
      case 'cancel-do': {
        const r = await act(() => api.cancelLesson(S.weekId, el.dataset.id, ($('#cancel-why') || {}).value || 'не проведён'), 'Урок отмечен как не проведённый — часы догонятся'); if (r) { closeModal(); await loadWeek(); } break;
      }
      case 'cancel-undo': await act(() => api.cancelLesson(S.weekId, el.dataset.id, null), 'Урок проведён'); closeModal(); await loadWeek(); break;
      case 'sub-pick': await act(() => api.setSubstitute(S.weekId, el.dataset.id, el.dataset.t), 'Замена поставлена'); closeModal(); await loadWeek(); break;
      case 'sub-undo': await act(() => api.setSubstitute(S.weekId, el.dataset.id, null), 'Вернули преподавателя'); closeModal(); await loadWeek(); break;
      case 'mw-xlsx': { const r = await act(() => busy('Собираю месяц…', () => api.exportMonth(el.dataset.m, 'auto'))); if (r) await download(r.blob, r.name); break; }
      case 'absence': openAbsence(el.dataset.t); break;
      case 'abs-find': {
        const tid = $('#abs-t').value, days = $$('[name=abs-day]:checked').map((x) => +x.value);
        if (!tid || !days.length) { toast('Выберите преподавателя и дни', 'err'); break; }
        const r = await act(() => api.absence(S.weekId, tid, days)); if (!r) break;
        S._abs = r;
        const TY = { teacher: '👤', subject: '⇄', cancel: '✕' };
        $('#abs-res').innerHTML = r.lessons.length ? `<table class="tlist"><thead><tr><th>День</th><th>Группа</th><th>Предмет</th><th>Что делаем</th></tr></thead><tbody>${r.lessons.map((x) => `<tr ${x.mustReplace ? 'style="background:#fff8ea"' : ''}><td class="nowrap">${DAYS_SHORT[x.day]} ${x.start || 'весь день'}</td><td>${esc(x.groupCode)}</td><td>${esc(x.subject)}${x.missed ? `<div class="hint">пропущено ${x.missed} ч</div>` : ''}</td><td><select class="inp" data-abs="${x.lessonId}" style="max-width:560px">${x.options.map((o, i) => `<option value="${i}" ${i === x.best ? 'selected' : ''} ${o.disabled ? 'disabled' : ''}>${TY[o.type]} ${esc(o.label)}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table>
          <p class="hint">👤 — замена тем же предметом или просто свободным преподавателем; ⇄ — другой предмет группы (сначала отстающий), пропущенный предмет программа догонит в следующие недели; ✕ — не проводить, только пока у предмета пропущено меньше ${r.maxMissHours} ч (Настройки), дальше замена обязательна.</p>` : '<div class="note">У преподавателя нет уроков в эти дни</div>';
        $('#abs-apply').disabled = !r.lessons.length;
        break;
      }
      case 'abs-apply': {
        const pairs = $$('[data-abs]').map((x) => { const L = S._abs.lessons.find((y) => y.lessonId === x.dataset.abs); const o = L.options[+x.value]; return o ? { lessonId: L.lessonId, type: o.type, teacherId: o.teacherId, rowId: o.rowId, reason: 'преподаватель отсутствует' } : null; }).filter(Boolean);
        const r = await act(() => api.applySubstitutes(S.weekId, pairs)); if (r) { toast(`Замен: ${r.count}${r.cancelled ? `, не проводятся: ${r.cancelled} (часы догонятся)` : ''}`); closeModal(); await loadWeek(); }
        break;
      }
      case 'avail-open': openAvail(el.dataset.id); break;
      case 'avail-save': {
        const avail = [0, 1, 2, 3, 4, 5].map((d) => { const m = $(`[name=av-m${d}]`).value; return m === 'all' ? null : m === 'off' ? 'off' : { from: $(`[name=av-f${d}]`).value || null, to: $(`[name=av-t${d}]`).value || null }; });
        await act(() => api.saveDirectory({ teachers: [{ id: el.dataset.id, avail, offDays: [] }] }), 'Явка сохранена'); closeModal(); await refreshDir(); await loadWeek(); break;
      }
      case 'g-del': case 'g-del-sel': {
        const ids = a === 'g-del' ? [el.dataset.id] : $$('[data-gsel]:checked').map((x) => x.dataset.gsel);
        if (!ids.length) { toast('Отметьте группы', 'err'); break; }
        const names = ids.map((id) => (S.dir.groups.find((g) => g.id === id) || {}).code).join(', ');
        if (!(await ask(`Удалить ${plural(ids.length, 'группу', 'группы', 'групп')} (${names})? Уроки этих групп в черновиках и их нагрузка удалятся (опубликованные версии останутся). Группы Kundoluk не вернутся при следующей загрузке — вернуть можно в «Справочники → Kundoluk».`, 'Удалить'))) break;
        const r = await act(() => api.deleteGroups(ids)); if (r) { toast(`Удалено групп: ${r.groups.length}, уроков: ${r.lessons}`); await refreshDir(); await loadWeek(); }
        break;
      }
      case 'kd-restore': { const r = await act(() => api.restoreKdGroups(null)); if (r) toast(`Вернутся при следующей загрузке из Kundoluk: ${r.restored}`); await refreshDir(); render(); break; }
      case 'forecast': {
        const r = await act(() => api.forecast(S.weekId, el.dataset.g)); if (!r) break;
        const fmt = (iso) => fmtDM(iso);
        const tot = r.weeks.map((_, i) => r.rows.reduce((n, x) => n + (x.kind === 'lesson' ? x.counts[i] : 0), 0));
        openModal(`<div class="hd"><h3>Прогноз по неделям — ${esc(r.groupCode)}</h3></div><div class="bd" style="overflow:auto;max-height:70vh"><p class="hint" style="margin-top:0">Предварительно: сколько ставить каждую неделю до конца года, если идти по плану (с учётом прочитанного, графика П/П и каникул). Числа на эту неделю можно поменять во вкладке «По группам», прочитанные часы — там же.</p>
          <table class="tlist fc"><thead><tr><th>Предмет</th><th>Ч/год</th><th>Прочит.</th>${r.weeks.map((w, i) => `<th class="${r.plan[i].every((x) => x !== 'study') ? 'muted' : ''}" title="${r.plan[i].join(', ')}">${fmt(w)}</th>`).join('')}<th>Итого ч</th></tr></thead><tbody>
          ${r.rows.filter((x) => x.kind !== 'practice').map((x) => `<tr><td class="nowrap" title="${esc(x.subjectFull || '')}">${esc(x.subject)}</td><td>${x.hoursYear}</td><td>${x.taught}</td>${x.counts.map((c) => `<td class="${c ? '' : 'muted'}">${c || '·'}</td>`).join('')}<td class="${Math.abs(x.taught + x.hours - x.hoursYear) > 4 ? 'st-under' : 'st-ok'}">${x.taught + x.hours}/${x.hoursYear}</td></tr>`).join('')}
          <tr><td><b>Пар в неделю</b></td><td></td><td></td>${tot.map((n) => `<td><b>${n}</b></td>`).join('')}<td></td></tr></tbody></table></div><div class="ft"><button class="btn" data-act="close">Закрыть</button></div>`, 'wide');
        break;
      }
      case 'bell-add': S.editBells = [...readBells(), { name: '', hours: [] }]; render(); break;
      case 'bell-copy': { const b = (S.settings.kundolukBells || []).find((x) => x.id === el.dataset.id); S.editBells = [...readBells(), { name: b.name + ' (своя)', hours: b.hours.map((h) => ({ bell: h.bell })) }]; render(); break; }
      case 'bell-del': { const bs = readBells(); bs.splice(+el.dataset.i, 1); S.editBells = bs; render(); break; }
      case 'bell-save': {
        const bs = readBells();
        const bad = bs.find((b) => !b.name || b.hours.some((h) => !/^\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}$/.test(h.bell)));
        if (bad) { toast('Звонки: название и время в виде 08:00-09:20', 'err'); break; }
        const r = await act(() => api.saveLocalBells(bs), 'Звонки сохранены'); if (r) { S.editBells = null; await refreshDir(); await loadWeek(); }
        break;
      }
      case 'sh-bulk': {
        const sh = $('#sh-shift').value, bl = $('#sh-bell').value;
        for (const cb of $$('[data-shsel]:checked')) {
          const tr = cb.closest('tr');
          if (sh) $('[data-shf=shift]', tr).value = sh === 'auto' ? '' : sh;
          if (bl) $('[data-shf=bell]', tr).value = bl === 'auto' ? '' : bl;
        }
        toast('Проставлено — нажмите «Сохранить»'); break;
      }
      case 'sh-save': {
        const items = $$('tr[data-sh]').map((tr) => ({ id: tr.dataset.sh, shiftManual: $('[data-shf=shift]', tr).value ? +$('[data-shf=shift]', tr).value : null, bellId: $('[data-shf=bell]', tr).value }))
          .filter((x) => { const g = S.dir.groups.find((y) => y.id === x.id) || {}; return (g.shiftManual || null) !== x.shiftManual || (g.bellManual ? g.bellId : '') !== x.bellId; });
        if (!items.length) { toast('Изменений нет'); break; }
        await act(() => api.saveDirectory({ groups: items }), `Сохранено: ${plural(items.length, 'группа', 'группы', 'групп')}`); await refreshDir(); await loadWeek(); break;
      }
      case 'goto-dir': S.conflictsOpen = false; if (el.dataset.dir === 'setup') { S.tab = 'settings'; S.setTab = 'start'; S.setup = null; render(); break; } S.tab = 'dir'; S.dirTab = el.dataset.dir; if (S.dirTab === 'teachers' || S.dirTab === 'survey') await loadSurvey(); render(); break;
      case 'goto-survey': S.tab = 'dir'; S.dirTab = 'teachers'; S.tchTab = 'survey'; await loadSurvey(); render(); break;
      case 'goto-archive': S.tab = 'import'; S.impArchive = true; S.imp = null; render(); break;
      case 'gr-rule-add': S.grRules = [...readGrRules(), { field: 'any', contains: '' }]; render(); break;
      case 'gr-rule-del': { const rs = readGrRules(); rs.splice(+el.dataset.i, 1); S.grRules = rs; render(); break; }
      case 'gr-rule-save': { const res = await act(() => api.saveGroupRules(readGrRules())); if (res) { toast(`Правила применены: ${plural(res.matched, 'группа', 'группы', 'групп')}`); S.grRules = null; if (PL) PL.stale(); await refreshDir(); S.setup = null; await loadWeek(); } break; }
      case 'sj-rule-add': S.sjRules = [...readRules('tr[data-sjr]').map((r, i) => ({ ...(S.sjRules || S.settings.subjectRules || [])[i], ...r })), { subject: '' }]; render(); break;
      case 'sj-rule-del': { const rs = readRules('tr[data-sjr]').map((r, i) => ({ ...(S.sjRules || S.settings.subjectRules || [])[i], ...r })); rs.splice(+el.dataset.i, 1); S.sjRules = rs; render(); break; }
      case 'sj-rule-save': { const rs = readRules('tr[data-sjr]').map((r, i) => ({ ...(S.sjRules || S.settings.subjectRules || [])[i], ...r })); const res = await act(() => api.saveSubjectRules(rs), 'Правила предметов сохранены'); if (res) { S.sjRules = null; await refreshDir(); S.setup = await api.setup(S.weekId); await loadWeek(); } break; }
      case 'fix-taught': { if (!(await ask(`Записать расчёт прочитанных часов на ${weekLabel(S.weekId)} как точку отсчёта${$('#fix-over').checked ? ' (введённое вручную перезапишется)' : ''}?`, 'Зафиксировать'))) break; const r = await act(() => api.fixTaught(S.weekId, { source: 'plan', overwrite: $('#fix-over').checked })); if (r) { toast(`Зафиксировано строк: ${r.rows}`); S.setup = await api.setup(S.weekId); S.load = null; render(); } break; }
      case 'prep-next': { const nw = addDays(S.weekId, 7); const r = await act(() => busy('Готовлю неделю…', () => api.prepareWeek(nw, {}))); if (r) { if (r.skipped) toast(`${weekLabel(nw)}: ${r.skipped}`, 'warn'); else { toast(`${weekLabel(nw)}: ${r.lessons} занятий, ошибок ${r.errors}`); S.weekId = nw; S.tab = 'draft'; await loadWeek(); } } break; }
      case 'sv-common-copy': { const u = commonUrl(S.survey.common.token); const t = el.dataset.plain ? u : commonMsg(u); try { await navigator.clipboard.writeText(t); toast(el.dataset.plain ? 'Ссылка скопирована' : 'Ссылка с текстом скопирована — вставьте в общий чат'); } catch { toast(u); } break; }
      case 'sv-common-on': { S.survey.common = await api.surveyCommon({ enabled: el.checked }); toast(el.checked ? 'Ссылка включена' : 'Ссылка выключена — по ней больше не открыть'); render(); break; }
      case 'sv-common-regen': { if (!el.dataset.sure) { el.dataset.sure = '1'; el.textContent = 'Точно заменить? Старая перестанет работать'; el.classList.add('danger'); break; } S.survey.common = await api.surveyCommon({ regen: true }); toast('Новая ссылка готова'); render(); break; }
      case 'sv-remind': { const ns = S.survey.links.filter((x) => x.rows && !x.submittedAt).map((x) => x.short); const t = `Напоминание: анкету для расписания ещё не заполнили — ${ns.join(', ')}.
Ссылка: ${commonUrl(S.survey.common.token)}`; try { await navigator.clipboard.writeText(t); toast('Напоминание скопировано'); } catch { toast(t); } break; }
      case 'sv-copy': { try { await navigator.clipboard.writeText(el.dataset.u); toast('Ссылка скопирована'); } catch { toast(el.dataset.u); } break; }
      case 'sv-copy-all': {
        const list = S.survey.links.filter((x) => !el.dataset.only || !x.submittedAt);
        const text = 'Анкета для расписания (3–5 минут), у каждого своя ссылка:\n' + list.map((x) => `${x.short} — ${surveyUrl(x.token)}`).join('\n');
        try { await navigator.clipboard.writeText(text); toast(`Скопировано ссылок: ${list.length}`); } catch { toast('Не удалось скопировать', 'err'); }
        break;
      }
      case 'sv-dec': { const r = await act(() => api.surveyDecide(el.dataset.t, el.dataset.i, el.dataset.a)); if (r) { await loadSurvey(); await refreshDir(); S.load = null; render(); } break; }
      case 'apply-graph': { const r = await act(() => api.applyGraph(S.weekId)); if (r) { toast(`По графику: добавлено дней П/П ${r.added}, убрано уроков ${r.removed}`); closeModal(); await loadWeek(); } break; }
      case 'kd-weeks': await runKdSync({ directory: false, load: false, weeks: true }); S.tab = 'dir'; S.dirTab = 'graph'; render(); break;
      case 'kd-graph': {
        const types = {}; for (const x of $$('[data-act=kd-type]')) if (x.value) types[x.dataset.code] = x.value;
        const r = await act(() => api.graphFromKundoluk(types)); if (r) { toast(`График из Kundoluk: ${plural(r.periods, 'период', 'периода', 'периодов')} у ${plural(r.groups, 'группы', 'групп', 'групп')}`); await refreshDir(); await loadWeek(); }
        break;
      }
      case 'reset-pub': if (await ask('Заменить черновик опубликованной версией?')) { await act(() => api.resetToPublished(S.weekId), 'Черновик = опубликованная версия'); closeModal(); await loadWeek(); } break;
      case 'clear-draft': if (await ask('Очистить черновик недели (закреплённые 🔒 останутся)?')) { await act(() => api.clearDraft(S.weekId), 'Черновик очищен'); closeModal(); await loadWeek(); } break;
      case 'lock-all': case 'unlock-all': await act(() => api.lockLessons(S.weekId, S.week.draft.map((l) => l.id), a === 'lock-all')); closeModal(); await loadWeek(); break;
      // нагрузка
      case 'load-tab': S.loadTab = v; render(); break;
      case 'load-derive': {
        if (!(await ask('Пересчитать нагрузку групп по текущему черновику? Строки этих групп будут заменены.'))) return;
        const r = await act(() => api.deriveLoad(S.weekId)); if (r) toast(`Строк нагрузки: ${r.rows}`);
        S.load = await api.loadReport(S.weekId); S.loadRows = null; S.loadDirty = false; closeModal(); if (S.tab === 'load') render(); else { await loadWeek(); openGenerate(); }
        break;
      }
      case 'load-kundoluk': await runKdSync({ directory: true, load: true }); break;
      case 'kd-connect': openKdModal(); break;
      case 'kd-open': KD.openSite(); break;
      case 'kd-sync': await runKdSync({ directory: true, load: true }); break;
      case 'kd-logout': await KD.logout(); closeModal(); toast('Вы вышли из Kundoluk, мост выключен'); break;
      case 'kd-try': await kdWrite($('#kd-try-g').value); break;
      case 'kd-all': await kdWrite(null); break;
      case 'kd-stop': { const k = kdState(); k.stop = true; render(); break; }
      case 'kd-go': closeModal(); S.tab = 'dir'; S.dirTab = 'kundoluk'; S.conflictsOpen = false; render(); break;
      case 'kd-captures': S.kdCaptures = await KD.captures(); render(); break;
      case 'kd-plan': { const r = await act(() => api.kundolukPlan(S.weekId, 'draft')); if (r) { S.kdPlan = r; render(); } break; }
      case 'kd-copy': { const c0 = sortCaptures(S.kdCaptures || []), txt = JSON.stringify(c0.fresh.length ? c0.fresh : S.kdCaptures || [], null, 1); try { await navigator.clipboard.writeText(txt); toast('Скопировано — пришлите это Claude'); } catch { download(new Blob([txt], { type: 'application/json' }), 'kundoluk-zaprosy.json'); } break; }
      case 'load-save': { const rows = readLoadRows(); const r = await act(() => api.saveLoad(rows), 'Нагрузка сохранена'); if (r) { S.loadRows = null; S.loadDirty = false; S.load = await api.loadReport(S.weekId); render(); } break; }
      case 'load-add': { const rows = readLoadRows(); rows.push({ id: 'new' + Date.now(), groupId: el.dataset.g, subject: '', teacherIds: [], pairsPerWeek: 1, room: '', subgroup: 0 }); S.loadRows = rows; S.loadDirty = true; render(); break; }
      case 'load-auto': { S.loadRows = readLoadRows().map((r) => (r.id === el.dataset.id ? { ...r, manual: false } : r)); S.loadDirty = true; render(); break; }
      case 'load-del': { S.loadRows = readLoadRows().filter((r) => r.id !== el.dataset.id); S.loadDirty = true; render(); break; }
      // справочники
      case 'dir-tab': S.dirTab = v; if (v === 'survey' || (v === 'teachers' && !S.survey)) { await loadSurvey(); } if (v === 'kundoluk' && !S.journal) S.journal = await api.journal().catch(() => null); if (v === 'teachers' && !S.load) S.load = await api.loadReport(S.weekId).catch(() => null); render(); break;
      case 'dir-save': { const k = el.dataset.k; await act(() => api.saveDirectory({ [k]: collectRows(k) }), 'Сохранено'); await refreshDir(); await loadWeek(); break; }
      case 'dir-add': { const k = el.dataset.k; const item = k === 'groups' ? { code: 'НОВАЯ-' + (S.dir.groups.length + 1), name: '', slots: ['08:00', '09:30', '11:00', '12:25'], offDays: [], section: 'Прочие группы' } : k === 'teachers' ? { short: 'Новый П.', full: '', offDays: [] } : { name: 'новый', capacity: null }; await act(() => api.saveDirectory({ [k]: [item] })); await refreshDir(); render(); break; }
      case 'dir-del': await act(() => api.saveDirectory({ [el.dataset.k]: [{ id: el.dataset.id, _delete: true }] })); await refreshDir(); render(); break;
      case 'wd': { const k = el.dataset.k, it = S.dir[k].find((x) => x.id === el.dataset.id); const d = +el.dataset.day; it.offDays = (it.offDays || []).includes(d) ? it.offDays.filter((x) => x !== d) : [...(it.offDays || []), d]; el.classList.toggle('on'); break; }
      case 'merge': if (await ask('Объединить преподавателей? Все уроки и нагрузка перейдут ко второму.')) { await act(() => api.mergeTeachers(el.dataset.from, el.dataset.to), 'Объединено'); await refreshDir(); await loadWeek(); } break;
      case 'kund-sync': await runKdSync({ directory: true, load: true }); break;
      case 'cleanup-dry': { const r = await act(() => api.cleanupLocal(true)); if (r) { S.cleanup = r; render(); } break; }
      case 'cleanup-cancel': S.cleanup = null; render(); break;
      case 'cleanup-do': { const r = await act(() => api.cleanupLocal(false)); if (r) { toast(`Удалено: групп ${r.groups.length}, преподавателей ${r.teachers.length}, уроков ${r.lessons}`); S.cleanup = null; await refreshDir(); await loadWeek(); } break; }
      case 'forget-map': if (await ask('Забыть все запомненные соответствия предметов? При следующем импорте они подберутся заново.')) { await act(() => api.forgetSubjectMap(), 'Забыто'); await refreshDir(); render(); } break;
      case 'backup': { const d = await act(() => api.backup()); if (d) download(new Blob([JSON.stringify(d, null, 1)], { type: 'application/json' }), `raspisanie-backup-${new Date().toISOString().slice(0, 10)}.json`); break; }
      // импорт
      case 'pick-files': if (e.target.tagName !== 'INPUT') $('#fileInp').click(); break;
      case 'imp-cancel': S.imp = null; S.impNeedKd = false; render(); break;
      case 'imp-apply': await applyImport(); break;
    }
  });

  document.addEventListener('change', async (e) => {
    const el = e.target;
    if ((el.id === 'ar-file' || (el.dataset.act || '').startsWith('ar-')) && (await ar().onChange(el))) return;
    if ((el.dataset.act || '').startsWith('pl-') && (await pl().onChange(el))) return;
    if (of().onChange(el)) return;
    if (el.name === 'mw-t') { $('#mw-month').hidden = el.value !== 'month'; $('#mw-range').hidden = el.value === 'month'; return; }
    if (S.tab === 'settings' && !el.closest('#modal') && (await st().onChange(el))) return;
    if (el.id === 'fileInp') return handleFiles(el.files);
    if (el.id === 'weekDate' && el.value) { await goWeek(isoDate(mondayOf(parseIso(el.value)))); return; }
    if (el.id === 'restoreFile' && el.files[0]) { let d; try { d = JSON.parse(await el.files[0].text()); } catch { toast('Это не файл резервной копии', 'err'); el.value = ''; return; } if (await ask('Восстановить данные из файла? Текущие будут перезаписаны.')) { await act(() => api.restore(d), 'Восстановлено'); S.weekId = null; await boot(); } return; }
    if (el.id === 'load-newg' && el.value) { const rows = readLoadRows(); rows.push({ id: 'new' + Date.now(), groupId: el.value, subject: '', teacherIds: [], pairsPerWeek: 1, room: '', subgroup: 0 }); S.loadRows = rows; S.loadDirty = true; render(); return; }
    const a = el.dataset.act;
    if (a === 'section') { S.section = el.value; render(); }
    else if (a === 'day-f') { S.dayF = el.value; render(); }
    else if (a === 'show-changes') { S.showChanges = el.checked; if (S.showChanges && !S.draftPub) S.draftPub = await api.getVersion(S.weekId); render(); }
    else if (a === 'pub-version') { S.pubVersion = +el.value; await loadPub(S.pubVersion); render(); }
    else if (a === 'pub-compare') { S.pubCompare = el.checked; render(); }
    else if (a === 'imp-sheet') { const i = +el.dataset.i; if (el.checked) S.imp.include.add(i); else S.imp.include.delete(i); render(); refreshImport(); }
    else if (a === 'imp-g') { S.imp.groupMap[el.dataset.k] = el.value; refreshImport(); }
    else if (a === 'imp-t') { S.imp.teacherMap[el.dataset.k] = el.value; refreshImport(); }
    else if (a === 'imp-s') { if (el.value) S.imp.subjectMap[el.dataset.k] = el.value; else delete S.imp.subjectMap[el.dataset.k]; refreshImport(); }

    else if (a === 'tsrc') { await act(() => api.saveSettings({ taughtSource: el.value }), 'Источник часов изменён'); await refreshDir(); S.load = null; }
    else if (a === 'jug') { await act(() => api.saveDirectory({ groups: [{ id: el.dataset.g, kdJugurtmo: el.value || null }] }), 'Сохранено'); await refreshDir(); S.setup = await api.setup(S.weekId); render(); }
    else if (a === 'sh-all') { for (const cb of $$('[data-shsel]')) cb.checked = el.checked; }

    else if (a === 'imp-only-open') { S.impOnlyOpen = el.checked; render(); }
    else if (a === 'kd-master') { await act(() => api.saveSettings({ kundolukMaster: el.checked }), el.checked ? 'Только данные Kundoluk' : 'Разрешены свои группы и предметы'); await refreshDir(); await loadWeek(); }
    else if (el.closest('tr[data-row]')) { S.loadRows = readLoadRows(); S.loadDirty = true; const b = $('[data-act=load-save]'); if (b) b.disabled = false; renderTop(); }
  });

  let tm0;
  document.addEventListener('input', (e) => {
    if (ar().onInput(e.target) || pl().onInput(e.target) || of().onInput(e.target)) return;
    if (e.target.dataset.act === 'gr-q' || e.target.dataset.act === 't-q') { const k = e.target.dataset.act === 'gr-q' ? 'grQ' : 'tQ', a0 = e.target.dataset.act; clearTimeout(tm0); const pos = e.target.selectionStart; tm0 = setTimeout(() => { S[k] = e.target.value; render(); const x = $(`[data-act=${a0}]`); if (x) { x.focus(); x.setSelectionRange(pos, pos); } }, 250); }
    if (e.target.dataset.act === 'one-sel') { S.oneG = e.target.value; render(); return; }
    if (e.target.dataset.act === 'search') { clearTimeout(tm0); const pos = e.target.selectionStart; tm0 = setTimeout(() => { S.search = e.target.value; render(); const s = $('[data-act=search]'); if (s) { s.focus(); s.setSelectionRange(pos, pos); } }, 250); }
  });

  // drag & drop
  let dragId = null;
  document.addEventListener('dragstart', (e) => {
    const c = e.target.closest && e.target.closest('.lesson[draggable], td.practice[draggable]'); if (!c) return;
    dragId = c.dataset.id; c.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId);
    // подсветка: куда можно перенести (преподаватель и кабинет свободны)
    const l = S.week.draft.find((x) => x.id === dragId); if (!l) return;
    const gm = G(), tm = T();
    if (l.allDay) { // день П/О: на какой день его можно перенести
      const g = gm.get(l.groupId) || {}, plan = weekPlan(g, S.weekId, S.settings), sp = groupSpan(g, S.settings.lessonMinutes || 80);
      for (let day = 0; day < 6; day++) {
        if (day === l.day) continue;
        const mine = S.week.draft.filter((x) => x.groupId === l.groupId && x.day === day), rest = S.week.draft.filter((x) => x.groupId !== l.groupId);
        const bm = busyMaps(rest, l.id, day, null, l.groupId, true);
        const bad = plan[day] !== 'study' ? ['не учебный день группы'] : mine.some((x) => x.locked) ? ['есть закреплённые уроки'] : [...(l.teacherIds || []).filter((t) => bm.teachers.has(t)).map((t) => `${(tm.get(t) || {}).short} ведёт у ${bm.teachers.get(t)}`), ...(l.teacherIds || []).filter((t) => tm.get(t) && !canTeach(tm.get(t), day, sp.s, sp.e)).map((t) => `${(tm.get(t) || {}).short} не приходит`)];
        const back = mine.filter((x) => !x.allDay).flatMap((x) => { const b2 = busyMaps(rest, x.id, l.day, x.start, l.groupId, false); return (x.teacherIds || []).filter((t) => b2.teachers.has(t)).map((t) => `${(tm.get(t) || {}).short}: в ${DAYS_SHORT[l.day]} уже ведёт у ${b2.teachers.get(t)}`); });
        for (const td of $$(`td[data-g="${l.groupId}"][data-d="${day}"]`)) { td.classList.add(bad.length ? 'dz-bad' : back.length ? 'dz-warn' : mine.length ? 'dz-swap' : 'dz-ok'); td.title = [...bad, ...back].join('; ') || (mine.length ? `Поменять местами с ${DAYS_SHORT[day]}` : 'Свободный день'); }
      }
      return;
    }
    for (const td of $$(`td.cell[data-g="${l.groupId}"]`)) {
      if (!td.dataset.t) continue;
      const day = +td.dataset.d, start = td.dataset.t;
      if (day === l.day && start === l.start) continue;
      const other = S.week.draft.filter((x) => x.groupId === l.groupId && x.day === day && x.start === start && !x.allDay);
      const bm = busyMaps(S.week.draft.filter((x) => !other.includes(x)), l.id, day, start, l.groupId, false);
      const tBusy = (l.teacherIds || []).filter((t) => bm.teachers.has(t));
      const tAv = (l.teacherIds || []).filter((t) => { const tt = tm.get(t); const g = gm.get(l.groupId) || {}; return tt && !canTeach(tt, day, toMin(start), toMin(slotEnd(g, start, S.settings.lessonMinutes || 80))); });
      const why = [...tBusy.map((t) => `${(tm.get(t) || {}).short} ведёт у ${bm.teachers.get(t)}`), ...tAv.map((t) => `${(tm.get(t) || {}).short} не приходит`), ...(l.room && bm.rooms.has(l.room) ? [`каб. ${l.room} занят (${bm.rooms.get(l.room)})`] : [])];
      // не появится ли окно у группы
      const g0 = gm.get(l.groupId) || {}, sl = g0.slots || [];
      const idxOf = (dd, add, rem) => { const set = new Set(S.week.draft.filter((x) => x.groupId === l.groupId && x.day === dd && !x.allDay && !rem.includes(x)).map((x) => sl.indexOf(x.start)).filter((x) => x >= 0)); for (const a of add) set.add(a); return [...set]; };
      const holes = (ix) => (ix.length ? Math.max(...ix) - Math.min(...ix) + 1 - ix.length : 0);
      const to = sl.indexOf(start), from = sl.indexOf(l.start);
      const win = holes(idxOf(day, [to], [l, ...other])) + (day !== l.day ? holes(idxOf(l.day, other.length ? [from] : [], [l])) : 0);
      td.classList.add(why.length ? 'dz-bad' : win ? 'dz-warn' : other.length ? 'dz-swap' : 'dz-ok');
      td.title = why.length ? why.join('; ') : win ? 'Можно, но у группы появится окно' : other.length ? 'Поменять местами' : 'Свободно';
    }
  });
  document.addEventListener('dragend', () => { dragId = null; $$('.dragging').forEach((x) => x.classList.remove('dragging')); $$('td.drop').forEach((x) => x.classList.remove('drop')); $$('td.dz-ok,td.dz-bad,td.dz-swap,td.dz-warn').forEach((x) => { x.classList.remove('dz-ok', 'dz-bad', 'dz-swap', 'dz-warn'); x.removeAttribute('title'); }); });
  // куда можно отпустить: пара — на место другой пары, день П/О — на любой учебный день своей группы
  const dropTo = (e) => {
    const td = dragId && e.target.closest && e.target.closest('td[data-g][data-d]'), l = td && S.week.draft.find((x) => x.id === dragId);
    if (!l || l.groupId !== td.dataset.g) return null;
    return l.allDay ? (weekPlan(G().get(l.groupId), S.weekId, S.settings)[+td.dataset.d] === 'study' ? { td, l } : null) : td.dataset.t ? { td, l } : null;
  };
  document.addEventListener('dragover', (e) => {
    const to = dropTo(e); if (!to) return;
    const { td } = to;
    e.preventDefault(); $$('td.drop').forEach((x) => x !== td && x.classList.remove('drop')); td.classList.add('drop');
  });
  document.addEventListener('drop', async (e) => {
    const to = dropTo(e); if (!to) return;
    const { td, l } = to;
    e.preventDefault();
    if (l.day === +td.dataset.d && (l.allDay || l.start === td.dataset.t)) return;
    const r = await act(() => api.moveLesson(S.weekId, dragId, { day: +td.dataset.d, start: td.dataset.t }));
    if (r && r.swapped) toast(l.allDay ? 'Дни поменялись местами' : 'Уроки поменялись местами');
    await loadWeek();
  });
  // перетаскивание файлов
  document.addEventListener('dragover', (e) => { const dz = e.target.closest && e.target.closest('#dz'); if (dz && e.dataTransfer.types.includes('Files')) { e.preventDefault(); dz.classList.add('over'); } });
  document.addEventListener('dragleave', (e) => { const dz = e.target.closest && e.target.closest('#dz'); if (dz) dz.classList.remove('over'); });
  document.addEventListener('drop', (e) => {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      e.preventDefault();
      if (S.tab !== 'import') { S.tab = 'import'; S.imp = null; render(); }
      handleFiles(e.dataTransfer.files);
    }
  });
  window.addEventListener('dragover', (e) => { if (e.dataTransfer && e.dataTransfer.types.includes('Files')) e.preventDefault(); });

  document.addEventListener('keydown', async (e) => {
    if (e.key === 'Escape') { closeModal(); if (S.conflictsOpen) { S.conflictsOpen = false; renderDrawer(); } }
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    if (e.key === 'Enter' && document.activeElement.id === 'pw') { $('[data-act=login]').click(); return; }
    if (typing) { if (e.key === 'Enter' && S._edit && document.activeElement.closest('#ed')) $('[data-act=ed-save]').click(); return; }
    // по месту клавиши, а не по букве — работает и в русской раскладке
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.code !== 'KeyZ' || $('#modal .modal')) return;
    if (S.tab === 'plan') { e.preventDefault(); await pl().undo(); return; }
    if (S.tab === 'draft' && S.week && S.week.canUndo) { e.preventDefault(); const r = await act(() => api.undo(S.weekId)); if (r) toast('Отменено: ' + r.label); await loadWeek(); }
  });
}

function readLoadRows() {
  const base = S.loadRows || S.load.rows;
  const byId = new Map(base.map((r) => [r.id, { ...r }]));
  for (const tr of $$('tr[data-row]')) {
    const r = byId.get(tr.dataset.row); if (!r) continue;
    for (const el of $$('[data-f]', tr)) {
      const f = el.dataset.f;
      if (f === 'teacher') r.teacherIds = el.value ? [el.value, ...r.teacherIds.slice(1)] : r.teacherIds.slice(1);
      else if (f === 'pairsPerWeek') { const v = +el.value; if (r.source === 'kundoluk' && !r.manual && v !== (r.weekPairs ?? r.pairsPerWeek)) r.manual = true; r.pairsPerWeek = v; }
      else if (f === 'subgroup') r[f] = +el.value;
      else if (f === 'taughtManual') { const v = el.value.trim(); if (v === '') { r.taughtManual = null; r.taughtAsOf = null; } else if (+v !== r.taughtManual) { r.taughtManual = +v; r.taughtAsOf = S.weekId; } }
      else r[f] = el.value.trim();
    }
  }
  return [...byId.values()];
}
