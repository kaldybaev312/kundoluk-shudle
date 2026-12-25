// Кабинет завуча, каждый день: долгое отсутствие преподавателя, «как прошёл день», новый учебный год, кабинеты из Excel.
import { DAYS, addDays, fmtDM, localNow } from '../lib/util.js';
import { REASONS } from '../lib/people.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dmy = (d) => (d ? `${fmtDM(d)}.${d.slice(0, 4)}` : '');
const TY = { teacher: '👤', subject: '⇄', cancel: '✕' };

export function createDailyUI(ctx) {
  const { S, api, $, $$, toast, act, ask, busy, openModal, closeModal, render, plural, refreshDir, loadWeek } = ctx;
  const teachers = () => [...S.dir.teachers].filter((t) => t.kundolukId || !S.dir.teachers.some((x) => x.kundolukId)).sort((a, b) => a.short.localeCompare(b.short, 'ru'));
  const tOpts = (sel, first) => `<option value="">${first}</option>${teachers().map((t) => `<option value="${t.id}" ${t.id === sel ? 'selected' : ''}>${esc(t.short)}</option>`).join('')}`;

  // ---------- больничный, отпуск ----------
  let plan = null, list = [];
  async function openAway(tid = '') {
    list = await act(() => api.awayList()); if (!list) return; const t = localNow().date, on = list.filter((x) => x.state !== 'past'), old = list.filter((x) => x.state === 'past');
    const row = (x) => `<div class="rqc"><div class="rqh"><b>${esc(x.teacher)}</b> · ${dmy(x.from)} – ${dmy(x.to)} <span class="badge ${x.state === 'now' ? 'warn' : ''}">${x.state === 'now' ? 'сейчас отсутствует' : x.state === 'next' ? 'скоро' : 'вернулся'}</span> <span class="hint">${esc(x.reason)}</span></div>
      ${x.state === 'past' ? '' : `<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn primary sm" data-act="aw-plan" data-id="${x.id}">Подобрать замены</button><button class="btn sm" data-act="aw-back" data-id="${x.id}">Вышел раньше…</button><button class="btn sm" data-act="aw-del" data-id="${x.id}">Удалить запись</button></div>`}</div>`;
    openModal(`<div class="hd"><h3>🏥 Больничный, отпуск — на срок</h3></div><div class="bd pgform"><section class="pgstep"><h4>Кого не будет</h4><div class="row2"><div class="field"><label>Преподаватель</label><select class="inp" id="aw-t">${tOpts(tid, 'Выберите…')}</select></div><div class="field"><label>Причина</label><select class="inp" id="aw-r">${REASONS.map((r) => `<option>${r}</option>`).join('')}</select></div></div>
        <div class="row2"><div class="field"><label>Первый день</label><input type="date" class="inp" id="aw-from" value="${t}"></div><div class="field"><label>Последний день</label><input type="date" class="inp" id="aw-to" value="${addDays(t, 13)}"></div></div>
        <button class="btn primary" data-act="aw-save">Записать и подобрать замены</button><p class="hint">В новых неделях программа не поставит этому преподавателю занятия на эти дни. Причину видят только вы и руководство.</p></section>
      ${on.length ? `<section class="pgstep"><h4>Отсутствуют</h4>${on.map(row).join('')}</section>` : ''}${old.length ? `<details class="adv"><summary>Уже вернулись (${old.length})</summary>${old.map(row).join('')}</details>` : ''}</div>
      <div class="ft"><button class="btn" data-act="close">Закрыть</button></div>`, 'wide');
  }
  async function openAwayPlan(id) {
    plan = await act(() => busy('Подбираю замены…', () => api.awayPlan(id))); if (!plan) return;
    const x = plan.away, n = plan.weeks.reduce((k, w) => k + w.lessons.length, 0);
    openModal(`<div class="hd"><h3>Замены: ${esc(x.teacher)}, ${dmy(x.from)} – ${dmy(x.to)}</h3></div><div class="bd">
      ${plan.weeks.map((w) => `<h4 style="margin:12px 0 6px">${esc(w.label)} ${w.published ? '' : '<span class="badge">черновик</span>'}</h4><table class="tlist"><thead><tr><th>День</th><th>Группа</th><th>Предмет</th><th>Что делаем</th></tr></thead><tbody>${w.lessons.map((l) => `<tr ${l.mustReplace ? 'style="background:#fff8ea"' : ''}><td class="nowrap">${dmy(l.date).slice(0, 5)} ${l.start || 'весь день'}</td><td>${esc(l.groupCode)}</td><td>${esc(l.subject)}</td><td><select class="inp" data-aw="${l.lessonId}" data-w="${w.weekId}" style="width:100%">${l.options.map((o, i) => `<option value="${i}" ${i === l.best ? 'selected' : ''} ${o.disabled ? 'disabled' : ''}>${TY[o.type]} ${esc(o.label)}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table>`).join('') || '<div class="note ok">В составленных неделях его занятий на эти дни нет. Новые недели программа составит без него.</div>'}
      ${plan.weeks.some((w) => w.published) ? '<label class="check" style="margin-top:12px"><input type="checkbox" id="aw-pub" checked> <span>Сразу показать замены всем<br><small class="muted">в опубликованных неделях изменятся только эти занятия</small></span></label>' : ''}</div>
      <div class="ft"><button class="btn" data-act="aw-open">‹ Назад</button><div class="spacer"></div>${n ? `<button class="btn primary" data-act="aw-apply" data-id="${x.id}">Поставить замены (${n})</button>` : '<button class="btn primary" data-act="close">Готово</button>'}</div>`, 'wide');
  }

  // ---------- как прошёл день ----------
  let day = null, fix = new Map(), q = '';
  const dayRows = () => {
    const ls = day.lessons.filter((l) => !q || [l.group, l.subject, ...l.teachers].some((s) => String(s || '').toLowerCase().includes(q)));
    return ls.map((l) => {
      const c = fix.get(l.id) || {}, type = c.type || (l.state === 'cancelled' ? 'cancel' : 'ok0');
      return `<tr class="${c.type ? 'sel' : ''}"><td class="nowrap">${esc(l.allDay ? 'весь день' : l.start)}</td><td><b>${esc(l.group)}</b></td><td>${esc(l.subject)}<div class="hint">${esc(l.teachers.join(', ') || '—')}${l.was.length ? ` (замена: ${esc(l.was.join(', '))})` : ''}</div></td>
        <td><select class="inp" data-act="dy-t" data-id="${l.id}"><option value="ok0" ${type === 'ok0' ? 'selected' : ''}>прошло</option>${l.state === 'cancelled' || c.type === 'ok' ? `<option value="ok" ${type === 'ok' ? 'selected' : ''}>всё-таки прошло</option>` : ''}<option value="cancel" ${type === 'cancel' ? 'selected' : ''}>не проведено</option><option value="teacher" ${type === 'teacher' ? 'selected' : ''}>вёл другой…</option></select>
        ${c.type === 'teacher' ? `<select class="inp" data-act="dy-who" data-id="${l.id}">${tOpts(c.teacherId, 'Кто вёл?')}</select>` : c.type === 'cancel' ? `<input class="inp" data-act="dy-why" data-id="${l.id}" value="${esc(c.reason || '')}" placeholder="причина" maxlength="100">` : type === 'cancel' && l.reason ? `<span class="hint">${esc(l.reason)}</span>` : ''}</td></tr>`;
    }).join('') || '<tr><td colspan="4" class="muted">Ничего не найдено</td></tr>';
  };
  function drawDay() {
    const n = fix.size, u = day.unmarked.filter((d) => d !== day.date);
    openModal(`<div class="hd"><h3>✓ Как прошёл день</h3></div><div class="bd"><div class="toolbar"><button class="btn" data-act="dy-go" data-d="${addDays(day.date, day.day === 0 ? -2 : -1)}">‹</button><b>${DAYS[day.day] || 'Воскресенье'}, ${dmy(day.date)}</b><button class="btn" data-act="dy-go" data-d="${addDays(day.date, day.day === 5 ? 2 : 1)}" ${day.date >= day.today ? 'disabled' : ''}>›</button>
        ${day.mark ? `<span class="badge ok">отмечен ${new Date(day.mark.at).toLocaleDateString('ru-RU')}</span>` : day.lessons.length ? '<span class="badge warn">не отмечен</span>' : ''}<div class="spacer"></div>${day.lessons.length ? `<input type="search" id="dy-q" data-act="dy-q" placeholder="Группа или преподаватель" value="${esc(q)}">` : ''}</div>
      ${u.length ? `<p class="hint">Ещё не отмечены: ${u.slice(0, 8).map((d) => `<a href="#" data-act="dy-go" data-d="${d}">${dmy(d).slice(0, 5)}</a>`).join(', ')}</p>` : ''}
      ${day.lessons.length ? `<p class="hint">Измените только то, что прошло не по расписанию. Не проведённые занятия в прочитанные часы не войдут — программа догонит их в следующие недели.</p><table class="tlist"><thead><tr><th>Время</th><th>Группа</th><th>Занятие</th><th>Как прошло</th></tr></thead><tbody id="dy-rows">${dayRows()}</tbody></table>` : `<div class="note">${day.published ? 'В этот день занятий не было.' : 'Расписание на этот день не опубликовано — отмечать нечего.'}</div>`}</div>
      <div class="ft"><button class="btn" data-act="close">Закрыть</button><div class="spacer"></div>${day.lessons.length ? `<button class="btn primary" id="dy-save" data-act="dy-save">${n ? `Сохранить: исключений ${n}` : 'Всё прошло по расписанию'}</button>` : ''}</div>`, 'wide');
  }
  const drawSave = () => { const b = $('#dy-save'); if (b) b.textContent = fix.size ? `Сохранить: исключений ${fix.size}` : 'Всё прошло по расписанию'; };
  async function openDay(d) { const r = await act(() => api.dayReport(d || '')); if (!r) return; day = r; fix = new Map(); q = ''; drawDay(); }

  // ---------- новый учебный год ----------
  let year = null;
  function renderYear() {
    const m = +localNow().date.slice(5, 7), can = m >= 6 && m <= 9;
    return `<p style="margin-top:0">Выпускает 2 курс и 10-месячные группы, переводит 1 курс на второй, убирает нагрузку, графики и каникулы прошлого года. Архив, опубликованные недели и полная копия данных остаются.</p>${can ? '<button class="btn primary" data-act="yr-open">Начать новый учебный год…</button>' : '<button class="btn" disabled>Начать новый учебный год…</button> <span class="hint">откроется в июне</span>'}`;
  }
  async function openYear() {
    year = await act(() => api.yearPreview()); if (!year) return;
    const col = (t, xs) => `<div><b>${t}</b>${xs.map((g) => `<label class="check"><input type="checkbox" data-yr="${g.id}" ${g.leaves ? 'checked' : ''}> ${esc(g.code)}</label>`).join('')}</div>`;
    openModal(`<div class="hd"><h3>🎓 Новый учебный год ${year.year}</h3></div><div class="bd"><p style="margin-top:0">Отметьте группы, которые <b>выпускаются</b>. Остальные перейдут на следующий курс.</p><div class="row2">${col('Переходят', year.groups.filter((g) => !g.leaves))}${col('Выпускаются', year.groups.filter((g) => g.leaves))}</div>
      <div class="note warn">Будут убраны: нагрузка (${plural(year.rows, 'строка', 'строки', 'строк')}), графики П/П и П/О, прошедшие каникулы (${year.holidays}), ответы анкет. Перед этим программа сохранит копию «учебный год» — её можно восстановить. После этого загрузите новые группы и нагрузку из Kundoluk.</div>
      <div class="field"><label>Чтобы подтвердить, напишите: НОВЫЙ ГОД</label><input class="inp" id="yr-ok" autocomplete="off"></div></div><div class="ft"><button class="btn" data-act="close">Отмена</button><button class="btn danger" data-act="yr-go">Начать ${year.year}</button></div>`, 'wide');
  }

  // ---------- кабинеты из расписания лицея ----------
  let rooms = null;
  async function roomsFile(files) {
    const p = await act(() => busy('Читаю расписание…', () => api.parseFiles([...files]))); if (!p) return;
    rooms = await act(() => api.roomsFromSheets((p.parsed || []).filter((s) => s.ok))); if (!rooms) return;
    if (!rooms.items.length) { toast('В файле не нашлось кабинетов групп', 'err'); return; }
    openModal(`<div class="hd"><h3>Кабинеты групп из расписания</h3></div><div class="bd"><table class="tlist"><thead><tr><th></th><th>Группа</th><th>Сейчас</th><th>В файле</th></tr></thead><tbody>${rooms.items.map((x, i) => `<tr><td><input type="checkbox" data-rmf="${i}" ${x.now === x.room ? 'disabled' : 'checked'}></td><td><b>${esc(x.code)}</b></td><td>${esc(x.now || '—')}</td><td>${esc(x.room)}${x.now === x.room ? ' <span class="muted">совпадает</span>' : ''}</td></tr>`).join('')}</tbody></table>
      ${rooms.unknown.length ? `<p class="hint">Не найдены среди групп Kundoluk: ${rooms.unknown.map((u) => `${esc(u.code)} (каб. ${esc(u.room)})`).join(', ')} — впишите кабинет вручную.</p>` : ''}</div><div class="ft"><button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="rmf-go">Записать кабинеты</button></div>`);
  }

  async function onAct(a, el) {
    const id = el.dataset.id;
    switch (a) {
      case 'aw-open': await openAway(el.dataset.t || ($('#abs-t') || {}).value || ''); return true;
      case 'aw-save': { const x = await act(() => api.awaySave({ teacherId: $('#aw-t').value, from: $('#aw-from').value, to: $('#aw-to').value, reason: $('#aw-r').value })); if (x) await openAwayPlan(x.id); return true; }
      case 'aw-plan': await openAwayPlan(id); return true;
      case 'aw-apply': {
        const by = new Map(); let miss = 0;
        for (const s of $$('[data-aw]')) { const w = plan.weeks.find((y) => y.weekId === s.dataset.w), l = w.lessons.find((y) => y.lessonId === s.dataset.aw), o = l.options[+s.value]; if (!o || o.disabled) { miss++; continue; } if (!by.has(w.weekId)) by.set(w.weekId, []); by.get(w.weekId).push({ lessonId: l.lessonId, type: o.type, teacherId: o.teacherId, rowId: o.rowId }); }
        if (miss) { toast('Выберите, что делать с каждым занятием', 'err'); return true; }
        const r = await act(() => busy('Ставлю замены…', () => api.awayApply(id, { weeks: [...by].map(([weekId, pairs]) => ({ weekId, pairs })), publish: $('#aw-pub') ? $('#aw-pub').checked : false })));
        if (r) { toast(`Замен: ${r.count}${r.cancelled ? `, не проводится: ${r.cancelled}` : ''}${r.published.length ? ' — уже видно всем' : ''}`); closeModal(); await loadWeek(); } return true;
      }
      case 'aw-back': {
        const x = list.find((y) => y.id === id), t = localNow().date, last = [addDays(t, -1), x.to].sort()[0];
        openModal(`<div class="hd"><h3>${esc(x.teacher)} вышел раньше</h3></div><div class="bd"><div class="field"><label>Последний день, когда его не было</label><input type="date" class="inp" id="aw-last" min="${x.from}" max="${x.to}" value="${last < x.from ? x.from : last}"></div><p class="hint">Его занятия после этого дня вернутся ему, замены снимутся.</p></div><div class="ft"><button class="btn" data-act="aw-open">‹ Назад</button><button class="btn primary" data-act="aw-back-go" data-id="${id}">Вернуть занятия</button></div>`); return true;
      }
      case 'aw-back-go': { const d = $('#aw-last').value; if (!d) { toast('Укажите день', 'err'); return true; } const r = await act(() => api.awayEnd(id, d)); if (r) { toast(r.back ? `Возвращено занятий: ${r.back}` : 'Записано'); await loadWeek(); await openAway(); } return true; }
      case 'aw-del': if (await ask('Удалить запись об отсутствии? Поставленные из-за неё замены в будущих днях снимутся.', 'Удалить')) { const r = await act(() => api.awayEnd(id, null)); if (r) { toast(r.back ? `Удалено, возвращено занятий: ${r.back}` : 'Удалено'); await loadWeek(); } } await openAway(); return true;
      case 'day-open': await openDay(el.dataset.d); return true;
      case 'dy-go': if (fix.size && !(await ask('Отметки этого дня не сохранены. Перейти к другому дню?', 'Перейти'))) { drawDay(); return true; } await openDay(el.dataset.d); return true;
      case 'dy-save': {
        const changes = [...fix.values()]; if (changes.some((c) => c.type === 'teacher' && !c.teacherId)) { toast('Выберите, кто вёл занятие', 'err'); return true; }
        const r = await act(() => api.dayMark(day.date, { changes })); if (!r) return true;
        toast(`День ${dmy(r.date)} отмечен${r.changed ? `, изменено занятий: ${r.changed}` : ''}`); await loadWeek(); if (r.unmarked.length) await openDay(r.unmarked[0]); else closeModal(); return true;
      }
      case 'yr-open': await openYear(); return true;
      case 'yr-go': {
        if ($('#yr-ok').value.trim().toUpperCase() !== 'НОВЫЙ ГОД') { toast('Напишите НОВЫЙ ГОД, чтобы подтвердить', 'err'); return true; }
        const leave = $$('[data-yr]:checked').map((x) => x.dataset.yr), r = await act(() => busy('Сохраняю копию и начинаю год…', () => api.yearStart({ leave })));
        if (r) { toast(`Учебный год ${r.year} начат. Загрузите нагрузку из Kundoluk`); closeModal(); S.backups = null; S.load = null; await refreshDir(); await loadWeek(); render(); } return true;
      }
      case 'rmf-go': { const xs = $$('[data-rmf]:checked').map((x) => rooms.items[+x.dataset.rmf]).map((x) => ({ id: x.groupId, homeRoom: x.room })); if (!xs.length) { closeModal(); return true; } if (await act(() => api.saveDirectory({ groups: xs }), `Кабинеты записаны: ${plural(xs.length, 'группа', 'группы', 'групп')}`)) { closeModal(); await refreshDir(); render(); } return true; }
      default: return false;
    }
  }
  function onChange(el) {
    const a = el.dataset.act, id = el.dataset.id;
    if (el.id === 'rm-file') { if (el.files.length) roomsFile(el.files); return true; }
    if (a === 'dy-t') { const v = el.value; if (v === 'ok0') fix.delete(id); else fix.set(id, { id, type: v }); $('#dy-rows').innerHTML = dayRows(); drawSave(); return true; }
    if (a === 'dy-who') { fix.get(id).teacherId = el.value; return true; }
    if (a === 'dy-why') { fix.get(id).reason = el.value; return true; }
    return a === 'dy-q';
  }
  function onInput(el) { if (el.dataset.act !== 'dy-q') return false; q = el.value.toLowerCase().trim(); $('#dy-rows').innerHTML = dayRows(); return true; }
  return { onAct, onChange, onInput, renderYear };
}
