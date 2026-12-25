// Вкладка «План на год»: успеет ли каждая группа (симуляция), график недель (учёба / П/П / без занятий),
// «Успеем ли к концу года» — в sim-ui.js, «Настройка групп» — в groups-ui.js.
import { DAYS_SHORT, weekLabel, addDays, fmtDM, isoDate, mondayOf, parseIso } from '../lib/util.js';
import { weekKind, weekPlan, groupCourse, COURSE_NAMES, countDays, dayHoursOf, practiceHoursOf, isAway, dualPeriods, dualInWeek } from '../lib/calendar.js';
import { eduYearBounds } from '../lib/needs.js';
import { createGroupsUI } from './groups-ui.js';
import { createSimUI } from './sim-ui.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MON = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const dmy = (iso) => (iso ? `${fmtDM(iso)}.${iso.slice(2, 4)}` : '');
const spin = '<div class="empty-state"><span class="spinner"></span></div>';
const KIND = { study: ['', 'учёба'], mt: ['4', 'П/П Пн–Чт, Пт–Сб учёба'], mf: ['5', 'П/П Пн–Пт'], all: ['6', 'П/П Пн–Сб'], custom: ['', 'П/П в свои дни'], dual: ['Д', 'дуальное обучение'], off: ['–', 'без занятий'], holiday: ['к', 'каникулы'] };
const BRUSH = [['study', 'Учёба'], ['mt', 'П/П Пн–Чт'], ['mf', 'П/П Пн–Пт'], ['all', 'П/П Пн–Сб'], ['custom', 'П/П в свои дни…'], ['dual', 'Дуальное…'], ['off', 'Без занятий']];

