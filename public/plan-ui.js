// Вкладка «План на год»: успеет ли каждая группа (симуляция), график недель (учёба / П/П / без занятий),
// «Настройка групп» — в groups-ui.js.
import { DAYS_SHORT, weekLabel, addDays, fmtDM, isoDate, mondayOf, parseIso } from '../lib/util.js';
import { weekKind, weekPlan, groupCourse, COURSE_NAMES, countDays, dayHoursOf, practiceHoursOf, isAway, dualPeriods, dualInWeek } from '../lib/calendar.js';
import { eduYearBounds } from '../lib/needs.js';
import { createGroupsUI } from './groups-ui.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MON = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const dmy = (iso) => (iso ? `${fmtDM(iso)}.${iso.slice(2, 4)}` : '');
const spin = '<div class="empty-state"><span class="spinner"></span></div>';
const STATUS = { ok: ['ok', 'успевает'], tight: ['warn', 'впритык'], late: ['err', 'не успевает'] };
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
    return h + (p.tab === 'sim' ? renderSim() : p.tab === 'graph' ? renderYear() : GR.renderGroups());
  }

  const filters = (extra = '') => { const p = P(); return `<div class="toolbar"><select class="inp" data-act="pl-course"><option value="">Все курсы</option>${Object.entries(COURSE_NAMES).map(([k, n]) => `<option value="${k}" ${p.course === k ? 'selected' : ''}>${n}</option>`).join('')}</select><input type="search" placeholder="Поиск группы" value="${esc(p.q || '')}" data-act="pl-q">${extra}</div>`; };

  // ---------- симуляция ----------
  function strip(g) {
    return `<span class="wkbars">${g.weeks.map((w) => { const full = w.room ? w.pairs / w.room : 0; const c = w.kind === 'holiday' ? 'h' : w.dual ? 'd' : w.practice && !w.room ? 'p' : full > 0.95 ? 'f' : full > 0 ? 'n' : 'z'; return `<i class="${c}" style="height:${w.kind === 'holiday' || c === 'z' ? 3 : c === 'p' ? 10 : 3 + Math.round(Math.min(1, full) * 15)}px" title="${fmtDM(w.weekId)}: ${w.pairs} из ${w.room} пар${w.train ? `, П/О ${w.train} дн.` : ''}${w.practice ? `, П/П ${w.practice} дн.` : ''}${w.cut ? `, не влезло ${w.cut}` : ''}"></i>`; }).join('')}</span>`;
  }
  const whatText = (w) => [w.maxPairs ? `до ${w.maxPairs} пар в день` : '', w.workDays ? `учёба ${w.workDays.map((d) => DAYS_SHORT[d]).join(', ')}` : '', +w.loss ? `срывается ${w.loss} % занятий` : '', w.reserveWeeks != null && w.reserveWeeks !== '' ? `запас ${w.reserveWeeks} нед.` : ''].filter(Boolean).join(', ');
  function renderSim() {
    const p = P(), base = p.base, r = p.sim || base, t = r.total, b = base.total, w = p.what || {};
    if (!base.groups.length) return `<div class="empty-state"><h2>Пока нечего считать</h2><p>Нужна нагрузка с часами в год. Загрузите её из Kundoluk — программа поставит недели до конца года и покажет, кто успеет, а кто нет.</p><button class="btn primary" data-act="load-kundoluk">⟳ Загрузить из Kundoluk</button></div>`;
    const dl = (k) => (p.sim && t[k] !== b[k] ? ` <small class="${t[k] < b[k] ? 'st-ok' : 'st-over'}">было ${b[k]}</small>` : '');
    const course = p.course, q = (p.q || '').toLowerCase();
    const list = r.groups.filter((g) => (!course || g.course === course) && (!q || g.code.toLowerCase().includes(q)));
    const over = r.teachers.filter((x) => x.over.length);
    const canApply = p.sim && (w.maxPairs || w.workDays || (w.reserveWeeks != null && w.reserveWeeks !== ''));
    return `<div class="kpis k5"><div class="kpi ${t.late ? 'bad' : ''}"><b>${t.late}${dl('late')}</b><span>групп: не успевают</span></div><div class="kpi"><b>${t.tight}${dl('tight')}</b><span>групп: впритык</span></div><div class="kpi good"><b>${t.ok}</b><span>групп: успевают</span></div><div class="kpi ${t.left ? 'bad' : ''}"><b>${t.left}${dl('left')}</b><span>часов не успеем прочитать</span></div><div class="kpi ${t.teachersOver ? 'bad' : ''}"><b>${t.teachersOver}${dl('teachersOver')}</b><span>преподавателей: не хватает дней</span></div></div>
    <div class="card"><div class="hd"><h3>Что будет, если…</h3><span class="hint">ничего не сохраняется, пока не нажмёте «Применить»</span></div><div class="bd whatif">
      <div class="field"><label>Пар в день, не больше</label><select class="inp" id="wf-max"><option value="">как сейчас (${S.settings.maxPairsPerDay})</option>${[3, 4, 5, 6].map((n) => `<option ${+w.maxPairs === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="field"><label>Учебные дни</label><select class="inp" id="wf-days"><option value="">как сейчас</option><option value="5" ${w.workDays && w.workDays.length === 5 ? 'selected' : ''}>Пн–Пт</option><option value="6" ${w.workDays && w.workDays.length === 6 ? 'selected' : ''}>Пн–Сб</option></select></div>
      <div class="field"><label>Срывается занятий</label><select class="inp" id="wf-loss">${[0, 5, 10, 15, 20].map((n) => `<option value="${n}" ${+w.loss === n ? 'selected' : ''}>${n ? n + ' %' : 'не срываются'}</option>`).join('')}</select></div>
      <div class="field"><label>Запас в конце года</label><select class="inp" id="wf-res"><option value="">как сейчас (${S.settings.reserveWeeks} нед.)</option>${[0, 1, 2, 3, 4].map((n) => `<option value="${n}" ${String(w.reserveWeeks ?? '') === String(n) ? 'selected' : ''}>${n} нед.</option>`).join('')}</select></div>
      <button class="btn primary" data-act="pl-run">Посчитать</button>${p.sim ? '<button class="btn" data-act="pl-reset">Сбросить</button>' : ''}</div>
      ${p.sim ? `<div class="note ${t.late > b.late ? 'warn' : 'ok'}" style="margin:0 14px 14px"><b>Сценарий: ${esc(whatText(w)) || 'как сейчас'}.</b> Не успевают групп: ${b.late} → ${t.late}, останется часов: ${b.left} → ${t.left}. ${canApply ? '<button class="btn sm" data-act="pl-apply">Применить эти настройки</button>' : ''}</div>` : ''}</div>
    ${filters()}
    <div class="legend" style="margin:-4px 0 8px"><span><i class="lg-n"></i>учёба: выше — больше пар</span><span><i class="lg-f"></i>неделя занята полностью</span><span><i class="lg-p"></i>вся неделя П/П</span><span><i class="lg-d"></i>дуальное</span><span><i class="lg-h"></i>каникулы</span></div>
    <div class="card"><table class="tlist hover sim"><thead><tr><th>Группа</th><th>Итог</th><th>Закончит</th><th title="Недели до конца года: высота — заполненность парами">По неделям</th><th title="Сколько пар ещё можно поставить до конца года">Свободно пар</th><th>П/О</th><th>П/П в графике</th><th>Что сделать</th></tr></thead><tbody>
    ${list.map((g) => `<tr data-act="pl-g" data-id="${g.groupId}" style="cursor:pointer"><td><b>${esc(g.code)}</b><div class="hint">${COURSE_NAMES[g.course]}</div></td>
      <td><span class="badge ${STATUS[g.status][0]}">${STATUS[g.status][1]}</span>${g.left ? `<div class="hint">останется ${Math.round(g.left)} ч</div>` : ''}</td>
      <td class="nowrap">${g.status === 'late' && !g.left ? '<span class="st-over">нет места для П/П</span>' : g.finish ? `${dmy(addDays(g.finish, 5))}${g.weeksEarly > 0 ? `<div class="hint">запас ${g.weeksEarly} нед.</div>` : ''}` : g.left ? `<span class="st-over">после ${dmy(g.end)}</span>` : '<span class="muted">всё прочитано</span>'}</td>
      <td>${strip(g)}</td><td class="${g.spare < 0 ? 'st-over' : ''}">${g.spare}</td>
      <td class="nowrap">${g.training.year ? `${Math.round(g.training.year - g.training.taught)} ч${g.training.left ? ` <span class="st-over">−${Math.round(g.training.left)}</span>` : ''}` : '<span class="muted">—</span>'}</td>
      <td class="nowrap">${g.dual ? `<span class="${g.dual.short >= g.practice.dayHours ? 'st-under' : 'st-ok'}">дуальное: ${g.dual.hours} из ${g.dual.need} ч</span>` : g.practice.year ? `<span class="${g.practice.diff === 0 ? 'st-ok' : 'st-under'}">${g.practice.graphDays} из ${g.practice.needDays} дн.</span>` : g.practice.graphDays ? `${g.practice.graphDays} дн.` : '<span class="muted">—</span>'}</td>
      <td class="tips">${g.tips.map((x) => `<div>${esc(x.text)}</div>`).join('') || '<span class="muted">ничего</span>'}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">Нет групп по фильтру</td></tr>'}</tbody></table></div>
    ${over.length ? `<div class="card" style="margin-top:14px"><div class="hd"><h3>Преподаватели, которым не хватает дней</h3></div><table class="tlist"><thead><tr><th>Преподаватель</th><th>Часов до конца года</th><th>В среднем в неделю</th><th>Самая тяжёлая неделя</th><th>Явка и лимит</th><th>Недель с перебором</th></tr></thead><tbody>${over.map((x) => `<tr><td><b>${esc(x.short)}</b></td><td>${x.hours}</td><td>${x.avg} ч</td><td>${dmy(x.peakWeek)} — ${x.peak} ч</td><td>${x.availDays} дн. × ${x.maxPerDay} пар</td><td class="st-over" title="${x.over.slice(0, 12).map((o) => `${dmy(o.weekId)}: ${o.pairs} пар${o.days ? ` + ${o.days} дн. П/О` : ''}`).join('; ')}">${x.over.length}</td></tr>`).join('')}</tbody></table><p class="hint" style="padding:0 14px 10px;margin:8px 0 0">Отдайте часть часов другому преподавателю или добавьте дни явки (Справочники → Преподаватели).</p></div>` : ''}
    <p class="hint">Как считается: от прочитанного к ${esc(weekLabel(S.weekId))} программа «ставит» каждую следующую неделю по тем же правилам, что и автосоставление: часы ÷ недели, без окон, не больше ${S.settings.maxPairsPerDay} пар в день, П/П и каникулы — по графику, сорванное догоняется. Занятость преподавателей и кабинетов по парам здесь не проверяется — это делает составление недели.</p>`;
  }
  function openGroup(id) {
    const p = P(), g = (p.sim || p.base).groups.find((x) => x.groupId === id); if (!g) return;
    const sec = (t, xs) => (xs.length ? `<tr><td colspan="5" class="sec">${t}</td></tr>${xs.map((x) => `<tr><td title="${esc(x.subjectFull || '')}">${esc(x.subject)}</td><td>${x.hoursYear}</td><td>${x.taught}</td><td>${Math.round(x.planned)}</td><td class="${x.late ? 'st-over' : 'st-ok'}">${x.late ? Math.round(x.left) + ' ч' : '✓'}</td></tr>`).join('')}` : '');
    openModal(`<div class="hd"><h3>${esc(g.code)} — план до ${dmy(g.end)}</h3><span class="badge ${STATUS[g.status][0]}">${STATUS[g.status][1]}</span></div><div class="bd">
      ${g.tips.length ? `<div class="note ${g.status === 'late' ? 'err' : 'warn'}">${g.tips.map((x) => esc(x.text)).join('<br>')}</div>` : '<div class="note ok">План выполняется, менять ничего не нужно.</div>'}
      <div class="simweeks">${g.weeks.map((w) => `<div class="${w.kind === 'holiday' ? 'h' : w.dual ? 'd' : w.practice ? 'p' : ''}" title="${esc(weekLabel(w.weekId))}"><small>${fmtDM(w.weekId)}</small><b>${w.kind === 'holiday' ? 'кан.' : w.room || w.pairs ? w.pairs : w.train ? '' : '—'}</b><small>${[w.train ? `О${w.train}` : '', w.practice ? `П${w.practice}` : '', w.dual ? `Д${w.dual}` : ''].filter(Boolean).join(' ') || '&nbsp;'}</small></div>`).join('')}</div>
      <p class="hint">Число — пар в неделю; О — дней П/О, П — дней П/П${g.dual ? ', Д — дней на предприятии' : ''}.</p>
      <table class="tlist"><thead><tr><th>Предмет</th><th>Ч/год</th><th>Прочитано</th><th>Поставим</th><th>Останется</th></tr></thead><tbody>${g.dual ? sec('Читают в лицее', g.subjects.filter((x) => !x.atWork)) + sec('На предприятии (дуальное)', g.subjects.filter((x) => x.atWork)) : sec('Предметы', g.subjects.filter((x) => x.kind !== 'practice' && x.kind !== 'training')) + sec('П/О', g.subjects.filter((x) => x.kind === 'training')) + sec('П/П (по графику)', g.subjects.filter((x) => x.kind === 'practice'))}</tbody></table>
    </div><div class="ft"><button class="btn" data-act="card-g" data-id="${g.groupId}">Карточка группы</button><button class="btn" data-act="pl-goto" data-v="graph" data-id="${g.groupId}">График этой группы</button><button class="btn primary" data-act="close">Закрыть</button></div>`, 'wide');
  }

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
  const GR = createGroupsUI(ctx, { P, groupsAll, rowsOf, yearOf, practiceOf, trainingOf, dualOf, saveGroups, stale });

  async function onAct(a, el) {
    const p = P(), v = el.dataset.v;
    if (await GR.onAct(a, el)) return true;
    switch (a) {
      case 'pl-tab': p.tab = v; p.err = null; render(); return true;
      case 'pl-goto': ctx.closeModal(); S.tab = 'plan'; p.tab = v; p.gf = ''; if (el.dataset.id) p.q = (S.dir.groups.find((g) => g.id === el.dataset.id) || {}).code || ''; render(); return true;
      case 'pl-run': {
        const d = $('#wf-days').value;
        p.what = { maxPairs: +$('#wf-max').value || null, workDays: d ? Array.from({ length: +d }, (_, i) => i) : null, loss: +$('#wf-loss').value || 0, reserveWeeks: $('#wf-res').value };
        const r = await act(() => busy('Считаю недели до конца года…', () => api.simulate(S.weekId, p.what))); if (r) { p.sim = r; render(); } return true;
      }
      case 'pl-reset': p.sim = null; p.what = {}; render(); return true;
      case 'pl-apply': {
        const w = p.what, patch = {};
        if (w.maxPairs) { patch.maxPairsPerDay = w.maxPairs; if (S.settings.minPairsPerDay > w.maxPairs) patch.minPairsPerDay = w.maxPairs; }
        if (w.workDays) { patch.workDays = w.workDays; patch.workDaysByCourse = {}; }
        if (w.reserveWeeks !== '' && w.reserveWeeks != null) patch.reserveWeeks = +w.reserveWeeks;
        if (await act(() => api.saveSettings(patch), 'Настройки применены')) { p.what = {}; await after(); } return true;
      }
      case 'pl-g': openGroup(el.dataset.id); return true;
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
