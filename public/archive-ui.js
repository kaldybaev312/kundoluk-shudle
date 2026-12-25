// Вкладка «Архив и отчёты»: как реально прошли занятия, исправления, прочитанные часы, отчёты преподавателей.
import { DAYS, DAYS_SHORT, weekLabel, addDays, fmtDM, isoDate, mondayOf, parseIso, hueOf } from '../lib/util.js';
import { KD, kdApi } from './kundoluk.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '');
const MON = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const SRC = { paper: 'бумага', kundoluk: 'Kundoluk', manual: 'правки' };

export function createArchiveUI(ctx) {
  const { S, api, $, $$, toast, act, busy, openModal, closeModal, download, render, plural } = ctx;
  const A = () => (S.ar = S.ar || { tab: 'groups', filter: {}, rep: {}, view: 'grid' });
  const G = () => new Map(S.dir.groups.map((g) => [g.id, g]));
  const T = () => new Map(S.dir.teachers.map((t) => [t.id, t]));
  const tOpts = (sel, withEmpty = true) => (withEmpty ? '<option value="">— не указан —</option>' : '') + [...S.dir.teachers].sort((a, b) => a.short.localeCompare(b.short, 'ru')).map((t) => `<option value="${t.id}" ${sel === t.id ? 'selected' : ''}>${esc(t.short)}${t.full && t.full !== t.short ? ' — ' + esc(t.full) : ''}</option>`).join('');
  const gOpts = (sel) => [...S.dir.groups].sort((a, b) => a.code.localeCompare(b.code, 'ru', { numeric: true })).map((g) => `<option value="${g.id}" ${sel === g.id ? 'selected' : ''}>${esc(g.code)}</option>`).join('');
  const rowsOf = (gid) => ((S.load && S.load.rows) || []).filter((r) => r.groupId === gid);

  async function load(force) {
    const a = A();
    // после загрузки/правок всё, что посчитано по архиву, считаем заново
    if (force) { a.groups = null; a.grp = null; a.un = null; a.clashes = null; a.sug = null; a.rep.sum = null; a.rep.one = null; }
    if (!a.list || force) a.list = await api.archive();
    if (a.tab === 'week' && a.weekId && (!a.week || a.week.weekId !== a.weekId || force)) a.week = await api.archiveWeek(a.weekId);
    if (a.tab === 'fix' && (!a.un || force)) { a.un = await api.archiveUnmatched(); a.clashes = await api.archiveClashes(); a.clashN = a.clashes.filter((x) => x.kind === 'clash').length; }
    if (a.tab === 'groups') {
      if (!a.groups || force) a.groups = await api.archiveGroups();
      if (!a.gid && a.groups.length) a.gid = a.groups[0].id;
      if (a.gid && (!a.grp || a.grp.group.id !== a.gid || force)) a.grp = await api.archiveGroup(a.gid);
      if (a.grp && (!a.weekId || !a.list.weeks.some((w) => w.weekId === a.weekId))) a.weekId = (a.grp.weekHours.find((w) => w.hours) || a.grp.weekHours[0] || {}).weekId;
      if (a.weekId && (!a.week || a.week.weekId !== a.weekId || force)) a.week = await api.archiveWeek(a.weekId);
    }
    if (a.tab === 'suggest' && (!a.sug || force)) a.sug = await api.archiveSuggest();
    if (force && a.gm) a.gm.data = null;
    if (a.tab === 'gmonth') {
      a.gm = a.gm || { unit: 'lessons', id: '', from: a.list.period ? a.list.period[0] : '', to: isoDate(new Date()) };
      if (!a.gm.data) a.gm.data = await api.reportGroups(a.gm.from, a.gm.to);
    }
    if (a.tab === 'report') {
      if (!a.rep.from && a.list.period) { a.rep.from = a.list.period[0]; a.rep.to = a.list.period[1]; }
      if (!a.rep.sum || force) a.rep.sum = await api.reportTeachers(a.rep.from, a.rep.to);
      if (a.rep.id && (!a.rep.one || a.rep.one.teacher.id !== a.rep.id || force)) a.rep.one = await api.reportTeacher(a.rep.id, a.rep.from, a.rep.to);
    }
    if (!S.load) S.load = await api.loadReport(S.weekId).catch(() => null);
  }

  function renderArchive() {
    const a = A();
    if (!a.list) { load().then(render); return '<div class="empty-state"><span class="spinner"></span></div>'; }
    const L = a.list, t = L.total;
    const tabs = [['groups', 'По группам'], ['weeks', 'Недели'], ['week', a.weekId ? 'Неделя ' + weekLabel(a.weekId) : 'Неделя'], ['fix', `Ошибки и сопоставление${a.clashN != null ? ` <span class="badge warn">${a.clashN}</span>` : ''}`], ['suggest', 'Исправления и подсказки'], ['report', 'Отчёты преподавателей'], ['gmonth', 'Уроки групп по месяцам']];
    let h = `<div class="card ar-head"><div class="bd">
      <div class="ar-kpis"><div><b>${L.weeks.length}</b><span>недель</span></div><div><b>${t.lessons}</b><span>занятий у групп</span></div><div><b>${t.hours}</b><span>часов у групп</span></div><div title="Совместное занятие нескольких групп преподавателю засчитывается один раз"><b>${t.teacherHours}</b><span>часов у преподавателей</span></div>
      <div class="${t.noTeacher ? 'warn' : ''}"><b>${t.noTeacher}</b><span>без преподавателя</span></div><div class="${t.noRow ? 'warn' : ''}"><b>${t.noRow}</b><span>не связано с нагрузкой</span></div></div>
      <div class="ar-actions">
        <label class="btn primary">⬆ Загрузить файл (JSON или Excel)<input type="file" id="ar-file" accept=".json,.xlsx,.xls" hidden></label>
        <button class="btn" data-act="ar-kd">⇩ Из Kundoluk по неделям…</button>
        <button class="btn" data-act="ar-fill">📋 Заполнить анкеты по архиву…</button>
        <label class="check"><input type="checkbox" data-act="ar-taught" ${L.asTaught ? 'checked' : ''}> Прочитанные часы — по архиву</label>
      </div>
      <p class="hint" style="margin:6px 0 0">${L.period ? `Период: ${dmy(L.period[0])} – ${dmy(L.period[1])}. ` : ''}Архив — как занятия прошли на самом деле (бумажное расписание, правки). ${L.asTaught ? `<b>Прочитанные часы</b> считаются по архиву до ${L.weeks.length ? dmy(addDays(L.weeks[L.weeks.length - 1].weekId, 5)) : '—'}, дальше — по опубликованным неделям. Ручная отметка «прочитано» новее архива важнее.` : 'Прочитанные часы по архиву сейчас не считаются.'}</p>
    </div></div>
    <div class="seg sub2">${tabs.map(([k, n]) => `<button class="${a.tab === k ? 'on' : ''}" data-act="ar-tab" data-v="${k}" ${k === 'week' && !a.weekId ? 'disabled' : ''}>${n}</button>`).join('')}</div>`;
    if (!L.weeks.length && a.tab !== 'report' && a.tab !== 'gmonth') return h + `<div class="empty-state"><h2>Архив пуст</h2><p>Загрузите файл бумажного расписания (<code>raspisanie.json</code> или Excel с листом «Все занятия») или загрузите недели из Kundoluk.</p></div>`;
    if (a.tab === 'groups') h += a.groups ? renderGroups() : '<div class="empty-state"><span class="spinner"></span></div>';
    else if (a.tab === 'weeks') h += renderWeeks();
    else if (a.tab === 'week') h += a.week ? renderWeek() : '<div class="empty-state"><span class="spinner"></span></div>';
    else if (a.tab === 'fix') h += a.un ? renderFix() : '<div class="empty-state"><span class="spinner"></span></div>';
    else if (a.tab === 'suggest') h += a.sug ? renderSuggest() : '<div class="empty-state"><span class="spinner"></span></div>';
    else if (a.tab === 'gmonth') h += a.gm && a.gm.data ? renderGroupReport() : '<div class="empty-state"><span class="spinner"></span></div>';
    else if (a.tab === 'report') h += a.rep.sum ? renderReport() : '<div class="empty-state"><span class="spinner"></span></div>';
    return h;
  }


  // ---------- по группам: неделя группы крупно, предметы против нагрузки, проблемы ----------
  function renderGroups() {
    const a = A(), q = (a.gq || '').toLowerCase();
    const list = a.groups.filter((g) => !q || g.code.toLowerCase().includes(q));
    let sec = '';
    let h = `<div class="ar-rep"><div class="card ar-list"><div class="bd" style="padding:8px"><input class="inp" type="search" placeholder="Поиск группы" data-act="ar-gq" value="${esc(a.gq || '')}"></div><table class="tlist hover"><tbody>`;
    for (const g of list) {
      if (g.section !== sec) { sec = g.section; h += `<tr class="ar-day"><td colspan="3">${esc(sec)}</td></tr>`; }
      h += `<tr class="${a.gid === g.id ? 'sel' : ''}" data-act="ar-g" data-id="${g.id}" style="cursor:pointer"><td><b>${esc(g.code)}</b></td><td>${g.hours} ч</td><td>${g.bad ? `<span class="badge warn" title="Занятий с ошибками">${g.bad}</span>` : ''}</td></tr>`;
    }
    h += `</tbody></table></div><div class="ar-detail">${a.grp ? renderGroupOne() : ''}</div></div>`;
    const raw = a.groups.filter((g) => g.raw);
    if (raw.length) h = `<div class="note warn" style="margin-bottom:10px"><b>${raw.length} из ${a.groups.length} групп архива нет в справочнике</b>, поэтому у занятий нет преподавателя и связи с нагрузкой, а часы не засчитываются. Загрузите группы, преподавателей и нагрузку из Kundoluk (кнопка «Kundoluk» вверху → «Загрузить из Kundoluk» или Справочники → Kundoluk и данные) — архив пересвяжется сам. Если группа в Kundoluk называется иначе — сопоставьте её во вкладке «Ошибки и сопоставление». <button class="btn sm" data-act="ar-rematch">⟳ Пересвязать сейчас</button></div>` + h;
    return h;
  }
  function renderGroupOne() {
    const a = A(), G0 = a.grp, g = G0.group, tm = T();
    const rowsById = new Map(((S.load && S.load.rows) || []).map((r) => [r.id, r]));
    const w = a.week && a.week.weekId === a.weekId ? a.week : null;
    const ls = w ? w.lessons.filter((l) => (String(g.id).startsWith('raw:') ? !l.groupId && l.group === g.code : l.groupId === g.id)) : [];
    const maxP = Math.max(4, ...ls.map((l) => l.pair || 0));
    const PK = { window: ['окно', 'warn'], late: ['не с 1-й пары', 'info'], double: ['два занятия сразу', 'err'], teacher: ['накладка', 'err'], stream: ['поток?', 'info'], noTeacher: ['нет преподавателя', 'warn'] };
    const probW = G0.problems.filter((p) => w && p.date >= w.weekId && p.date <= addDays(w.weekId, 6));
    const card = (l) => {
      const main = l.jointOf ? w.lessons.find((x) => x.id === l.jointOf) || l : l;
      const r = rowsById.get(l.loadRowId);
      const name = r ? r.subject : (l.subjectPaper || l.subjectFull || l.subject);
      const tn = l.teacherIds.length ? l.teacherIds.map((x) => (tm.get(x) || {}).short).join(', ') : '⚠ ' + (l.teacher || 'нет');
      const jt = l.jointOf ? main.group : (w.lessons.find((x) => x.jointOf === l.id) || {}).group;
      return `<div class="al big ${l.cancelled ? 'cx' : ''} ${!l.teacherIds.length || !l.loadRowId ? 'bad' : ''}" draggable="true" data-act="ar-edit" data-id="${main.id}" data-gid="${l.groupId}" style="--h:${hueOf(name)}" title="${esc(l.subjectFull || l.subject)}"><b>${esc(name)}</b><span>${esc(tn)}</span>${jt ? `<i>+ ${esc(jt)}</i>` : ''}${l.loadRowId ? '' : '<em>нет в нагрузке</em>'}</div>`;
    };
    let h = `<div class="card"><div class="hd"><h3>${esc(g.code)}</h3><span class="hint">${esc(g.name)}${g.bellName ? ' · ' + esc(g.bellName) : ''}</span><div class="spacer"></div><button class="btn sm" data-act="ar-to-draft">➜ Неделю в черновик…</button></div><div class="bd">
      <div class="ar-kpis"><div><b>${G0.totals.hours}</b><span>часов за период</span></div><div><b>${G0.totals.lessons}</b><span>занятий</span></div><div class="${G0.problems.some((p) => PK[p.kind][1] === 'err') ? 'warn' : ''}"><b>${G0.problems.filter((p) => p.kind !== 'stream' && p.kind !== 'late').length}</b><span>замечаний</span></div></div>
      <div class="wk-strip">${G0.weekHours.map((x) => `<button class="${x.weekId === a.weekId ? 'on' : ''} ${x.pp ? 'pp' : ''}" data-act="ar-gw" data-v="${x.weekId}" title="${esc(weekLabel(x.weekId))}${x.pp ? ' · есть П/П' : ''}"><small>${fmtDM(x.weekId)}</small><b>${x.hours}</b></button>`).join('')}</div></div></div>`;
    if (w) {
      h += `<div class="ar-bar" style="margin-top:12px"><b>${esc(weekLabel(w.weekId))}</b><span class="hint">клик — правка, пустая клетка — новое занятие, перетаскивание — перенос</span></div>
        <div class="ar-grid-wrap"><table class="ar-grid one"><thead><tr><th class="c1">№</th>${[0, 1, 2, 3, 4, 5].map((d) => { const dt = addDays(w.weekId, d); const n = ls.filter((l) => l.date === dt && !l.cancelled).reduce((s0, l) => s0 + l.hours, 0); return `<th>${DAYS[d]} <span class="muted">${fmtDM(dt)}</span><div class="dcnt">${n ? n + ' ч' : 'нет занятий'}</div></th>`; }).join('')}</tr></thead><tbody>`;
      const span = new Set();
      for (let p = 1; p <= maxP; p++) {
        h += `<tr><th class="c1">${p}${g.slots[p - 1] ? `<small>${g.slots[p - 1]}</small>` : ''}</th>`;
        for (let d = 0; d < 6; d++) {
          const dt = addDays(w.weekId, d);
          if (span.has(d)) continue;
          const whole = ls.filter((l) => l.date === dt && l.hours >= 6);
          if (whole.length && p === 1) { span.add(d); h += `<td class="ac whole" rowspan="${maxP}" data-g="${g.id}" data-date="${dt}" data-p="1">${whole.map(card).join('')}</td>`; continue; }
          const c = ls.filter((l) => l.date === dt && l.pair === p && l.hours < 6);
          const pr = ls.filter((l) => l.date === dt && l.hours < 6).map((l) => l.pair);
          const hole = !c.length && pr.length && p > Math.min(...pr) && p < Math.max(...pr);
          h += `<td class="ac ${hole ? 'hole' : ''}" data-g="${g.id}" data-date="${dt}" data-p="${p}">${c.map(card).join('')}${c.length ? '' : `${hole ? '<span class="mk">окно</span>' : ''}<button class="add" data-act="ar-add-at" title="Добавить">+</button>`}</td>`;
        }
        h += '</tr>';
      }
      h += '</tbody></table></div>';
      if (probW.length) h += `<div class="card" style="margin-top:10px"><div class="bd">${probW.map((p) => `<div class="prob"><span class="badge ${PK[p.kind][1]}">${PK[p.kind][0]}</span> <b>${DAYS_SHORT[(parseIso(p.date).getDay() + 6) % 7]} ${fmtDM(p.date)}</b> ${esc(p.text)}</div>`).join('')}</div></div>`;
    }
    // предметы ↔ нагрузка
    h += `<div class="card" style="margin-top:12px"><div class="hd"><h3>Предметы: нагрузка и как прошло по бумаге</h3></div><table class="tlist"><thead><tr><th>Предмет</th><th>В год</th><th>Прочитано</th><th></th><th>В нагрузке</th><th>Вёл по бумаге</th><th>Период</th></tr></thead><tbody>
      ${G0.subjects.map((r) => { const pct = r.hoursYear ? Math.round((100 * r.hours) / r.hoursYear) : 0; return `<tr class="${!r.hours ? 'muted' : ''}"><td><b>${esc(r.subject)}</b>${r.subgroup ? ` <span class="muted">(${r.subgroup} п/г)</span>` : ''}${r.subjectFull !== r.subject ? `<div class="hint">${esc(r.subjectFull)}</div>` : ''}</td><td>${r.hoursYear}</td><td><b>${r.hours}</b></td>
        <td style="min-width:90px"><div class="pbar"><i style="width:${Math.min(100, pct)}%"></i></div><small class="muted">${pct}%</small></td><td>${esc(r.loadTeachers.join(', ') || 'вакансия')}</td>
        <td class="${r.teacherMismatch ? 'st-over' : ''}">${r.actualTeachers.map((x) => `${esc(x.name)} <span class="muted">${x.hours} ч</span>`).join(', ') || '—'}${r.teacherMismatch ? ' ⚠' : ''}</td><td class="hint nowrap">${r.first ? `${fmtDM(r.first)} – ${fmtDM(r.last)}` : ''}</td></tr>`; }).join('') || '<tr><td colspan="7" class="muted">Нагрузки у группы нет — загрузите нагрузку из Kundoluk</td></tr>'}
      </tbody></table>${G0.extra.length ? `<div class="bd"><div class="note warn"><b>По бумаге есть, а в нагрузке нет</b> (часы не засчитываются в «прочитано»): ${G0.extra.map((x) => `${esc(x.subject)} — ${x.hours} ч (${esc(x.teachers.join(', '))})`).join('; ')}. Свяжите со строкой нагрузки во вкладке «Ошибки и сопоставление».</div></div>` : ''}</div>`;
    return h;
  }

  function renderWeeks() {
    const L = A().list;
    return `<div class="card"><div class="hd"><h3>Недели архива</h3><div class="spacer"></div><button class="btn sm danger" data-act="ar-del-sel">Удалить отмеченные</button></div>
      <table class="tlist hover"><thead><tr><th></th><th>Неделя</th><th>Источник</th><th>Занятий</th><th>Часов</th><th>Без преподавателя</th><th>Не связано с нагрузкой</th><th></th></tr></thead><tbody>
      ${L.weeks.map((w) => `<tr><td><input type="checkbox" data-arsel="${w.weekId}"></td><td><a href="#" data-act="ar-open" data-v="${w.weekId}"><b>${esc(weekLabel(w.weekId))}</b></a></td>
        <td>${(w.src || []).map((s) => `<span class="badge">${SRC[s] || s}</span>`).join(' ')}${w.edited ? ' <span class="badge acc">исправлено</span>' : ''}</td>
        <td>${w.lessons}</td><td>${w.hours}</td><td class="${w.noTeacher ? 'st-under' : ''}">${w.noTeacher || '—'}</td><td class="${w.noRow ? 'st-under' : ''}">${w.noRow || '—'}</td>
        <td><button class="btn sm" data-act="ar-open" data-v="${w.weekId}">Открыть</button></td></tr>`).join('')}</tbody></table></div>`;
  }

  function weekBar() {
    const a = A(), w = a.week, f = a.filter;
    const ws = a.list.weeks.map((x) => x.weekId), i = ws.indexOf(w.weekId);
    const secs = [...new Set(S.dir.groups.map((g) => g.section || 'Прочие группы'))];
    return `<div class="ar-bar"><button class="btn" data-act="ar-open" data-v="${ws[i - 1] || ''}" ${i > 0 ? '' : 'disabled'}>‹</button><b class="ar-wk">${esc(weekLabel(w.weekId))}</b><button class="btn" data-act="ar-open" data-v="${ws[i + 1] || ''}" ${i >= 0 && i < ws.length - 1 ? '' : 'disabled'}>›</button>
      <div class="seg"><button class="${a.view === 'grid' ? 'on' : ''}" data-act="ar-view" data-v="grid">▦ Сетка</button><button class="${a.view === 'list' ? 'on' : ''}" data-act="ar-view" data-v="list">☰ Список</button></div>
      ${a.view === 'grid' ? `<select class="inp" data-act="ar-f" data-k="section"><option value="">Все разделы</option>${secs.map((x) => `<option ${f.section === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>` : `<select class="inp" data-act="ar-f" data-k="group"><option value="">Все группы</option>${gOpts(f.group)}</select>`}
      <select class="inp" data-act="ar-f" data-k="teacher"><option value="">${a.view === 'grid' ? 'Выделить преподавателя…' : 'Все преподаватели'}</option>${tOpts(f.teacher, false)}</select>
      ${a.view === 'list' ? `<label class="check"><input type="checkbox" data-act="ar-f" data-k="bad" ${f.bad ? 'checked' : ''}> только с ошибками</label>` : ''}<div class="spacer"></div>
      <button class="btn sm" data-act="ar-to-draft">➜ В черновик недели…</button><button class="btn primary sm" data-act="ar-add">+ Занятие</button></div>`;
  }

  // сетка как на бумаге: столбцы — группы, строки — дни и пары; перетаскивание — перенос
  function renderGrid() {
    const a = A(), w = a.week, f = a.filter, gm = G(), tm = T();
    const rowsById = new Map(((S.load && S.load.rows) || []).map((r) => [r.id, r]));
    let groups = S.dir.groups.filter((g) => w.lessons.some((l) => l.groupId === g.id) || (!g.inactive && (!f.section || (g.section || 'Прочие группы') === f.section)));
    if (f.section) groups = groups.filter((g) => (g.section || 'Прочие группы') === f.section);
    groups.sort((x, y) => (x.sectionOrder ?? 99) - (y.sectionOrder ?? 99) || x.code.localeCompare(y.code, 'ru', { numeric: true }));
    const maxP = Math.max(4, ...w.lessons.map((l) => l.pair || 0));
    const cell = new Map();
    for (const l of w.lessons) { const k = l.groupId + '|' + l.date + '|' + (l.hours >= 6 ? 'D' : l.pair); if (!cell.has(k)) cell.set(k, []); cell.get(k).push(l); }
    const hl = f.teacher;
    const tHours = hl ? w.lessons.filter((l) => !l.jointOf && !l.cancelled && l.teacherIds.includes(hl)).reduce((s0, l) => s0 + l.hours, 0) : 0;
    const card = (l) => {
      const main = l.jointOf ? w.lessons.find((x) => x.id === l.jointOf) || l : l;
      const r = rowsById.get(l.loadRowId);
      const name = r ? r.subject : (l.subjectPaper || l.subjectFull || l.subject);
      const bad = !l.teacherIds.length || !l.loadRowId;
      const dim = hl && !l.teacherIds.includes(hl);
      const tn = l.teacherIds.length ? l.teacherIds.map((x) => (tm.get(x) || {}).short).join(', ') : '⚠ ' + (l.teacher || 'нет');
      return `<div class="al ${l.cancelled ? 'cx' : ''} ${bad ? 'bad' : ''} ${dim ? 'dim' : ''} ${hl && !dim ? 'hl' : ''}" draggable="true" data-act="ar-edit" data-id="${main.id}" data-gid="${l.groupId}" style="--h:${hueOf(name)}" title="${esc((l.subjectFull || l.subject) + ' — ' + (l.teacherIds.length ? tn : 'преподаватель не найден: ' + l.teacher) + (l.loadRowId ? '' : ' · не связано с нагрузкой') + (l.jointWith || main !== l ? ' · совместно' : ''))}"><b>${esc(name)}</b><span>${esc(tn)}</span>${l.jointOf || l.jointWith ? '<i>совм.</i>' : ''}</div>`;
    };
    let h = hl ? `<div class="note" style="margin-bottom:8px">${esc((tm.get(hl) || {}).short || '')}: ${tHours} ч на этой неделе</div>` : '';
    h += `<div class="ar-grid-wrap"><table class="ar-grid"><thead><tr><th class="c0">День</th><th class="c1">№</th>${groups.map((g) => `<th title="${esc(g.name || g.program || '')}">${esc(g.code)}</th>`).join('')}</tr></thead><tbody>`;
    for (let day = 0; day < 6; day++) {
      const date = addDays(w.weekId, day);
      const span = new Set();
      for (let p = 1; p <= maxP; p++) {
        h += `<tr class="${p === 1 ? 'd0' : ''}">${p === 1 ? `<th class="c0" rowspan="${maxP}"><b>${DAYS[day]}</b><small>${fmtDM(date)}</small></th>` : ''}<th class="c1">${p}</th>`;
        for (const g of groups) {
          if (span.has(g.id)) continue;
          const whole = cell.get(g.id + '|' + date + '|D');
          if (whole && p === 1) { span.add(g.id); h += `<td class="ac whole" rowspan="${maxP}" data-g="${g.id}" data-date="${date}" data-p="1">${whole.map(card).join('')}</td>`; continue; }
          const ls = cell.get(g.id + '|' + date + '|' + p) || [];
          h += `<td class="ac" data-g="${g.id}" data-date="${date}" data-p="${p}">${ls.map(card).join('')}${ls.length ? '' : '<button class="add" data-act="ar-add-at" title="Добавить">+</button>'}</td>`;
        }
        h += '</tr>';
      }
    }
    return h + '</tbody></table></div>';
  }

  function renderWeek() {
    const a = A();
    return weekBar() + (a.view === 'grid' ? renderGrid() : renderList());
  }
  function renderList() {
    const a = A(), w = a.week, f = a.filter, gm = G(), tm = T();
    let ls = w.lessons.filter((l) => !l.jointOf);
    if (f.group) ls = ls.filter((l) => l.groupId === f.group || w.lessons.some((x) => x.jointOf === l.id && x.groupId === f.group));
    if (f.teacher) ls = ls.filter((l) => (f.teacher.startsWith('raw:') ? !l.teacherIds.length && l.teacher === f.teacher.slice(4) : l.teacherIds.includes(f.teacher)));
    if (f.bad) ls = ls.filter((l) => !l.teacherIds.length || !l.loadRowId || !l.groupId);
    const byDate = new Map();
    for (const l of ls) { if (!byDate.has(l.date)) byDate.set(l.date, []); byDate.get(l.date).push(l); }
    if (!ls.length) return '<div class="empty-state"><p>Нет занятий по фильтру</p></div>';
    let h = '<div class="card"><table class="tlist hover ar-table"><thead><tr><th>Пара</th><th>Группа</th><th>Предмет</th><th>Преподаватель</th><th>Часы</th><th>Примечание</th><th></th></tr></thead><tbody>';
    for (const [d, list] of [...byDate].sort()) {
      h += `<tr class="ar-day"><td colspan="7">${DAYS_SHORT[(parseIso(d).getDay() + 6) % 7]}, ${dmy(d)} <span class="muted">· ${plural(list.length, 'занятие', 'занятия', 'занятий')}</span> <button class="btn sm ghost" data-act="ar-add" data-date="${d}">+ занятие</button></td></tr>`;
      for (const l of list.sort((x, y) => String((gm.get(x.groupId) || {}).code || x.group).localeCompare(String((gm.get(y.groupId) || {}).code || y.group), 'ru', { numeric: true }) || x.pair - y.pair)) {
        const joint = w.lessons.find((x) => x.jointOf === l.id);
        const tn = l.teacherIds.length ? l.teacherIds.map((x) => (tm.get(x) || {}).short).join(', ') : `<span class="st-over" title="Не найден в справочнике">⚠ ${esc(l.teacher || 'не указан')}</span>`;
        h += `<tr class="${l.cancelled ? 'muted' : ''}" data-act="ar-edit" data-id="${l.id}" style="cursor:pointer"><td>${l.pair || ''}</td><td><b>${esc((gm.get(l.groupId) || {}).code || l.group)}</b>${joint ? ` <span class="muted">+ ${esc((gm.get(joint.groupId) || {}).code || joint.group)}</span>` : ''}</td>
          <td>${esc(l.subjectFull || l.subject)}${l.loadRowId ? '' : ' <span class="badge warn" title="Не связано со строкой нагрузки — часы не засчитаются">нет в нагрузке</span>'}${l.subjectPaper && l.subjectPaper !== l.subjectFull ? ` <span class="muted">(${esc(l.subjectPaper)})</span>` : ''}</td>
          <td>${tn}</td><td>${l.cancelled ? '<s>' + l.hours + '</s>' : l.hours}</td><td class="hint">${esc([l.cancelled ? 'не проведено' : '', l.note, l.edited ? 'исправлено' : ''].filter(Boolean).join(' · '))}</td><td><button class="btn sm ghost" data-act="ar-edit" data-id="${l.id}">✎</button></td></tr>`;
      }
    }
    return h + '</tbody></table></div>';
  }

  function openEdit(id, date, preset = {}) {
    const a = A(), w = a.week;
    const l = id ? w.lessons.find((x) => x.id === id) : { id: '', date: date || w.weekId, pair: preset.pair || 1, groupId: preset.groupId || a.filter.group || '', teacherIds: a.filter.teacher && !a.filter.teacher.startsWith('raw:') ? [a.filter.teacher] : [], hours: 2, loadRowId: '', subject: '' };
    const days = [0, 1, 2, 3, 4, 5].map((i) => addDays(w.weekId, i));
    const rows = rowsOf(l.groupId);
    openModal(`<div class="hd"><h3>${id ? 'Занятие архива' : 'Новое занятие'}</h3></div><div class="bd" id="ar-ed">
      <div class="row3"><div class="field"><label>Дата</label><select class="inp" name="date">${days.map((d) => `<option value="${d}" ${d === l.date ? 'selected' : ''}>${DAYS_SHORT[(parseIso(d).getDay() + 6) % 7]} ${fmtDM(d)}</option>`).join('')}</select></div>
        <div class="field"><label>Пара (по счёту)</label><input class="inp" type="number" min="0" max="8" name="pair" value="${l.pair || ''}"></div>
        <div class="field"><label>Часы</label><select class="inp" name="hours">${[1, 2, 4, 6, 7].map((n) => `<option ${+l.hours === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div></div>
      <div class="field"><label>Группа</label><select class="inp" name="groupId" data-act="ar-ed-g"><option value="">—</option>${gOpts(l.groupId)}</select>${!l.groupId && l.group ? `<div class="hint">В файле: «${esc(l.group)}»</div>` : ''}</div>
      <div class="field"><label>Предмет (строка нагрузки)</label><select class="inp" name="loadRowId"><option value="">— не связано с нагрузкой —</option>${rows.map((r) => `<option value="${r.id}" ${r.id === l.loadRowId ? 'selected' : ''}>${esc(r.subjectFull || r.subject)}${r.subgroup ? ` (${r.subgroup} п/г)` : ''} · ${esc((r.teacherIds || []).map((x) => (T().get(x) || {}).short).join(', ') || 'вакансия')}</option>`).join('')}</select>
        ${l.subjectFull ? `<div class="hint">В файле: «${esc(l.subjectFull)}»${l.subjectPaper && l.subjectPaper !== l.subjectFull ? `, на бумаге «${esc(l.subjectPaper)}»` : ''}</div>` : ''}<input class="inp" name="subject" placeholder="или название, если строки нет" value="${esc(l.loadRowId ? '' : l.subjectFull || l.subject || '')}" style="margin-top:4px"></div>
      <div class="field"><label>Преподаватель</label><select class="inp" name="teacher">${tOpts(l.teacherIds[0])}</select>${!l.teacherIds.length && l.teacher ? `<div class="hint">В файле: «${esc(l.teacher)}» — не найден. Чтобы исправить сразу во всех неделях, используйте «Сопоставить».</div>` : ''}</div>
      <label class="check"><input type="checkbox" name="cancelled" ${l.cancelled ? 'checked' : ''}> Не проведено (часы не засчитываются)</label>
    </div><div class="ft">${id ? `<button class="btn danger" data-act="ar-ed-del" data-id="${id}">Удалить</button>` : ''}<div class="spacer"></div><button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="ar-ed-save" data-id="${id}">Сохранить</button></div>`);
  }

  function renderFix() {
    const u = A().un, gm = G(), cl = A().clashes || [];
    let h = '';
    const real = cl.filter((x) => x.kind === 'clash'), str = cl.filter((x) => x.kind === 'stream');
    h += `<div class="card"><div class="hd"><h3>Накладки: преподаватель в одну пару в разных группах</h3></div><div class="bd">
      ${real.length ? `<p class="hint" style="margin-top:0"><b>${real.length}</b> — одно время по звонкам групп (1 и 2 смена учтены), но разные предметы или разные пары. Обычно это ошибка на бумаге — откройте группу и исправьте пару, группу или преподавателя. Если это действительно одно занятие для нескольких групп — «совместное».</p>
      <table class="tlist"><thead><tr><th>Дата</th><th>Время</th><th>Преподаватель</th><th>Группы и предметы</th><th></th></tr></thead><tbody>${real.slice(0, 200).map((x) => `<tr><td class="nowrap">${DAYS_SHORT[(parseIso(x.date).getDay() + 6) % 7]} ${fmtDM(x.date)}</td><td class="nowrap">${x.groups.map((gg, i) => `${x.pairs[i]}-я ${x.times[i] ? '(' + x.times[i] + ')' : ''}`).join(' / ')}</td><td>${esc(x.teacher)}</td><td>${x.groups.map((gg, i) => `<b>${esc(gg)}</b>`).join(', ')} <span class="muted">— ${esc(x.subjects.join(' / '))}</span></td><td class="nowrap">${x.groupIds.map((id, i) => `<button class="btn sm ghost" data-act="ar-goto-g" data-id="${id}" data-v="${x.weekId}" title="Открыть неделю группы">${esc(x.groups[i])} →</button>`).join('')}<button class="btn sm ghost" data-act="ar-joint-one" data-v="${x.weekId}" data-ids="${x.ids.join(',')}" title="Это одно занятие для нескольких групп">совместное</button></td></tr>`).join('')}</tbody></table>${real.length > 200 ? '<p class="hint">Показаны первые 200.</p>' : ''}` : '<div class="note ok">Накладок с разными предметами нет.</div>'}
      ${str.length ? `<div class="note" style="margin-top:10px"><b>${str.length}</b> раз один преподаватель ведёт <b>один и тот же предмет</b> в одну пару у нескольких групп — похоже на поток (группы сидят вместе). Если так и есть — отметьте их совместными: преподавателю часы засчитаются один раз, а не за каждую группу, и это перестанет считаться накладкой. <button class="btn sm primary" data-act="ar-joint-all">Считать все такие совместными</button></div>` : ''}
    </div></div><div style="height:12px"></div>`;
    if (u.groups.length) h += `<div class="card"><div class="hd"><h3>Группы не найдены в справочнике (${u.groups.length})</h3></div><div class="bd">
      <p class="hint" style="margin-top:0">${S.dir.groups.length ? 'Выберите, какая это группа в справочнике — запомнится для всех недель.' : 'В справочнике пока нет групп — загрузите их из Kundoluk, архив пересвяжется сам.'}</p>
      <table class="tlist"><thead><tr><th>Как записана</th><th>Занятий</th><th>Это</th><th></th></tr></thead><tbody>${u.groups.map((x, i) => `<tr><td><b>${esc(x.name)}</b></td><td>${x.count}</td><td>${S.dir.groups.length ? `<select class="inp" id="arm-g${i}"><option value="">—</option>${gOpts('')}</select>` : '—'}</td><td>${S.dir.groups.length ? `<button class="btn sm primary" data-act="ar-map-g" data-i="${i}">Сопоставить</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div><div style="height:12px"></div>`;
    h += `<div class="card"><div class="hd"><h3>Преподаватели не найдены в справочнике (${u.teachers.length})</h3></div><div class="bd">
      <p class="hint" style="margin-top:0">Выберите, кто это — соответствие запомнится и применится ко всем неделям архива (и к будущим загрузкам).</p>
      ${u.teachers.length ? `<table class="tlist"><thead><tr><th>Как записан</th><th>Занятий</th><th>Часов</th><th>Это</th><th></th></tr></thead><tbody>${u.teachers.map((x, i) => `<tr><td><b>${esc(x.name)}</b></td><td>${x.count}</td><td>${x.hours}</td><td><select class="inp" id="arm-t${i}">${tOpts('')}</select></td><td><button class="btn sm primary" data-act="ar-map-t" data-i="${i}">Сопоставить</button></td></tr>`).join('')}</tbody></table>` : '<div class="note ok">Все преподаватели найдены.</div>'}</div></div>`;
    h += `<div class="card" style="margin-top:12px"><div class="hd"><h3>Предметы не связаны с нагрузкой (${u.subjects.length})</h3><div class="spacer"></div><button class="btn sm" data-act="ar-rematch">⟳ Пересопоставить всё</button></div><div class="bd">
      <p class="hint" style="margin-top:0">Часы таких занятий не засчитываются в «прочитано». Укажите строку нагрузки группы. Если её нет — сначала добавьте предмет в нагрузку Kundoluk и загрузите нагрузку заново.</p>
      ${u.subjects.length ? `<table class="tlist"><thead><tr><th>Группа</th><th>Предмет в архиве</th><th>Часов</th><th>Строка нагрузки</th><th></th></tr></thead><tbody>${u.subjects.slice(0, 300).map((x, i) => { const rs = rowsOf(x.groupId); return `<tr><td>${esc(x.group)}</td><td>${esc(x.subject)}</td><td>${x.hours}</td><td>${rs.length ? `<select class="inp" id="arm-s${i}"><option value="">—</option>${rs.map((r) => `<option value="${r.id}">${esc(r.subjectFull || r.subject)}${r.subgroup ? ` (${r.subgroup} п/г)` : ''}</option>`).join('')}</select>` : '<span class="muted">у группы нет нагрузки</span>'}</td><td>${rs.length ? `<button class="btn sm primary" data-act="ar-map-s" data-i="${i}">Связать</button>` : ''}</td></tr>`; }).join('')}</tbody></table>${u.subjects.length > 300 ? `<p class="hint">Показаны первые 300.</p>` : ''}` : '<div class="note ok">Все предметы связаны с нагрузкой.</div>'}</div></div>`;
    h += `<div class="card" style="margin-top:12px"><div class="hd"><h3>Заменить преподавателя в архиве</h3></div><div class="bd">
      <p class="hint" style="margin-top:0">Если на бумаге указан не тот преподаватель: например, с октября предмет в группе вёл другой.</p>
      <div class="row3"><div class="field"><label>Кто записан</label><select class="inp" id="arr-from">${tOpts('', false)}${u.teachers.map((x) => `<option value="raw:${esc(x.name)}">⚠ ${esc(x.name)}</option>`).join('')}</select></div><div class="field"><label>Кем заменить</label><select class="inp" id="arr-to">${tOpts('', false)}</select></div><div class="field"><label>Только в группе</label><select class="inp" id="arr-g"><option value="">все группы</option>${gOpts('')}</select></div></div>
      <div class="row3"><div class="field"><label>С даты</label><input class="inp" type="date" id="arr-df"></div><div class="field"><label>По дату</label><input class="inp" type="date" id="arr-dt"></div><div class="field"><label>&nbsp;</label><button class="btn primary" data-act="ar-repl">Заменить</button></div></div></div></div>`;
    void gm;
    return h;
  }

  function renderSuggest() {
    const s = A().sug;
    const KIND = { subject: 'Предмет', over: 'Лишние часы', graph: 'График года', avail: 'Явка', vacancy: 'Вакансия', practice: 'График П/П', info: 'Проверить' };
    if (!s.items.length) return '<div class="note ok">Архив не подсказывает новых настроек — всё уже учтено.</div>';
    return `<div class="card"><div class="hd"><h3>Ошибки архива и настройки по нему (${s.items.length})</h3><div class="spacer"></div><button class="btn sm" data-act="ar-sug-all">Отметить все</button><button class="btn sm primary" data-act="ar-sug-apply">Применить отмеченные</button></div><div class="bd">
      <p class="hint" style="margin-top:0"><b>Ошибки уже отмечены</b> — достаточно нажать «Применить». Часы групп и преподавателей при этом не меняются, меняется только предмет занятия. Программа посмотрела ${plural(s.weeks, 'неделю', 'недели', 'недель')} архива: в какие дни преподаватели реально работают, кто вёл предметы-вакансии, когда у групп была П/П. Отметьте то, что верно, — остальное можно поправить вручную.</p>
      ${s.items.map((x) => `<label class="sug ${x.kind}"><input type="checkbox" data-sug="${esc(x.id)}" ${x.kind === 'info' ? 'disabled' : x.lessonIds || x.paint ? 'checked' : ''}><span class="badge">${KIND[x.kind] || x.kind}</span> ${esc(x.text)}</label>`).join('')}</div></div>`;
  }

  // ---------- отчёт по группам: месяц × предмет — сколько каких уроков было ----------
  function renderGroupReport() {
    const m = A().gm, R = m.data, ms = R.months, q = (m.q || '').toLowerCase();
    const list = R.groups.filter((g) => !q || g.code.toLowerCase().includes(q));
    const g = R.groups.find((x) => x.id === m.id);
    const mh = ms.map((x) => `<th class="num">${MON[+x.slice(5) - 1]}<small>${x.slice(0, 4)}</small></th>`).join('');
    const cell = (c) => (c && (c.lessons || c.cancelled) ? `<b>${m.unit === 'hours' ? c.hours : c.lessons}</b><small>${m.unit === 'hours' ? plural(c.lessons, 'занятие', 'занятия', 'занятий') : c.hours + ' ч'}</small>` : '<span class="muted">—</span>');
    let h = `<div class="ar-bar"><span>Период</span><input class="inp" type="date" data-act="ar-gm" data-k="from" value="${m.from || ''}"><span>–</span><input class="inp" type="date" data-act="ar-gm" data-k="to" value="${m.to || ''}">
      <div class="seg"><button class="${m.unit === 'hours' ? '' : 'on'}" data-act="ar-gm-unit" data-v="lessons">Занятия</button><button class="${m.unit === 'hours' ? 'on' : ''}" data-act="ar-gm-unit" data-v="hours">Часы</button></div><div class="spacer"></div>
      <button class="btn primary" data-act="ar-gm-xlsx">⬇ Excel: все группы</button></div>
      <div class="ar-rep"><div class="card ar-list"><div class="bd" style="padding:8px"><input class="inp" type="search" placeholder="Поиск группы" data-act="ar-gm-q" value="${esc(m.q || '')}"></div><table class="tlist hover"><tbody>
      <tr class="${g ? '' : 'sel'}" data-act="ar-gm-open" data-id="" style="cursor:pointer"><td><b>Все группы</b></td><td></td></tr>
      ${list.map((x) => `<tr class="${m.id === x.id ? 'sel' : ''}" data-act="ar-gm-open" data-id="${esc(x.id)}" style="cursor:pointer"><td>${esc(x.code)}</td><td>${x.hours} ч</td></tr>`).join('')}</tbody></table></div><div class="ar-detail">`;
    if (!R.groups.length) return h + '<div class="empty-state"><p>Нет занятий за период</p></div></div></div>';
    if (!g) {
      h += `<div class="card"><div class="hd"><h3>Все группы по месяцам</h3><span class="hint">клик по группе — какие уроки были</span></div><div class="gm-wrap"><table class="tlist hover gm"><thead><tr><th>Группа</th>${mh}<th class="num">Всего</th></tr></thead><tbody>
        ${list.map((x) => `<tr data-act="ar-gm-open" data-id="${esc(x.id)}" style="cursor:pointer"><td><b>${esc(x.code)}</b></td>${ms.map((k) => `<td class="num">${cell(x.total[k])}</td>`).join('')}<td class="num tot">${cell(x)}</td></tr>`).join('')}</tbody></table></div></div>`;
    } else {
      h += `<div class="card"><div class="hd"><h3>${esc(g.code)}</h3><span class="hint">${esc(g.name)}</span><div class="spacer"></div><button class="btn sm" data-act="ar-gm-xlsx" data-id="${esc(g.id)}">⬇ Excel</button><button class="btn sm ghost" data-act="ar-print">🖨 Печать</button></div><div class="gm-wrap"><table class="tlist gm"><thead><tr><th>Предмет</th>${mh}<th class="num">Всего</th><th>Преподаватели</th></tr></thead><tbody>
        ${g.subjects.map((x) => `<tr><td>${esc(x.subject)}${x.subgroup ? ` <span class="muted">(${x.subgroup} п/г)</span>` : ''}</td>${ms.map((k) => `<td class="num">${cell(x.months[k])}</td>`).join('')}<td class="num tot">${cell(x)}</td><td class="hint">${x.teachers.map((t) => esc(t.name) + (x.teachers.length > 1 ? ` ${t.hours} ч` : '')).join(', ')}${x.cancelled ? `<div class="st-over">не проведено: ${x.cancelled}</div>` : ''}</td></tr>`).join('')}
        <tr class="ar-day"><td>Всего</td>${ms.map((k) => `<td class="num">${cell(g.total[k])}</td>`).join('')}<td class="num tot">${cell(g)}</td><td></td></tr></tbody></table></div></div>`;
    }
    return h + '</div></div>';
  }

  function renderReport() {
    const r = A().rep;
    const sum = r.sum;
    const q = (r.q || '').toLowerCase();
    const list = sum.filter((x) => !q || x.short.toLowerCase().includes(q) || (x.full || '').toLowerCase().includes(q));
    let h = `<div class="ar-bar"><span>Период</span><input class="inp" type="date" data-act="ar-rep" data-k="from" value="${r.from || ''}"><span>–</span><input class="inp" type="date" data-act="ar-rep" data-k="to" value="${r.to || ''}">
      <input class="inp" type="search" placeholder="Поиск преподавателя" data-act="ar-rep-q" value="${esc(r.q || '')}" style="width:200px"><div class="spacer"></div>
      <button class="btn primary" data-act="ar-xlsx">⬇ Excel: все преподаватели</button></div>
      <div class="ar-rep"><div class="card ar-list"><table class="tlist hover"><thead><tr><th>Преподаватель</th><th>Часов</th><th>Занятий</th></tr></thead><tbody>
      ${list.map((x) => `<tr class="${r.id === x.teacherId ? 'sel' : ''}" data-act="ar-rep-open" data-id="${esc(x.teacherId)}" style="cursor:pointer"><td>${x.unmatched ? '⚠ ' : ''}${esc(x.short)}</td><td><b>${x.hours}</b></td><td>${x.lessons}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Нет занятий за период</td></tr>'}
      </tbody></table></div><div class="ar-detail">${r.one ? renderOne(r.one) : '<div class="empty-state"><p>Выберите преподавателя слева — покажу, что, когда и где он вёл.</p></div>'}</div></div>`;
    return h;
  }
  function renderOne(o) {
    let h = `<div class="card"><div class="hd"><h3>${esc(o.teacher.full || o.teacher.short)}</h3><div class="spacer"></div><button class="btn sm" data-act="ar-xlsx" data-id="${esc(o.teacher.id)}">⬇ Excel</button><button class="btn sm ghost" data-act="ar-print">🖨 Печать</button></div><div class="bd">
      <div class="ar-kpis"><div><b>${o.hours}</b><span>часов</span></div><div><b>${o.lessons}</b><span>занятий</span></div><div><b>${o.byGroupSubject.length}</b><span>предметов в группах</span></div></div>
      <table class="tlist"><thead><tr><th>Группа</th><th>Предмет</th><th>Занятий</th><th>Часов</th><th>Период</th></tr></thead><tbody>${o.byGroupSubject.map((x) => `<tr><td><b>${esc(x.group)}</b></td><td>${esc(x.subject)}</td><td>${x.lessons}</td><td><b>${x.hours}</b></td><td class="hint">${fmtDM(x.first)} – ${fmtDM(x.last)}</td></tr>`).join('')}</tbody></table></div></div>`;
    h += '<div class="card" style="margin-top:12px"><div class="hd"><h3>По датам</h3></div><table class="tlist ar-dates"><thead><tr><th>Дата</th><th>Пара</th><th>Время</th><th>Группа</th><th>Предмет</th><th>Часы</th><th>Где / примечание</th></tr></thead><tbody>';
    let mo = '';
    for (const x of o.rows) {
      const m = x.date.slice(0, 7);
      if (m !== mo) { mo = m; const mh = o.byMonth.find((y) => y.month === m); h += `<tr class="ar-day"><td colspan="7">${MON[+m.slice(5) - 1]} ${m.slice(0, 4)} <span class="muted">· ${mh ? mh.hours : 0} ч</span></td></tr>`; }
      h += `<tr class="${x.cancelled ? 'muted' : ''}"><td class="nowrap">${DAYS_SHORT[x.day] || ''} ${fmtDM(x.date)}</td><td>${x.pair || ''}</td><td class="nowrap">${x.start ? `${x.start}–${x.end || ''}` : ''}</td><td><b>${esc(x.group)}</b>${x.joint ? ` + ${esc(x.joint)}` : ''}</td><td>${esc(x.subject)}</td><td>${x.cancelled ? '<s>' + x.hours + '</s>' : x.hours}</td><td class="hint">${esc([x.room ? 'каб. ' + x.room : '', x.cancelled ? 'не проведено' : '', x.note, x.src === 'published' ? 'по опубликованному' : ''].filter(Boolean).join(' · '))}</td></tr>`;
    }
    return h + '</tbody></table></div>';
  }

  function openFill() {
    openModal(`<div class="hd"><h3>Заполнить анкеты преподавателей по архиву</h3></div><div class="bd">
      <p style="margin-top:0">Программа заполнит анкету за каждого преподавателя по бумажному расписанию:</p>
      <ul class="hint" style="margin-top:0;line-height:1.6"><li><b>явка</b> — дни, в которые он ни разу не вёл (при ≥ 8 занятиях), отмечаются «не прихожу»;</li><li><b>максимум пар в день</b> — сколько реально бывало;</li><li><b>прочитанные часы</b> — по архиву (в анкете видны как «по расписанию ≈ N ч»);</li><li><b>нагрузка</b>: строка, которую по бумаге вёл другой → «не веду»; что вёл, а в нагрузке нет или там другой → «нет в нагрузке»; вакансии, которые вёл → «веду я».</li></ul>
      <label class="check"><input type="checkbox" id="fill-apply" checked> Сразу применить явку и пары в день (исправления нагрузки всё равно пойдут вам на проверку)</label>
      <label class="check"><input type="checkbox" id="fill-over"> Перезаписать и тех, кто уже ответил сам</label>
      <p class="hint">Преподаватель по своей ссылке увидит анкету уже заполненной с пометкой «заполнено по бумажному расписанию» — ему останется проверить и нажать «Отправить».</p>
      <div id="fill-res"></div></div><div class="ft"><button class="btn" data-act="close">Закрыть</button><button class="btn primary" data-act="ar-fill-run">Заполнить</button></div>`);
  }
  function openToDraft() {
    const w = A().week;
    const today = isoDate(mondayOf(new Date()));
    const next = addDays(today, 7);
    const f = A().filter;
    openModal(`<div class="hd"><h3>Неделя архива → черновик</h3></div><div class="bd">
      <p style="margin-top:0">Взять расписание <b>${esc(weekLabel(w.weekId))}</b> (как оно прошло) за основу черновика другой недели. Номер пары станет временем по звонкам группы, П/О и П/П — целым днём. Дальше черновик можно править, «Составить» дозаполнит по нагрузке, потом — «Опубликовать».</p>
      <div class="row3"><div class="field"><label>В черновик недели</label><input class="inp" type="date" id="td-week" value="${next}"></div>
      <div class="field"><label>Группы</label><select class="inp" id="td-g"><option value="">все</option>${f.section ? `<option value="sec" selected>раздел «${esc(f.section)}»</option>` : ''}</select></div>
      <div class="field"><label>Что есть в черновике</label><select class="inp" id="td-mode"><option value="replace">заменить (кроме 🔒)</option><option value="add">добавить</option></select></div></div>
      <div id="td-res"></div></div><div class="ft"><button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="ar-to-draft-run">Перенести</button></div>`);
  }

  // загрузка из Kundoluk по неделям (через мост, как вход в программу)
  function openKd() {
    const L = A().list;
    const today = isoDate(mondayOf(new Date()));
    const from = L.period ? L.period[0] : addDays(today, -28);
    openModal(`<div class="hd"><h3>Расписание из Kundoluk по неделям</h3></div><div class="bd">
      <p style="margin-top:0">Программа по очереди откроет недели в Kundoluk («Журнал → Расписание» всех преподавателей) и сложит уроки в архив: дата, пара, время, группа, предмет, преподаватель, кабинет.</p>
      ${KD.alive() ? '' : '<div class="note warn">Сначала войдите в Kundoluk (кнопка «Kundoluk» вверху) — нужен мост.</div>'}
      <div class="row3"><div class="field"><label>С недели</label><input class="inp" type="date" id="kdw-from" value="${from}"></div><div class="field"><label>По неделю</label><input class="inp" type="date" id="kdw-to" value="${addDays(today, -7)}"></div>
      <div class="field"><label>Если неделя уже есть</label><select class="inp" id="kdw-mode"><option value="missing">не трогать (только пустые)</option><option value="replace">заменить из Kundoluk</option></select></div></div>
      <p class="hint">Расписание в Kundoluk за прошлые недели может быть заполнено неточно — поэтому по умолчанию недели из бумажного архива не перезаписываются. Каждую неделю потом можно поправить вручную.</p>
      <div id="kdw-log"></div></div><div class="ft"><button class="btn" data-act="close">Закрыть</button><button class="btn primary" data-act="ar-kd-run" ${KD.alive() ? '' : 'disabled'}>Загрузить</button></div>`);
  }
  async function runKd() {
    const from = isoDate(mondayOf(parseIso($('#kdw-from').value))), to = isoDate(mondayOf(parseIso($('#kdw-to').value))), mode = $('#kdw-mode').value;
    const weeks = []; for (let w = from; w <= to; w = addDays(w, 7)) weeks.push(w);
    if (!weeks.length || weeks.length > 60) return toast('Проверьте даты', 'err');
    const log = $('#kdw-log'); const btn = $('[data-act=ar-kd-run]'); if (btn) btn.disabled = true;
    let ok = 0, skip = 0, n = 0;
    for (const w of weeks) {
      log.innerHTML = `<div class="hint">Неделя ${esc(weekLabel(w))}… (${weeks.indexOf(w) + 1} из ${weeks.length})</div>`;
      try {
        const rows = await kdApi.weekSchedule(w);
        const r = await api.archiveImport({ format: 'kundoluk', data: rows, weekId: w, mode });
        if (r.weeks.length) { ok++; n += r.lessons; } else skip++;
      } catch (e) { log.innerHTML = `<div class="note err">${esc(weekLabel(w))}: ${esc(e.message)}</div>`; if (btn) btn.disabled = false; return; }
    }
    log.innerHTML = `<div class="note ok">Готово: загружено недель ${ok}, уроков ${n}${skip ? `, пропущено ${skip} (уже были в архиве или пустые)` : ''}.</div>`;
    if (btn) btn.disabled = false;
    await load(true); render();
  }

  // обработчики (возвращают true, если событие наше)
  async function onAct(a, el) {
    const s = A(), v = el.dataset.v;
    switch (a) {
      case 'ar-errors': S.tab = 'archive'; s.tab = 'suggest'; S.conflictsOpen = false; await load(true); render(); return true;
      case 'ar-tab': s.tab = v; await load(true); render(); return true;
      case 'ar-open': if (!v) return true; s.tab = 'week'; s.weekId = v; s.week = null; await load(); render(); return true;
      case 'ar-kd': openKd(); return true;
      case 'ar-kd-run': await runKd(); return true;
      case 'ar-taught': await api.saveSettings({ archiveAsTaught: el.checked }); S.settings.archiveAsTaught = el.checked; S.load = null; await load(true); toast(el.checked ? 'Прочитанные часы считаются по архиву' : 'Архив не влияет на прочитанные часы'); render(); return true;
      case 'ar-del-sel': { const ids = $$('[data-arsel]:checked').map((x) => x.dataset.arsel); if (!ids.length) { toast('Отметьте недели'); return true; } if (!el.dataset.sure) { el.dataset.sure = 1; el.textContent = `Точно удалить ${ids.length}?`; return true; } await act(() => api.archiveDelete(ids), 'Удалено'); await load(true); render(); return true; }
      case 'ar-add': openEdit(null, el.dataset.date); return true;
      case 'ar-edit': openEdit(el.dataset.id); return true;
      case 'ar-ed-g': return true;
      case 'ar-ed-save': case 'ar-ed-del': {
        const m = $('#ar-ed'); const val = (n) => (m.querySelector(`[name=${n}]`) || {}).value;
        const body = a === 'ar-ed-del' ? { remove: [el.dataset.id] } : { upsert: [{ id: el.dataset.id || undefined, date: val('date'), pair: +val('pair'), hours: +val('hours'), groupId: val('groupId'), loadRowId: val('loadRowId'), subject: val('subject'), teacherIds: val('teacher') ? [val('teacher')] : [], cancelled: m.querySelector('[name=cancelled]').checked }] };
        if (a === 'ar-ed-save' && !body.upsert[0].groupId) { toast('Выберите группу', 'err'); return true; }
        const r = await act(() => api.archiveEdit(s.weekId, body), a === 'ar-ed-del' ? 'Удалено' : 'Сохранено');
        if (r) { s.week = r; closeModal(); s.list = await api.archive(); S.load = null; s.rep.sum = null; if (s.tab === 'groups') { s.grp = null; s.groups = null; await load(); } render(); }
        return true;
      }
      case 'ar-map-t': { const x = s.un.teachers[+el.dataset.i]; const to = $('#arm-t' + el.dataset.i).value; if (!to) { toast('Выберите преподавателя'); return true; } const r = await act(() => busy('Пересопоставляю архив…', () => api.archiveMap({ kind: 'teacher', from: x.name, to }))); if (r) { toast(`Готово, изменено занятий: ${r.changed}`); s.un = r.unmatched; s.list = await api.archive(); s.rep.sum = null; render(); } return true; }
      case 'ar-map-g': { const x = s.un.groups[+el.dataset.i]; const to = $('#arm-g' + el.dataset.i).value; if (!to) { toast('Выберите группу'); return true; } const r = await act(() => busy('Пересвязываю архив…', () => api.archiveMap({ kind: 'group', from: x.name, to }))); if (r) { toast(`Готово, изменено занятий: ${r.changed}`); await load(true); render(); } return true; }
      case 'ar-map-s': { const x = s.un.subjects[+el.dataset.i]; const to = $('#arm-s' + el.dataset.i).value; if (!to) { toast('Выберите строку нагрузки'); return true; } const r = await act(() => busy('Пересопоставляю архив…', () => api.archiveMap({ kind: 'subject', from: x.subject, to, groupId: x.groupId }))); if (r) { toast(`Готово, изменено занятий: ${r.changed}`); s.un = r.unmatched; s.list = await api.archive(); S.load = null; render(); } return true; }
      case 'ar-rematch': { const r = await act(() => busy('Пересвязываю…', () => api.archiveRematch())); if (r) { toast(`Изменено занятий: ${r.changed}`); s.un = r.unmatched; s.grp = null; s.gid = null; await load(true); render(); } return true; }
      case 'ar-repl': { const body = { from: $('#arr-from').value, to: $('#arr-to').value, groupId: $('#arr-g').value || undefined, dateFrom: $('#arr-df').value || undefined, dateTo: $('#arr-dt').value || undefined }; if (!body.from || !body.to || body.from === body.to) { toast('Выберите, кого и кем заменить', 'err'); return true; } const r = await act(() => api.archiveReplaceTeacher(body)); if (r) { toast(`Заменено в ${r.changed} занятиях`); await load(true); render(); } return true; }
      case 'ar-sug-all': $$('[data-sug]:not(:disabled)').forEach((x) => (x.checked = true)); return true;
      case 'ar-sug-apply': { const ids = $$('[data-sug]:checked').map((x) => x.dataset.sug); if (!ids.length) { toast('Отметьте пункты'); return true; } const r = await act(() => api.archiveApplySuggest(ids)); if (r) { toast(`Применено: ${r.applied}`); s.sug = null; await ctx.refreshDir(); await load(true); render(); } return true; }
      case 'ar-rep-open': s.rep.id = el.dataset.id; s.rep.one = null; await load(); render(); return true;
      case 'ar-xlsx': { const id = el.dataset.id || ''; const o = s.rep.one; const r = await act(() => busy('Готовлю Excel…', () => api.reportXlsx(id, s.rep.from, s.rep.to, id && o ? `Часы_${o.teacher.short}.xlsx` : `Часы_преподавателей_${s.rep.from || ''}_${s.rep.to || ''}.xlsx`))); if (r) download(r.blob, r.name); return true; }
      case 'ar-print': window.print(); return true;
      case 'ar-gm-open': s.gm.id = el.dataset.id; render(); return true;
      case 'ar-gm-unit': s.gm.unit = v; render(); return true;
      case 'ar-gm-xlsx': { const id = el.dataset.id || '', g = s.gm.data.groups.find((x) => x.id === id); const r = await act(() => busy('Готовлю Excel…', () => api.reportGroupsXlsx(id, s.gm.from, s.gm.to, g ? `Уроки_${g.code.replace(/[^\p{L}\d._-]+/gu, '-')}.xlsx` : `Уроки_по_группам_${s.gm.from || ''}_${s.gm.to || ''}.xlsx`))); if (r) download(r.blob, r.name); return true; }
      case 'ar-view': s.view = v; render(); return true;
      case 'ar-g': s.gid = el.dataset.id; s.grp = null; await load(); render(); return true;
      case 'ar-gw': s.weekId = v; s.week = null; await load(); render(); return true;
      case 'ar-goto-g': s.tab = 'groups'; s.gid = el.dataset.id; s.grp = null; s.weekId = v; s.week = null; await load(); render(); return true;
      case 'ar-joint-one': { const r = await act(() => api.archiveMarkJoint({ items: [{ weekId: v, ids: el.dataset.ids.split(',') }] }), 'Отмечено как совместное'); if (r) { await load(true); render(); } return true; }
      case 'ar-joint-all': { if (!el.dataset.sure) { el.dataset.sure = 1; el.textContent = 'Точно? Нажмите ещё раз'; return true; } const r = await act(() => busy('Отмечаю…', () => api.archiveMarkJoint({ all: 'stream' }))); if (r) { toast(`Совместными отмечено: ${r.changed}`); await load(true); render(); } return true; }
      case 'ar-add-at': { const td = el.closest('td'); openEdit(null, td.dataset.date, { groupId: td.dataset.g, pair: +td.dataset.p }); return true; }
      case 'ar-fill': openFill(); return true;
      case 'ar-fill-run': { el.disabled = true; const r = await act(() => busy('Заполняю анкеты…', () => api.archiveFillSurveys({ apply: $('#fill-apply').checked, overwrite: $('#fill-over').checked }))); el.disabled = false; if (r) { $('#fill-res').innerHTML = `<div class="note ok">Заполнено анкет: <b>${r.filled}</b>${r.applied ? `, применено ${r.applied}` : ''}${r.reviews ? `, исправлений нагрузки на проверку: <b>${r.reviews}</b> (Справочники → Преподаватели → Анкета и ответы)` : ''}${r.skipped ? `. Не трогали ${r.skipped} — они ответили сами.` : '.'}</div>`; S.survey = null; S.load = null; await ctx.refreshDir(); } return true; }
      case 'ar-to-draft': openToDraft(); return true;
      case 'ar-to-draft-run': {
        const target = isoDate(mondayOf(parseIso($('#td-week').value)));
        const gsel = $('#td-g').value === 'sec' ? S.dir.groups.filter((g) => (g.section || 'Прочие группы') === s.filter.section).map((g) => g.id) : null;
        const r = await act(() => busy('Переношу…', () => api.archiveToDraft(s.weekId, target, { groupIds: gsel, mode: $('#td-mode').value })));
        if (r) { closeModal(); toast(`В черновик ${weekLabel(target)}: ${r.lessons} занятий${r.skipped.length ? `, не поместилось ${r.skipped.length}` : ''}`); S.weekId = target; S.tab = 'draft'; await ctx.loadWeek(); }
        return true;
      }
      case 'ar-goto-rep': closeModal(); S.tab = 'archive'; s.tab = 'report'; s.rep.id = el.dataset.id; s.rep.one = null; await load(); render(); return true;
    }
    return false;
  }
  async function onChange(el) {
    const s = A(), a = el.dataset.act;
    if (el.id === 'ar-file' && el.files[0]) {
      const f = el.files[0];
      const r = await act(() => busy(`Загружаю ${f.name}…`, () => api.archiveImportFile(f, 'replace')));
      if (r) { toast(`Архив: недель ${r.weeks.length}, занятий ${r.lessons}, часов ${r.hours}`); s.tab = r.noTeacher + r.noRow ? 'fix' : 'weeks'; s.un = r.unmatched; S.load = null; await load(true); render(); }
      el.value = ''; return true;
    }
    if (a === 'ar-f') { s.filter[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.value; render(); return true; }
    if (a === 'ar-ed-g') { const m = $('#ar-ed'); const sel = m.querySelector('[name=loadRowId]'); const rs = rowsOf(el.value); sel.innerHTML = '<option value="">— не связано с нагрузкой —</option>' + rs.map((r) => `<option value="${r.id}">${esc(r.subjectFull || r.subject)}${r.subgroup ? ` (${r.subgroup} п/г)` : ''}</option>`).join(''); return true; }
    if (a === 'ar-gm') { s.gm[el.dataset.k] = el.value; s.gm.data = null; await load(); render(); return true; }
    if (a === 'ar-rep') { s.rep[el.dataset.k] = el.value; s.rep.sum = null; s.rep.one = null; await load(); render(); return true; }
    return false;
  }
  let qT = null;
  function onInput(el) {
    if (el.dataset.act === 'ar-gq') { clearTimeout(qT); qT = setTimeout(() => { A().gq = el.value; render(); const x = $('[data-act=ar-gq]'); if (x) { x.focus(); x.setSelectionRange(x.value.length, x.value.length); } }, 200); return true; }
    if (el.dataset.act === 'ar-gm-q') { clearTimeout(qT); qT = setTimeout(() => { A().gm.q = el.value; render(); const x = $('[data-act=ar-gm-q]'); if (x) { x.focus(); x.setSelectionRange(x.value.length, x.value.length); } }, 200); return true; }
    if (el.dataset.act !== 'ar-rep-q') return false;
    clearTimeout(qT); qT = setTimeout(() => { A().rep.q = el.value; render(); const x = $('[data-act=ar-rep-q]'); if (x) { x.focus(); x.setSelectionRange(x.value.length, x.value.length); } }, 200);
    return true;
  }
  let dragId = null;
  function installDnd() {
    document.addEventListener('dragstart', (e) => { const c = e.target.closest && e.target.closest('.al[draggable]'); if (!c) return; dragId = c.dataset.id; c.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); });
    document.addEventListener('dragend', () => { dragId = null; $$('.al.dragging').forEach((x) => x.classList.remove('dragging')); $$('td.ac.drop').forEach((x) => x.classList.remove('drop')); });
    document.addEventListener('dragover', (e) => { if (!dragId) return; const td = e.target.closest && e.target.closest('td.ac'); if (!td) return; e.preventDefault(); $$('td.ac.drop').forEach((x) => x !== td && x.classList.remove('drop')); td.classList.add('drop'); });
    document.addEventListener('drop', async (e) => {
      if (!dragId) return; const td = e.target.closest && e.target.closest('td.ac'); if (!td) return; e.preventDefault();
      const s = A(), l = s.week.lessons.find((x) => x.id === dragId); dragId = null; td.classList.remove('drop');
      if (!l) return;
      const sameGroup = td.dataset.g === (l.groupId || 'raw:' + l.group) || s.week.lessons.some((x) => x.jointOf === l.id && x.groupId === td.dataset.g);
      if (!sameGroup) { toast('Переносить можно в пределах своей группы (дата и пара). Группу меняйте в карточке занятия.', 'warn'); return; }
      if (l.date === td.dataset.date && l.pair === +td.dataset.p) return;
      const other = s.week.lessons.filter((x) => !x.jointOf && x.groupId === l.groupId && x.date === td.dataset.date && x.pair === +td.dataset.p && x.id !== l.id);
      const up = [{ ...l, date: td.dataset.date, pair: +td.dataset.p }];
      for (const o of other) up.push({ ...o, date: l.date, pair: l.pair }); // занятое место — меняем местами
      const r = await act(() => api.archiveEdit(s.weekId, { upsert: up }), other.length ? 'Поменяли местами' : 'Перенесено');
      if (r) { s.week = r; s.list = await api.archive(); if (s.tab === 'groups') { s.grp = null; await load(); } render(); }
    });
  }
  installDnd();
  return { renderArchive, onAct, onChange, onInput, reset: () => { S.ar = null; } };
}