export function createPlanUI(ctx) {
  const { S, api, $, $$, toast, act, busy, openModal, render, plural, refreshDir, loadWeek } = ctx;
  const P = () => (S.pl = S.pl || { tab: S.plTab || 'sim', brush: 'mt', cust: { days: [0, 1, 2], restOff: false }, dual: { ly: [4] }, sel: new Set(), undo: [], what: {} });
  const groupsAll = () => S.dir.groups.filter((g) => !g.inactive).sort((a, b) => (a.sectionOrder ?? 99) - (b.sectionOrder ?? 99) || String(a.section || '').localeCompare(String(b.section || ''), 'ru') || a.code.localeCompare(b.code, 'ru', { numeric: true }));
  const visible = () => {
    const p = P(), q = (p.q || '').toLowerCase();
    return groupsAll().filter((g) => (!p.course || groupCourse(g) === p.course) && (!q || [g.code, g.section, g.program, g.name].some((x) => String(x || '').toLowerCase().includes(q))));
  };
  const rowsOf = (gid) => ((S.load && S.load.rows) || []).filter((r) => r.groupId === gid);
  const yearOf = (g) => { const rs = rowsOf(g.id); const b = eduYearBounds(S.weekId, rs[0] || {}); return { start: isoDate(b.start), end: isoDate(rs.reduce((m, r) => { const e = eduYearBounds(S.weekId, r).end; return e > m ? e : m; }, b.end)) }; };
  // часы П/П и П/О группы: осталось по нагрузке и сколько дней уже стоит в графике
  const practiceOf = (g) => {
    const dh = practiceHoursOf(g, S.settings), end = yearOf(g).end, rs = rowsOf(g.id).filter((r) => r.kind === 'practice');
    // у дуальных групп большую часть П/П закрывают дуальные дни
    const left = rs.reduce((n, r) => n + Math.max(0, ((r.need && r.need.remaining) || 0) - ((r.need && r.need.workLeft) || 0)), 0);
    const c = countDays(g, S.weekId, parseIso(end), S.settings);
    return { left, need: Math.round(left / dh), has: c.practice, diff: Math.round((c.practiceH - left) / dh), dh, any: rs.length > 0 };
  };
  // дуальное: сколько часов вместят оставшиеся дни на предприятии и сколько нужно
  const dualOf = (g) => {
    const ps = dualPeriods(g).filter((p) => p.to >= S.weekId); if (!ps.length) return null;
    const c = countDays(g, S.weekId, parseIso(yearOf(g).end), S.settings), need = rowsOf(g.id).reduce((n, r) => n + ((r.need && r.need.workNeed) || 0), 0);
    return { days: c.dual, hours: c.dualH, need: Math.round(need), short: Math.max(0, need - c.dualH), ph: practiceHoursOf(g, S.settings), active: !!dualInWeek(g, S.weekId) };
  };
  const trainingOf = (g) => { const dh = dayHoursOf(g, S.settings); const rs = rowsOf(g.id).filter((r) => r.kind === 'training'); const left = rs.reduce((n, r) => n + ((r.need && r.need.remaining) || 0), 0); return { any: rs.length > 0, left, need: Math.round(left / dh), week: rs.reduce((n, r) => n + (r.weekPairs || 0), 0), dh }; };

  async function load(force) {
    const p = P();
    if (!S.load) S.load = await api.loadReport(S.weekId).catch(() => null);
    if (p.tab === 'sim' && (!p.base || p.baseWeek !== S.weekId || force)) { p.base = await api.simulate(S.weekId, {}); p.baseWeek = S.weekId; p.sim = null; }
  }
  const stale = () => { const p = P(); p.base = null; p.sim = null; };

  function renderPlan() {
    const p = P();
    let h = `<div class="seg sub2 big">${[['sim', '📈 Успеем ли к концу года'], ['graph', '📅 График года'], ['po', '👥 Настройка групп']].map(([k, n]) => `<button class="${p.tab === k ? 'on' : ''}" data-act="pl-tab" data-v="${k}">${n}</button>`).join('')}</div>`;
    const ready = S.load && (p.tab !== 'sim' || (p.base && p.baseWeek === S.weekId));
    if (!ready) { if (!p.loading) { p.loading = true; load().catch((e) => { toast(e.message, 'err'); p.err = e.message; }).finally(() => { p.loading = false; if (S.tab === 'plan') render(); }); } return h + (p.err && !p.loading ? `<div class="note err">${esc(p.err)}</div>` : spin); }
    return h + (p.tab === 'sim' ? SIM.renderSim() : p.tab === 'graph' ? renderYear() : GR.renderGroups());
  }

  const filters = (extra = '') => { const p = P(); return `<div class="toolbar"><select class="inp" data-act="pl-course"><option value="">Все курсы</option>${Object.entries(COURSE_NAMES).map(([k, n]) => `<option value="${k}" ${p.course === k ? 'selected' : ''}>${n}</option>`).join('')}</select><input type="search" placeholder="Поиск группы" value="${esc(p.q || '')}" data-act="pl-q">${extra}</div>`; };

  // ---------- график года ----------
  let grid = { gs: [], weeks: [] };
  function yearWeeks(gs) {
    let a = null, b = null;
    for (const g of gs) { const y = yearOf(g); if (!a || y.start < a) a = y.start; if (!b || y.end > b) b = y.end; }
    const out = []; if (!a) return out;
    for (let wk = isoDate(mondayOf(parseIso(a))); wk <= b && out.length < 60; wk = addDays(wk, 7)) out.push(wk);
    return out;
  }
  function renderYear() {
    const p = P(), gs = visible(), all = yearWeeks(gs);
    const weeks = p.past ? all : all.filter((w) => w >= addDays(S.weekId, -14));
    grid = { gs, weeks };
    if (!gs.length) return filters() + '<div class="empty-state"><h2>Нет групп</h2></div>';
    const months = []; for (const w of weeks) { const m = MON[+w.slice(5, 7) - 1]; if (months.length && months[months.length - 1][0] === m) months[months.length - 1][1]++; else months.push([m, 1]); }
    let sec = null;
    let h = `<div class="card brushes"><div class="bd"><b>Чем закрасить:</b> ${BRUSH.map(([k, n]) => `<button class="br ${p.brush === k ? 'on' : ''}" data-act="pl-brush" data-v="${k}"><i class="yk-${k}">${KIND[k][0]}</i>${n}</button>`).join('')}
      <span class="spacer"></span><button class="btn sm" data-act="pl-undo" ${p.undo.length ? '' : 'disabled'}>↶ Отменить закраску</button>
      ${p.brush === 'custom' ? `<div class="cust">Дни П/П: ${DAYS_SHORT.map((d, i) => `<label class="check"><input type="checkbox" data-act="pl-cday" value="${i}" ${p.cust.days.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}<label class="check"><input type="checkbox" data-act="pl-crest" ${p.cust.restOff ? 'checked' : ''}> остальные дни — без занятий</label></div>` : ''}
      ${p.brush === 'dual' ? `<div class="cust">Дни в лицее: ${DAYS_SHORT.map((d, i) => `<label class="check"><input type="checkbox" data-act="pl-dly" value="${i}" ${p.dual.ly.includes(i) ? 'checked' : ''}>${d}</label>`).join('')} <span class="hint">остальные — на предприятии; ничего не отмечено — вся неделя на предприятии</span></div>` : ''}
      <div class="hint">Выберите вариант и проведите мышью по неделям — можно сразу по нескольким группам. «Учёба» стирает П/П. Каникулы (к) задаются в «Настройки → Рабочая неделя».</div></div></div>
    ${filters(`<label class="check"><input type="checkbox" data-act="pl-past" ${p.past ? 'checked' : ''}> показать прошедшие недели</label>`)}
    <div class="yearwrap"><table class="year"><thead><tr><th class="yg" rowspan="2">Группа</th><th class="yb" rowspan="2" title="Дней П/П: стоит в графике из нужных по нагрузке">П/П дн.</th>${months.map(([m, n]) => `<th colspan="${n}" class="ym">${m}</th>`).join('')}</tr><tr>${weeks.map((w) => `<th class="yw ${w === S.weekId ? 'now' : ''}" title="${esc(weekLabel(w))}">${+w.slice(8, 10)}</th>`).join('')}</tr></thead><tbody>`;
    gs.forEach((g, r) => {
      if ((g.section || '') !== sec) { sec = g.section || ''; h += `<tr class="ysec"><th colspan="2">${esc(sec || 'Прочие группы')}</th><td colspan="${weeks.length}"></td></tr>`; }
      const pr = practiceOf(g), y = yearOf(g), du = dualOf(g);
      h += `<tr><th class="yg"><a href="#" data-act="card-g" data-id="${g.id}">${esc(g.code)}</a> <small>${COURSE_NAMES[groupCourse(g)]}</small></th>${du ? `<td class="yb ${du.short >= du.ph ? 'st-under' : 'st-ok'}" title="Дуальное: на предприятии ${du.hours} ч, нужно ${du.need} ч">Д ${du.days}</td>` : `<td class="yb ${!pr.any ? '' : pr.diff === 0 ? 'st-ok' : 'st-under'}" title="${pr.any ? `По нагрузке осталось ${Math.round(pr.left)} ч = ${pr.need} дн. по ${pr.dh} ч; в графике ${pr.has} дн.` : 'П/П в нагрузке нет'}">${pr.any || pr.has ? `${pr.has}/${pr.need}` : '—'}</td>`}`;
      weeks.forEach((w, c) => {
        const out = w > y.end || addDays(w, 5) < y.start;
        const k = weekKind(g, w, S.settings), n = weekPlan(g, w, S.settings).filter(isAway).length;
        h += `<td class="yc yk-${k} ${out ? 'yout' : ''} ${w === S.weekId ? 'now' : ''} ${w < S.weekId ? 'past' : ''}" data-r="${r}" data-c="${c}" title="${esc(g.code)}, ${esc(weekLabel(w))}: ${k === 'dual' ? `дуальное, ${n} дн. на предприятии` : n && k !== 'mt' && k !== 'mf' && k !== 'all' ? `П/П ${n} дн.` : KIND[k][1]}${out ? ' (вне учебного года)' : ''}">${k === 'dual' ? 'Д' + (n < 5 ? n : '') : n || KIND[k][0]}</td>`;
      });
      h += '</tr>';
    });
    return h + `</tbody></table></div><p class="hint">Число в клетке — дней П/П на неделе, Д — дуальное. «П/П дн.» — сколько дней стоит в графике из нужных по нагрузке. Если неделя уже составлена, после изменения графика нажмите в черновике «Составить» ещё раз — уроки переставятся.</p>`;
  }
  // закраска мышью: прямоугольник «группы × недели»
  let drag = null;
  const pos = (c) => ({ r: +c.dataset.r, c: +c.dataset.c });
  const rect = (d) => ({ r1: Math.min(d.a.r, d.b.r), r2: Math.max(d.a.r, d.b.r), c1: Math.min(d.a.c, d.b.c), c2: Math.max(d.a.c, d.b.c) });
  const mark = () => { const q = drag && rect(drag); for (const c of $$('td.yc')) { const x = pos(c); c.classList.toggle('pick', !!q && x.r >= q.r1 && x.r <= q.r2 && x.c >= q.c1 && x.c <= q.c2); } };
  document.addEventListener('mousedown', (e) => { const c = e.button === 0 && e.target.closest && e.target.closest('td.yc'); if (!c) return; e.preventDefault(); drag = { a: pos(c), b: pos(c) }; mark(); });
  document.addEventListener('mouseover', (e) => { if (!drag) return; const c = e.target.closest && e.target.closest('td.yc'); if (c) { drag.b = pos(c); mark(); } });
  document.addEventListener('mouseup', async () => {
    if (!drag) return;
    const q = rect(drag), p = P(); drag = null;
    const weekIds = grid.weeks.slice(q.c1, q.c2 + 1);
    const items = grid.gs.slice(q.r1, q.r2 + 1).map((g) => ({ groupId: g.id, weekIds }));
    if (p.brush === 'custom' && !p.cust.days.length) { toast('Отметьте дни П/П', 'err'); mark(); return; }
    if (p.brush === 'dual' && p.dual.ly.length === 6) { toast('Все дни отмечены как лицейские — на предприятие дней не осталось', 'err'); mark(); return; }
    const custom = p.brush === 'dual' ? { days: [0, 1, 2, 3, 4, 5].filter((d) => !p.dual.ly.includes(d)) } : p.brush === 'custom' ? p.cust : null;
    const r = await act(() => api.paintGraph({ items, kind: p.brush, custom })).catch(() => null);
    if (!r) { mark(); return; }
    p.undo.push(r.undo); if (p.undo.length > 30) p.undo.shift();
    await after();
  });
  async function after() { stale(); await refreshDir(); await loadWeek(); }
  async function undo() { const p = P(), u = p.undo.pop(); if (!u) return; if (await act(() => api.saveDirectory({ groups: u }), 'Закраска отменена')) await after(); }

  async function saveGroups(items, msg) {
    const old = items.map((it) => { const g = S.dir.groups.find((x) => x.id === it.id); return Object.fromEntries(Object.keys(it).map((k) => [k, k === 'id' ? g.id : g[k] ?? null])); });
    if (!(await act(() => api.saveDirectory({ groups: items }), msg))) return false;
    P().undo.push(old); await after(); return true;
  }
  const SIM = createSimUI(ctx, { P, rowsOf, after });
  const GR = createGroupsUI(ctx, { P, groupsAll, rowsOf, yearOf, practiceOf, trainingOf, dualOf, saveGroups, stale, after });

  async function onAct(a, el) {
    const p = P(), v = el.dataset.v;
    if (await GR.onAct(a, el) || await SIM.onAct(a, el)) return true;
    switch (a) {
      case 'pl-tab': p.tab = v; p.err = null; render(); return true;
      case 'pl-goto': ctx.closeModal(); S.tab = 'plan'; p.tab = v; p.gf = ''; if (el.dataset.id) p.q = (S.dir.groups.find((g) => g.id === el.dataset.id) || {}).code || ''; render(); return true;
      case 'pl-brush': p.brush = v; render(); return true;
      case 'pl-undo': await undo(); return true;
      default: return false;
    }
  }
  async function onChange(el) {
    const p = P(), a = el.dataset.act;
    if (a === 'pl-course') { p.course = el.value; render(); return true; }
    if (a === 'pl-past') { p.past = el.checked; render(); return true; }
    if (a === 'pl-cday') { const i = +el.value; p.cust.days = el.checked ? [...p.cust.days, i].sort() : p.cust.days.filter((x) => x !== i); return true; }
    if (a === 'pl-crest') { p.cust.restOff = el.checked; return true; }
    if (a === 'pl-sel') { if (el.checked) p.sel.add(el.dataset.id); else p.sel.delete(el.dataset.id); render(); return true; }
    if (a === 'pl-dly') { const i = +el.value; p.dual.ly = el.checked ? [...p.dual.ly, i].sort() : p.dual.ly.filter((x) => x !== i); return true; }
    if (GR.onChange(el)) return true;
    return false;
  }
  let tm;
  function onInput(el) {
    if (el.dataset.act !== 'pl-q') return false;
    clearTimeout(tm); const at = el.selectionStart;
    tm = setTimeout(() => { P().q = el.value; render(); const x = $('[data-act=pl-q]'); if (x) { x.focus(); x.setSelectionRange(at, at); } }, 250);
    return true;
  }
  return { renderPlan, onAct, onChange, onInput, undo, stale, canUndo: () => P().undo.length > 0 };
}
