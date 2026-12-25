// «План на год → Успеем ли к концу года»: выполнение плана по лицею, курсам и группам, «что будет, если…», отчёт в Word.
import { DAYS_SHORT, weekLabel, fmtDM } from '../lib/util.js';
import { COURSE_NAMES } from '../lib/calendar.js';
import { progressOf, progressSum, finishDay, lostOf } from '../lib/plan.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dmy = (iso) => (iso ? `${fmtDM(iso)}.${iso.slice(2, 4)}` : '');
const nf = (n) => String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
const STATUS = { ok: ['ok', 'успевает'], tight: ['warn', 'впритык'], late: ['err', 'не успевает'] };
const badge = (g) => `<span class="badge ${STATUS[g.status][0]}">${STATUS[g.status][1]}</span>`;

export function createSimUI(ctx, { P, rowsOf, after }) {
  const { S, api, $, toast, act, busy, download, openModal, closeModal, render, plural } = ctx;

  // полоса выполнения: прочитано — поставим — не помещается
  function bar(q, big = false) {
    if (!q.year) return '';
    const w = (x) => (x / q.year) * 100;
    return `<span class="pbar ${big ? 'big' : ''}" title="План ${nf(q.year)} ч: прочитано ${nf(q.taught)}, поставим до конца года ${nf(q.ahead)}${q.lost ? `, не помещается ${nf(q.lost)}` : ''}"><i class="a" style="width:${w(q.taught)}%"></i><i class="b" style="width:${w(q.ahead)}%"></i>${q.lost ? `<i class="c" style="width:max(3px, ${w(q.lost)}%)"></i>` : ''}</span>`;
  }
  function strip(g) {
    return `<span class="wkbars">${g.weeks.map((w) => { const full = w.room ? w.pairs / w.room : 0; const c = w.kind === 'holiday' ? 'h' : w.dual ? 'd' : w.practice && !w.room ? 'p' : full > 0.95 ? 'f' : full > 0 ? 'n' : 'z'; return `<i class="${c}" style="height:${w.kind === 'holiday' || c === 'z' ? 3 : c === 'p' ? 10 : 3 + Math.round(Math.min(1, full) * 15)}px" title="${fmtDM(w.weekId)}: ${w.pairs} из ${w.room} пар${w.train ? `, П/О ${w.train} дн.` : ''}${w.practice ? `, П/П ${w.practice} дн.` : ''}${w.dual ? `, на предприятии ${w.dual} дн.` : ''}${w.cut ? `, не влезло ${w.cut}` : ''}"></i>`; }).join('')}</span>`;
  }
  const whatText = (w) => [w.maxPairs ? `до ${w.maxPairs} пар в день` : '', w.workDays ? `учёба ${DAYS_SHORT[w.workDays[0]]}–${DAYS_SHORT[w.workDays[w.workDays.length - 1]]}` : '', +w.loss ? `срывается ${w.loss} % занятий` : '', w.reserveWeeks != null && w.reserveWeeks !== '' ? `запас ${w.reserveWeeks} нед.` : ''].filter(Boolean).join(', ');

  // практика словами и какая кнопка это исправит
  function practiceOf(g) {
    if (g.dual) return g.dual.short >= g.practice.dayHours ? ['st-under', `дуальное: не хватает ${Math.ceil(g.dual.short / g.practice.dayHours)} дн.`] : ['st-ok', 'дуальное: хватает'];
    if (!g.practice.year && !g.practice.graphDays) return ['muted', '—'];
    const d = g.practice.diff;
    return !d ? ['st-ok', 'хватает'] : ['st-under', `${d > 0 ? 'лишних' : 'не хватает'} ${Math.abs(d)} дн.`];
  }
  function fixes(g) {
    const out = [];
    if (g.dual) { if (g.dual.short >= g.practice.dayHours) out.push(['dual', 'Изменить дуальное']); } else if (g.practice.diff) out.push(['pp', 'Изменить П/П']);
    if (g.status === 'late' && g.left) out.push(['week', 'Рабочая неделя']);
    return out.map(([k, t]) => `<button class="btn sm" data-act="pl-open" data-v="${k}" data-id="${g.groupId}">${t}</button>`).join(' ');
  }

  function shown(r) {
    const p = P(), q = (p.q || '').toLowerCase();
    return r.groups.filter((g) => (!p.course || g.course === p.course) && (!p.sf || g.status === p.sf) && (!q || g.code.toLowerCase().includes(q)));
  }
  function renderSim() {
    const p = P(), base = p.base, r = p.sim || base, t = r.total, b = base.total, w = p.what || {};
    if (!base.groups.length) return `<div class="empty-state"><h2>Пока нечего считать</h2><p>Нужна нагрузка с часами в год. Загрузите её из Kundoluk — программа поставит недели до конца года и покажет, кто успеет, а кто нет.</p><button class="btn primary" data-act="load-kundoluk">⟳ Загрузить из Kundoluk</button></div>`;
    const T = progressSum(r.groups), B = progressSum(base.groups), list = shown(r), over = r.teachers.filter((x) => x.over.length);
    const dl = (now, was) => (p.sim && now !== was ? ` <small class="${now < was ? 'st-ok' : 'st-over'}">было ${nf(was)}</small>` : '');
    const kpi = (k, n, was, name, cls) => `<button class="kpi ${cls} ${p.sf === k ? 'on' : ''}" data-act="pl-sf" data-v="${k}" title="Показать только эти группы"><b>${n}${dl(n, was)}</b><span>${name}</span></button>`;
    const courses = Object.keys(COURSE_NAMES).filter((c) => r.groups.some((g) => g.course === c));
    const est = r.groups.filter((g) => !rowsOf(g.groupId).some((x) => x.need && x.need.taughtManual)).length;
    const same = p.sim && t.late === b.late && t.tight === b.tight && T.lostStudy === B.lostStudy, better = p.sim && (t.late < b.late || (t.late === b.late && T.lostStudy < B.lostStudy));
    const canApply = p.sim && !same && (w.maxPairs || w.workDays || (w.reserveWeeks != null && w.reserveWeeks !== ''));
    const line = (name, gs, cls = '') => { const q = progressSum(gs); return `<div class="prow ${cls}"><span class="pn">${name}</span>${bar(q, true)}<span class="pt"><b>${q.pct} %</b> прочитано${q.lost ? ` · <span class="st-over">не помещается ${nf(q.lost)} ч</span>` : ' · <span class="st-ok">всё помещается</span>'}</span></div>`; };
    return `<div class="simhead"><div><h2>Выполнение учебного плана</h2><p class="hint">Прогноз до конца года от недели ${esc(weekLabel(S.weekId))}.${est ? ` ${est === r.groups.length ? 'Прочитанные часы' : `У ${plural(est, 'группы', 'групп', 'групп')} прочитанные часы`} — расчёт по прошедшим учебным дням. Точнее будет, если <a href="#" data-act="tab" data-v="archive">загрузить архив</a> или <a href="#" data-act="goto-load" data-v="rows">ввести часы</a>.` : ''}</p></div><button class="btn primary" data-act="pl-report">📄 Отчёт в Word</button></div>
    <div class="kpis k5">${kpi('late', t.late, b.late, 'групп: не успевают', t.late ? 'bad' : '')}${kpi('tight', t.tight, b.tight, 'групп: впритык', '')}${kpi('ok', t.ok, b.ok, 'групп: успевают', 'good')}<div class="kpi ${T.lostStudy ? 'bad' : ''}" title="Теория и П/О, для которых до конца года не остаётся учебных дней"><b>${nf(T.lostStudy)}${dl(T.lostStudy, B.lostStudy)}</b><span>часов не успеем прочитать</span>${T.lostPractice ? `<span class="st-under">и ${nf(T.lostPractice)} ч П/П нет в графике</span>` : ''}</div><button class="kpi ${over.length ? 'bad' : ''}" data-act="pl-over" ${over.length ? '' : 'disabled'} title="Показать список"><b>${t.teachersOver}${dl(t.teachersOver, b.teachersOver)}</b><span>преподавателей: не хватает дней</span></button></div>
    <div class="card"><div class="bd progress">${line('Весь лицей', r.groups, 'all')}${courses.length > 1 ? courses.map((c) => line(COURSE_NAMES[c], r.groups.filter((g) => g.course === c))).join('') : ''}
      <div class="legend"><span><i class="pa"></i>прочитано</span><span><i class="pb"></i>поставим до конца года</span><span><i class="pc"></i>не помещается</span></div></div></div>
    <details class="card whatcard" ${p.sim || p.whatOpen ? 'open' : ''}><summary data-act="pl-whatopen"><b>Что будет, если…</b> <span class="hint">попробовать другое число пар, дни или запас. Ничего не сохраняется, пока не нажмёте «Применить»</span></summary><div class="bd whatif">
      <div class="field"><label>Пар в день, не больше</label><select class="inp" id="wf-max"><option value="">как сейчас (${S.settings.maxPairsPerDay})</option>${[3, 4, 5, 6].map((n) => `<option ${+w.maxPairs === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="field"><label>Учебные дни</label><select class="inp" id="wf-days"><option value="">как сейчас</option><option value="5" ${w.workDays && w.workDays.length === 5 ? 'selected' : ''}>Пн–Пт</option><option value="6" ${w.workDays && w.workDays.length === 6 ? 'selected' : ''}>Пн–Сб</option></select></div>
      <div class="field"><label>Срывается занятий</label><select class="inp" id="wf-loss">${[0, 5, 10, 15, 20].map((n) => `<option value="${n}" ${+w.loss === n ? 'selected' : ''}>${n ? n + ' %' : 'не срываются'}</option>`).join('')}</select></div>
      <div class="field"><label>Запас в конце года</label><select class="inp" id="wf-res"><option value="">как сейчас (${S.settings.reserveWeeks} нед.)</option>${[0, 1, 2, 3, 4].map((n) => `<option value="${n}" ${String(w.reserveWeeks ?? '') === String(n) ? 'selected' : ''}>${n} нед.</option>`).join('')}</select></div>
      <button class="btn primary" data-act="pl-run">Посчитать</button>${p.sim ? '<button class="btn" data-act="pl-reset">Сбросить</button>' : ''}</div>
      ${p.sim ? `<div class="note ${same ? '' : better ? 'ok' : 'warn'}" style="margin:0 14px 14px"><b>${esc(whatText(w)) || 'Как сейчас'}:</b> ${same ? 'ничего не изменится — этот вариант не помогает.' : `не успевают групп ${b.late} → <b>${t.late}</b>, непрочитанных часов ${nf(B.lostStudy)} → <b>${nf(T.lostStudy)}</b>.`} ${canApply ? '<button class="btn sm" data-act="pl-apply">Применить эти настройки</button>' : ''}</div>` : ''}</details>
    <div class="toolbar simbar"><select class="inp" data-act="pl-course"><option value="">Все курсы</option>${Object.entries(COURSE_NAMES).map(([k, n]) => `<option value="${k}" ${p.course === k ? 'selected' : ''}>${n}</option>`).join('')}</select><input type="search" placeholder="Поиск группы" value="${esc(p.q || '')}" data-act="pl-q">${p.sf ? `<button class="fchip on" data-act="pl-sf" data-v="${p.sf}">только «${STATUS[p.sf][1]}» ✕</button>` : ''}<span class="hint">показано групп: ${list.length} из ${r.groups.length}</span>
      <div class="spacer"></div><div class="legend"><span><i class="lg-n"></i>есть место</span><span><i class="lg-f"></i>неделя заполнена</span><span><i class="lg-p"></i>П/П</span><span><i class="lg-d"></i>дуальное</span><span><i class="lg-h"></i>каникулы</span></div></div>
    <div class="card"><table class="tlist hover sim"><thead><tr><th>Группа</th><th>Итог</th><th>Выполнение плана</th><th title="Недели до конца года: высота — сколько пар уже занято">По неделям</th><th>Последние занятия</th><th>П/П</th><th>Причина и что сделать</th></tr></thead><tbody>
    ${list.map((g) => { const q = progressOf(g), [pc, pt] = practiceOf(g), tips = g.tips.filter((x) => x.kind !== 'subj' && !(x.kind === 'dual' && g.status === 'ok')).slice(0, 2), fx = fixes(g); return `<tr data-act="pl-g" data-id="${g.groupId}"><td><b>${esc(g.code)}</b><div class="hint">${COURSE_NAMES[g.course]}</div></td>
      <td>${badge(g)}</td><td class="pcell">${bar(q)}<div class="hint">прочитано ${q.pct} %${q.lost ? ` · <span class="st-over">не помещается ${nf(q.lost)} ч</span>` : ''}</div></td>
      <td>${strip(g)}</td><td class="nowrap">${g.status === 'late' && !g.left ? '<span class="muted">—</span>' : g.finish ? `${dmy(finishDay(g))}${g.weeksEarly > 0 ? `<div class="hint">запас ${g.weeksEarly} нед.</div>` : ''}` : g.left ? `<span class="st-over">после ${dmy(g.end)}</span>` : '<span class="muted">всё прочитано</span>'}</td>
      <td class="nowrap"><span class="${pc}">${pt}</span></td>
      <td class="tips">${tips.map((x) => `<div>${esc(x.text)}</div>`).join('') || '<span class="muted">менять ничего не нужно</span>'}${fx ? `<div class="fx">${fx}</div>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="7" class="muted">Нет групп по фильтру</td></tr>'}</tbody></table></div>
    ${over.length ? `<div class="card" id="sim-over" style="margin-top:14px"><div class="hd"><h3>Преподаватели, которым не хватает дней</h3></div><table class="tlist"><thead><tr><th>Преподаватель</th><th>Часов до конца года</th><th>В среднем в неделю</th><th>Самая тяжёлая неделя</th><th>Явка и лимит</th><th>Недель с перебором</th></tr></thead><tbody>${over.map((x) => `<tr><td><b>${esc(x.short)}</b></td><td>${nf(x.hours)}</td><td>${x.avg} ч</td><td>${dmy(x.peakWeek)} — ${x.peak} ч</td><td>${x.availDays} дн. × ${x.maxPerDay} пар</td><td class="st-over" title="${x.over.slice(0, 12).map((o) => `${dmy(o.weekId)}: ${o.pairs} пар${o.days ? ` + ${o.days} дн. П/О` : ''}`).join('; ')}">${x.over.length}</td></tr>`).join('')}</tbody></table><p class="hint" style="padding:0 14px 10px;margin:8px 0 0">Отдайте часть часов другому преподавателю или добавьте дни явки (Справочники → Преподаватели).</p></div>` : ''}
    <p class="hint">Как считается: от прочитанного к ${esc(weekLabel(S.weekId))} программа «ставит» каждую следующую неделю по тем же правилам, что и автосоставление: часы ÷ недели, без окон, не больше ${S.settings.maxPairsPerDay} пар в день, П/П и каникулы — по графику, сорванное догоняется. Занятость преподавателей и кабинетов по парам здесь не проверяется — это делает составление недели.</p>`;
  }

  // ---------- окно группы ----------
  function openGroup(id) {
    const p = P(), g = (p.sim || p.base).groups.find((x) => x.groupId === id); if (!g) return;
    const tm = new Map(S.dir.teachers.map((t) => [t.id, t.short])), q = progressOf(g), of = (f) => g.subjects.filter(f);
    const sec = (t, xs) => (xs.length ? `<tr><td colspan="6" class="sec">${t}</td></tr>${xs.map((x) => { const l = lostOf(x); return `<tr><td title="${esc(x.subject)}">${esc(x.subjectFull || x.subject)}</td><td class="nowrap">${esc((x.teacherIds || []).map((i) => tm.get(i)).filter(Boolean).join(', ')) || '<span class="st-over">нет</span>'}</td><td>${Math.round(x.hoursYear)}</td><td>${x.taught}</td><td>${Math.round(x.hoursYear) - x.taught - l}</td><td class="${l ? 'st-over' : 'st-ok'}">${l ? l + ' ч' : '✓'}</td></tr>`; }).join('')}` : '');
    openModal(`<div class="hd"><h3>${esc(g.code)} — план до ${dmy(g.end)}</h3>${badge(g)}</div><div class="bd">
      <div class="prow all">${bar(q, true)}<span class="pt">прочитано <b>${q.pct} %</b> (${nf(q.taught)} из ${nf(q.year)} ч)${q.lost ? ` · <span class="st-over">не помещается ${nf(q.lost)} ч</span>` : ''}</span></div>
      ${g.tips.length ? `<div class="note ${g.status === 'late' ? 'err' : g.status === 'tight' || fixes(g) ? 'warn' : 'ok'}">${g.tips.map((x) => esc(x.text)).join('<br>')}${fixes(g) ? `<div class="fx">${fixes(g)}</div>` : ''}</div>` : '<div class="note ok">План выполняется, менять ничего не нужно.</div>'}
      <div class="simweeks">${g.weeks.map((w) => `<div class="${w.kind === 'holiday' ? 'h' : w.dual ? 'd' : w.practice ? 'p' : ''}" title="${esc(weekLabel(w.weekId))}"><small>${fmtDM(w.weekId)}</small><b>${w.kind === 'holiday' ? 'кан.' : w.room || w.pairs ? w.pairs : w.train ? '' : '—'}</b><small>${[w.train ? `О${w.train}` : '', w.practice ? `П${w.practice}` : '', w.dual ? `Д${w.dual}` : ''].filter(Boolean).join(' ') || '&nbsp;'}</small></div>`).join('')}</div>
      <p class="hint">Число — пар в неделю; О — дней П/О, П — дней П/П${g.dual ? ', Д — дней на предприятии' : ''}.</p>
      <table class="tlist"><thead><tr><th>Предмет</th><th>Преподаватель</th><th>Ч/год</th><th>Прочитано</th><th>Поставим</th><th>Не успеем</th></tr></thead><tbody>${g.dual ? sec('Читают в лицее', of((x) => !x.atWork)) + sec('На предприятии (дуальное)', of((x) => x.atWork)) : sec('Предметы', of((x) => x.kind !== 'practice' && x.kind !== 'training')) + sec('П/О', of((x) => x.kind === 'training')) + sec('П/П (по графику)', of((x) => x.kind === 'practice'))}</tbody></table>
    </div><div class="ft"><button class="btn" data-act="pl-report-one" data-id="${g.groupId}">📄 Word по группе</button><div class="spacer"></div><button class="btn" data-act="card-g" data-id="${g.groupId}">Карточка группы</button><button class="btn" data-act="pl-goto" data-v="graph" data-id="${g.groupId}">График года</button><button class="btn primary" data-act="close">Закрыть</button></div>`, 'wide');
  }

  // ---------- отчёт ----------
  function reportDialog() {
    const p = P(), gs = p.base.groups, n = (f) => gs.filter(f).length, cur = shown(p.sim || p.base), filtered = cur.length && cur.length < gs.length;
    const opt = (v, t, k, on) => (k ? `<label class="check"><input type="radio" name="rp-who" value="${v}" ${on ? 'checked' : ''}> <span>${t} <span class="muted">— ${k}</span></span></label>` : '');
    openModal(`<div class="hd"><h3>📄 Отчёт для руководства</h3></div><div class="bd pgform">
      <section class="pgstep"><h4>Какие группы</h4>${opt('', 'Все группы', gs.length, !filtered)}${filtered ? opt('shown', 'Те, что сейчас на экране', cur.length, true) : ''}${opt('bad', 'Только не успевают и впритык', n((g) => g.status !== 'ok'))}${Object.entries(COURSE_NAMES).map(([k, t]) => opt(k, t, n((g) => g.course === k))).join('')}</section>
      <section class="pgstep"><h4>Что включить</h4><label class="check"><input type="radio" name="rp-what" value="1" checked> <span>Сводка и подробно по каждой группе<small>сводка 2–3 страницы, дальше по странице на группу: предметы, преподаватели, часы, месяцы</small></span></label><label class="check"><input type="radio" name="rp-what" value=""> <span>Только сводка<small>итоги по курсам, кто не успевает и почему, таблица всех групп</small></span></label></section>
      ${p.sim ? '<div class="note warn">Отчёт строится по сохранённым настройкам, без сценария «Что будет, если…».</div>' : ''}
      </div><div class="ft"><button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="pl-report-go">Скачать Word</button></div>`);
  }
  async function report(groupIds, detail) {
    const r = await act(() => busy('Готовлю отчёт…', () => api.planReportDocx(S.weekId, { groupIds, detail })));
    if (r) { closeModal(); await download(r.blob, r.name); toast('Отчёт скачан: ' + r.name); }
  }

  async function onAct(a, el) {
    const p = P(), v = el.dataset.v;
    switch (a) {
      case 'pl-sf': p.sf = p.sf === v ? '' : v; render(); return true;
      case 'pl-over': { const x = $('#sim-over'); if (x) x.scrollIntoView({ behavior: 'smooth', block: 'start' }); return true; }
      case 'pl-whatopen': p.whatOpen = !el.closest('details').open; return true;
      case 'pl-g': openGroup(el.dataset.id); return true;
      case 'pl-report': reportDialog(); return true;
      case 'pl-report-one': await report([el.dataset.id], true); return true;
      case 'pl-report-go': {
        const who = $('[name=rp-who]:checked').value, all = p.base.groups;
        const gs = who === 'shown' ? shown(p.sim || p.base) : who === 'bad' ? all.filter((g) => g.status !== 'ok') : who ? all.filter((g) => g.course === who) : [];
        await report(gs.map((g) => g.groupId), !!$('[name=rp-what]:checked').value); return true;
      }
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
      default: return false;
    }
  }
  return { renderSim, onAct };
}
