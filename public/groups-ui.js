// «План на год → Настройка групп»: таблица, где каждую ячейку можно нажать, и одно окно на каждое действие:
// дуальное обучение, П/П, П/О, рабочая неделя, учебный год. В окне сразу видно, что получится; сохраняется одной кнопкой.
import { DAYS_SHORT, addDays, fmtDM, isoDate, mondayOf, parseIso } from '../lib/util.js';
import { COURSE_NAMES, groupCourse, weekPlan, weekKind, paintWeeks, dayStatus, dayLimits, dayHoursOf, practiceHoursOf, trainingPlan, trainingLabel, periodLabel, workDaysOf, workDaysSrc, dualPeriods } from '../lib/calendar.js';
import { dualSubjectList, renderDualSubjects } from './dual-ui.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dmy = (iso) => (iso ? `${fmtDM(iso)}.${iso.slice(2, 4)}` : '');
const ALL = [0, 1, 2, 3, 4, 5];
const ACTS = [
  ['dual', '🏭', 'Дуальное обучение', 'часть дней на предприятии, часть — в лицее'],
  ['pp', '🛠', 'П/П — практика', 'сроки, дни и часы в день'],
  ['po', '🔧', 'П/О', 'дни недели и сколько раз'],
  ['week', '📅', 'Рабочая неделя', 'учебные дни и пары в день'],
  ['year', '🏁', 'Учебный год', 'когда начинают и заканчивают'],
];
const STATUS = { ok: ['ok', 'успевает'], tight: ['warn', 'впритык'], late: ['err', 'не успевает'] };

export function createGroupsUI(ctx, h) {
  const { S, api, $, $$, toast, act, openModal, closeModal, render, plural } = ctx;
  const { P, groupsAll, rowsOf, yearOf, practiceOf, trainingOf, dualOf, saveGroups } = h;
  let f = null, seq = 0, timer = null; // f — открытое окно: { kind, ids, …поля }
  const gById = (id) => S.dir.groups.find((g) => g.id === id);
  const chosen = () => f.ids.map(gById).filter(Boolean);
  const chips = (name, sel, off = []) => `<span class="daychips">${DAYS_SHORT.map((d, i) => `<label><input type="checkbox" data-act="pl-f" data-f="${name}" value="${i}" ${sel.includes(i) ? 'checked' : ''} ${off.includes(i) ? 'disabled' : ''}><span>${d}</span></label>`).join('')}</span>`;
  const mondays = (from, to) => { const out = []; for (let w = isoDate(mondayOf(parseIso(from))); w <= to && out.length < 80; w = addDays(w, 7)) out.push(w); return out; };
  const fullMD = (v) => { const m = String(v || '').match(/(\d{2})-(\d{2})$/); if (!m) return ''; const y = +S.weekId.slice(0, 4) - (+S.weekId.slice(5, 7) >= 8 ? 0 : 1); return `${+m[1] >= 8 ? y : y + 1}-${m[1]}-${m[2]}`; };

  // ---------- замечания ----------
  // Практика Пн–Сб сплошь больше 12 недель, и часов в ней намного больше, чем П/П по нагрузке, — это, скорее всего, дуальное
  const looksDual = (g) => (g.practice || []).find((p) => p.kind !== 'dual' && (p.days || []).length === 6 && p.to >= addDays(p.from, 83) && rowsOf(g.id).length);
  function warnings(g) {
    const out = [], d = dualOf(g), pr = practiceOf(g), r = g.ppAuto && g.ppAuto.res;
    if (r && !d) { // конец считает программа: дни сходятся всегда, важно только, поместились ли они
      if (r.late) out.push(`не помещается до конца года${r.latest ? ` — начните не позже ${dmy(r.latest)}` : ''}`);
      if (r.left >= r.ph) out.push(`осталось ${Math.round(r.left / r.ph)} дн. — задайте начало второй части`);
      return out;
    }
    if (d) { if (d.short >= d.ph) out.push(`на предприятии не хватает ${Math.ceil(d.short / d.ph)} дн.`); } else if (looksDual(g)) out.push('похоже на дуальное обучение');
    else if (pr.any && pr.diff < 0) out.push(`не хватает ${-pr.diff} дн. П/П`); else if (pr.any && pr.diff > 0) out.push(`лишних ${pr.diff} дн. П/П`);
    return out;
  }
  // в звонках группы меньше пар, чем разрешено в день: лишнюю пару поставить некуда
  const fewBells = (g) => (g.slots || []).length > 0 && g.slots.length < (+g.maxPairs || +g.ruleMaxPairs || S.settings.maxPairsPerDay || 4);
  const FILTER = [['', 'Все', () => true], ['c1', '1 курс', (g) => groupCourse(g) === 'c1'], ['c2', '2 курс', (g) => groupCourse(g) === 'c2'], ['m10', '10 месяцев', (g) => groupCourse(g) === 'm10'], ['dual', '🏭 Дуальные', (g) => dualPeriods(g).length > 0], ['warn', '⚠ С замечаниями', (g) => warnings(g).length > 0]];
  function list() {
    const p = P(), q = (p.q || '').toLowerCase(), fn = (FILTER.find((x) => x[0] === (p.gf || '')) || FILTER[0])[2];
    return groupsAll().filter((g) => fn(g) && (!q || [g.code, g.section, g.program, g.name].some((x) => String(x || '').toLowerCase().includes(q))));
  }

  // ---------- таблица ----------
  const cell = (kind, g, body) => `<td><button class="cellbtn" data-act="pl-open" data-v="${kind}" data-id="${g.id}" title="Изменить у ${esc(g.code)}">${body}</button></td>`;
  function renderGroups() {
    const p = P(), gs = list(), n = p.sel.size, all = groupsAll();
    const sus = all.filter((g) => !dualPeriods(g).length && looksDual(g));
    const ends = all.filter((g) => !g.ppAuto && !dualPeriods(g).length && !looksDual(g) && practiceOf(g).any && practiceOf(g).diff !== 0 && (g.practice || []).some((x) => (x.days || []).length && x.source !== 'kundoluk'));
    const few = all.filter(fewBells), bells = [...new Set(few.map((g) => `«${g.bellName || 'без названия'}»`))];
    const allOn = gs.length > 0 && gs.every((g) => p.sel.has(g.id));
    return `${sus.length ? `<div class="note warn pgnote"><div><b>Похоже на дуальное обучение: ${sus.map((g) => esc(g.code)).join(', ')}.</b> Практика стоит сплошь ${dmy(looksDual(sus[0]).from)} – ${dmy(looksDual(sus[0]).to)}, хотя часов П/П намного меньше.</div><button class="btn primary" data-act="pl-open" data-v="dual" data-ids="${sus.map((g) => g.id).join(',')}">Сделать дуальными</button></div>` : ''}
    ${ends.length ? `<div class="note warn pgnote"><div><b>Дни П/П не сходятся с нагрузкой: ${plural(ends.length, 'группа', 'группы', 'групп')}.</b> Начало можно оставить ваше, а конец программа посчитает по часам и будет сама сдвигать, если изменятся каникулы или нагрузка.</div><button class="btn primary" data-act="pl-ends">Посчитать концы…</button></div>` : ''}
    ${few.length ? `<div class="note warn pgnote"><div><b>${S.settings.maxPairsPerDay}-ю пару поставить некуда: ${plural(few.length, 'группа', 'группы', 'групп')}.</b> В звонках ${esc(bells.join(', '))} меньше пар, чем разрешено в день (${S.settings.maxPairsPerDay}). Добавьте недостающую пару в «Смены и звонки».</div><button class="btn" data-act="goto-grp" data-v="shifts">Смены и звонки</button></div>` : ''}
    <div class="pghelp"><b>Одна группа</b> — нажмите на её ячейку в таблице. <b>Несколько групп</b> — отметьте их слева и выберите, что задать.</div>
    <div class="toolbar pgfilter">${FILTER.map(([k, name, fn]) => `<button class="fchip ${(p.gf || '') === k ? 'on' : ''}" data-act="pl-gf" data-v="${k}">${name} <b>${all.filter(fn).length}</b></button>`).join('')}<input type="search" placeholder="Поиск группы" value="${esc(p.q || '')}" data-act="pl-q"><div class="spacer"></div><button class="btn sm" data-act="pl-undo" ${p.undo.length ? '' : 'disabled'}>↶ Отменить последнее</button></div>
    <div class="pgbar ${n ? 'on' : ''}"><div class="pgcount">${n ? `Отмечено: <b>${n}</b> <a href="#" data-act="pl-clear">снять</a>` : 'Отметьте группы'}</div>${ACTS.map(([k, ic, name, sub]) => `<button class="pgact" data-act="pl-open" data-v="${k}" ${n ? '' : 'disabled'}><span class="ic">${ic}</span><span><b>${name}</b><small>${sub}</small></span></button>`).join('')}</div>
    <div class="card"><table class="tlist hover pgtable"><thead><tr><th><input type="checkbox" data-act="pl-selall" ${allOn ? 'checked' : ''} title="Отметить всех в списке"></th><th>Группа</th><th>Рабочая неделя</th><th>П/О</th><th>П/П и дуальное</th><th>Учёба до</th></tr></thead><tbody>
    ${gs.map(rowHtml).join('') || '<tr><td colspan="6" class="muted">Нет групп по этому фильтру</td></tr>'}</tbody></table></div>`;
  }
  // дуальный период одной строкой: срок, дни в лицее и недели, когда в лицей не приходят
  function dualChip(g) {
    const ps = dualPeriods(g).filter((x) => x.to >= S.weekId); if (!ps.length) return '';
    const all = dualPeriods(g), main = ps.find((x) => x.days.length < 6) || ps[0], full = main.days.length < 6 ? ps.filter((x) => x.days.length === 6) : [];
    const other = ps.some((x) => x.days.length < 6 && String(x.days) !== String(main.days));
    const ly = ALL.filter((d) => !main.days.includes(d)).map((d) => DAYS_SHORT[d]).join(', ');
    return `<span class="pchip dual">🏭 Дуальное ${dmy(all[0].from)} – ${dmy(all[all.length - 1].to)} · ${ly ? `в лицее ${ly}${other ? ' (дни меняются)' : ''}` : 'все дни на предприятии'}</span>${full.length ? `<small>в лицей не приходят: ${full.map((x) => `${fmtDM(x.from)}–${fmtDM(x.to)}`).join(', ')}</small>` : ''}`;
  }
  function rowHtml(g) {
    const p = P(), pr = practiceOf(g), tr = trainingOf(g), d = dualOf(g), lim = dayLimits(g, null, S.settings), wd = workDaysOf(g, S.settings), tp = trainingPlan(g, S.weekId, S.settings);
    const per = (g.practice || []).filter((x) => x.to >= S.weekId).sort((a, b) => a.from.localeCompare(b.from));
    const w = warnings(g), ok = (d || pr.any) && !w.length;
    const po = !tr.any ? '<span class="muted">нет в нагрузке</span>' : d && d.active ? `<b>на предприятии</b><small>осталось ${Math.round(tr.left)} ч</small>`
      : `<b>${tr.need} дн.</b> осталось<small>${tp ? esc(trainingLabel(tp).replace(/^П\/О: /, '')) : 'любые дни, по часам'} · ${tr.dh} ч в день</small>`;
    const pp = `${dualChip(g)}${per.filter((x) => x.kind !== 'dual').map((x) => `<span class="pchip ${(x.days || []).length ? '' : 'off'}">${dmy(x.from)} – ${dmy(x.to)} · ${esc(periodLabel(x))}</span>`).join('') || (d ? '' : pr.any ? '<span class="st-under">П/П не задана</span>' : '<span class="muted">нет в нагрузке</span>')}
      ${g.ppAuto && g.ppAuto.res && g.ppAuto.res.days ? `<small>начало ${dmy(g.ppAuto.from)} — ваше, конец считает программа: ${g.ppAuto.res.days} дн. × ${g.ppAuto.res.ph} ч</small>` : ''}
      <small class="${w.length ? 'st-under' : 'st-ok'}">${w.length ? '⚠ ' + esc(w.join('; ')) : ok ? '✓ часов хватает' : ''}${d ? ` · ${d.ph} ч в день` : pr.any ? ` · ${pr.dh} ч в день` : ''}</small>`;
    return `<tr class="${p.sel.has(g.id) ? 'sel' : ''}"><td><input type="checkbox" data-act="pl-sel" data-id="${g.id}" ${p.sel.has(g.id) ? 'checked' : ''} aria-label="Отметить ${esc(g.code)}"></td>
      <td><a href="#" data-act="card-g" data-id="${g.id}"><b>${esc(g.code)}</b></a><div class="hint">${COURSE_NAMES[groupCourse(g)]}</div></td>
      ${cell('week', g, `<span class="wdays">${DAYS_SHORT.map((x, i) => `<i class="${wd.includes(i) ? 'on' : ''}">${x}</i>`).join('')}</span><small>${lim.min === lim.max ? plural(lim.max, 'пара', 'пары', 'пар') : `${lim.min}–${lim.max} пары`} в день · ${workDaysSrc(g, S.settings)}</small>`)}
      ${cell('po', g, po)}${cell(d || looksDual(g) ? 'dual' : 'pp', g, pp)}
      ${cell('year', g, `${dmy(yearOf(g).end)}<small>${g.yearEnd ? 'вручную' : 'общее'}</small>`)}</tr>`;
  }

  // ---------- окно ----------
  function open(kind, ids) {
    const gs = ids.map(gById).filter(Boolean), g = gs[0]; if (!g) return;
    f = { kind, ids: gs.map((x) => x.id) };
    const end = yearOf(g).end;
    if (kind === 'dual') {
      const ps = dualPeriods(g), guess = looksDual(g);
      const main = ps.find((x) => x.days.length < 6) || ps[0];
      Object.assign(f, { from: ps.length ? ps[0].from : guess ? guess.from : S.weekId, to: ps.length ? ps.reduce((m, x) => (x.to > m ? x.to : m), '') : guess ? guess.to : end, ly: main ? ALL.filter((d) => !main.days.includes(d)) : [4], hours: main && main.hours ? main.hours : '', closed: true, endYear: true, subj: { ...(S.settings.dualSubjects || {}) }, has: ps.length > 0 });
    } else if (kind === 'pp') {
      const cur = g.ppAuto ? { ...g.ppAuto, to: (g.ppAuto.res || {}).to || g.ppAuto.from } : (g.practice || []).find((x) => x.kind !== 'dual' && (x.days || []).length && x.to >= S.weekId);
      Object.assign(f, { mode: 'hours', from: cur ? cur.from : S.weekId, to: cur ? cur.to : addDays(S.weekId, 26), days: cur ? [...cur.days] : [0, 1, 2, 3, 4], rest: cur ? (cur.restOff ? 'off' : 'study') : 'off', hours: cur && cur.hours ? cur.hours : '', keep: 'replace', has: gs.some((x) => (x.practice || []).some((y) => y.kind !== 'dual' && (y.days || []).length)) });
    } else if (kind === 'po') {
      const t = (g.training || [])[0];
      Object.assign(f, { from: t ? t.from : S.weekId, to: t ? t.to : end, days: t ? [...(t.days || [])] : [], n: t && t.perWeek != null ? String(t.perWeek) : '', hours: g.dayHours || '', has: gs.some((x) => (x.training || []).length) });
    } else if (kind === 'week') Object.assign(f, { days: [...(g.workDays || [])], mn: g.minPairs || '', mx: g.maxPairs || '' });
    else Object.assign(f, { from: fullMD(g.yearStart), to: fullMD(g.yearEnd) });
    draw(); preview();
  }
  const field = (label, body, hint = '') => `<div class="field"><label>${label}</label>${body}${hint ? `<span class="hint">${hint}</span>` : ''}</div>`;
  const date = (n) => `<input type="date" class="inp" data-act="pl-f" data-f="${n}" value="${f[n] || ''}">`;
  const numb = (n, ph, min, max) => `<input type="number" class="inp num" min="${min}" max="${max}" data-act="pl-f" data-f="${n}" value="${f[n] ?? ''}" placeholder="${ph}">`;
  const pick = (n, opts) => `<select class="inp" data-act="pl-f" data-f="${n}">${opts.map(([v, t]) => `<option value="${v}" ${String(f[n] ?? '') === String(v) ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  const check = (n, label, hint = '') => `<label class="check"><input type="checkbox" data-act="pl-f" data-f="${n}" ${f[n] ? 'checked' : ''}> <span>${label}${hint ? `<small>${hint}</small>` : ''}</span></label>`;
  const step = (t, body) => `<section class="pgstep"><h4>${t}</h4>${body}</section>`;
  // часов в день по умолчанию: одинаково у всех отмеченных или «7–8»
  const defH = (fn) => { const xs = [...new Set(chosen().map((g) => fn({ ...g, practice: [] }, S.settings)))].sort(); return xs.length > 1 ? `${xs[0]}–${xs[xs.length - 1]}` : String(xs[0]); };
  const ranges = (ws) => { const out = []; for (const w of ws) { const l = out[out.length - 1]; if (l && addDays(l[1], 2) === w) l[1] = addDays(w, 5); else out.push([w, addDays(w, 5)]); } return out.map(([a, b]) => `${fmtDM(a)}–${fmtDM(b)}`).join(', '); };
  // недели, когда в лицее не учится ни одна другая группа
  function closedWeeks() {
    const others = groupsAll().filter((g) => !f.ids.includes(g.id) && !dualPeriods(g).length && !looksDual(g));
    if (others.length < 3 || !f.from || !f.to) return [];
    return mondays(f.from, f.to).filter((w) => !others.some((g) => weekPlan(g, w, S.settings).includes('study')) && others.some((g) => ['off', 'holiday'].includes(weekKind(g, w, S.settings))));
  }

  const FORM = {
    dual() {
      const cw = closedWeeks(), rows = chosen().flatMap((g) => rowsOf(g.id));
      return step('1. Когда', `<div class="row3">${field('Начало', date('from'))}${field('Конец', date('to'))}${field('Часов в день на предприятии', numb('hours', defH(practiceHoursOf), 1, 12), 'пусто — как у П/П по курсу')}</div>
          ${check('endYear', 'После окончания занятий больше нет', 'учебный год группы закончится в этот же день, и общие предметы успеют до него')}
          ${cw.length ? check('closed', `Пока лицей закрыт (${ranges(cw)}), все дни на предприятии`, 'в эти недели остальные группы не учатся') : ''}`)
        + step('2. В какие дни группа приходит в лицей', `${chips('ly', f.ly)} <span class="hint">остальные дни — на предприятии</span>`)
        + step('3. Что читают в лицее', `<p class="hint">Нажмите на предмет, чтобы перенести его. Деление общее для всех дуальных групп.</p>${renderDualSubjects(dualSubjectList(rows, { ...S.settings, dualSubjects: f.subj }))}`);
    },
    pp() {
      return step('1. Когда', `<div class="seg pgmode">${[['hours', 'Только начало — конец посчитает программа'], ['date', 'Указать обе даты']].map(([k, t]) => `<button type="button" class="${f.mode === k ? 'on' : ''}" data-act="pl-fset" data-f="mode" data-v="${k}">${t}</button>`).join('')}</div>
          <div class="row3">${field('Начать', date('from'))}${f.mode === 'date' ? field('Закончить', date('to')) : field('Закончить', '<div class="pgauto">сам: когда выполнятся часы П/П</div>')}${field('Часов в день', numb('hours', defH(practiceHoursOf), 1, 12), 'пусто — по курсу')}</div>`)
        + step('2. В какие дни практика', `${chips('days', f.days)} <span class="quick">${[['Пн–Чт', '0123', 'study'], ['Пн–Пт', '01234', 'off'], ['Пн–Сб', '012345', 'study']].map(([t, d, r]) => `<button type="button" class="btn sm" data-act="pl-fdays" data-v="${d}" data-r="${r}">${t}</button>`).join('')}</span>
          ${f.days.length < 6 ? `<div class="pgline">В остальные дни недели ${pick('rest', [['off', 'занятий нет'], ['study', 'группа учится в лицее']])}</div>` : ''}`)
        + (f.has ? step('3. Прежние периоды П/П', pick('keep', f.mode === 'hours' ? [['replace', 'до нового начала — оставить, после — убрать'], ['add', 'оставить все']] : [['replace', 'заменить новым'], ['add', 'оставить и добавить этот']])) : '');
    },
    po: () => step('1. В какие дни можно ставить П/О', `${chips('days', f.days)} <span class="hint">${f.days.length ? '' : 'ничего не отмечено — в любые учебные дни'}</span>`)
      + step('2. Сколько дней в неделю', `<div class="row3">${field('Дней П/О в неделю', pick('n', [['', 'сколько нужно по часам'], ...[1, 2, 3, 4, 5, 6].map((x) => [x, x]), ['0', 'не ставить П/О']]))}${field('Часов в дне П/О', numb('hours', defH((g, s) => dayHoursOf({ ...g, dayHours: null }, s)), 1, 12), 'пусто — по курсу')}<div></div></div>`)
      + step('3. На какой срок', `<div class="row3">${field('С', date('from'))}${field('По', date('to'))}<div></div></div>`),
    week: () => step('1. Учебные дни', `${chips('days', f.days)} <span class="hint">${f.days.length ? '' : `ничего не отмечено — как у всех: ${workDaysOf({ ...chosen()[0], workDays: null }, S.settings).map((x) => DAYS_SHORT[x]).join(', ')}`}</span>`)
      + step('2. Пар в день', `<div class="row3">${field('Не меньше', numb('mn', S.settings.minPairsPerDay, 1, 8), 'пусто — общее')}${field('Не больше', numb('mx', S.settings.maxPairsPerDay, 1, 8), 'пусто — общее')}<div></div></div>`),
    year: () => step('Учебный год группы', `<div class="row3">${field('Начало', date('from'), 'пусто — как в Kundoluk')}${field('Конец', date('to'), 'пусто — как в Kundoluk')}<div></div></div>`),
  };
  const CLEAR = { dual: 'Убрать дуальное', pp: 'Убрать всю П/П', po: 'Вернуть «любые дни, по часам»' };
  function draw() {
    if (!f) return;
    const [, ic, name] = ACTS.find((x) => x[0] === f.kind), gs = chosen(), top = $('.modal .bd') ? $('.modal .bd').scrollTop : 0;
    openModal(`<div class="hd"><h3>${ic} ${name}</h3></div><div class="bd pgform"><div class="pggroups"><b>${plural(gs.length, 'группа', 'группы', 'групп')}:</b> ${gs.map((g) => esc(g.code)).join(', ')}</div>
      ${FORM[f.kind]()}<section class="pgstep pgres"><h4>Что получится</h4><div id="pg-res"><span class="spinner"></span></div></section></div>
      <div class="ft">${f.has && CLEAR[f.kind] ? `<button class="btn danger" data-act="pl-remove">${CLEAR[f.kind]}</button><div class="spacer"></div>` : ''}<button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="pl-save">Сохранить</button></div>`, 'wide');
    if ($('.modal .bd')) $('.modal .bd').scrollTop = top;
    if (f.res) drawRes();
  }
  const alive = () => f && $('.pgform');

  // ---------- что именно меняем ----------
  // обрезать период по точным датам: закраска идёт целыми неделями
  const trim = (ps, test, from, to) => ps.map((q) => (test(q) && q.from <= to && q.to >= from ? { ...q, from: q.from < from ? from : q.from, to: q.to > to ? to : q.to } : q));
  function dualPatch(g) {
    const work = ALL.filter((d) => !f.ly.includes(d)), hours = +f.hours || null, ws = mondays(f.from, f.to);
    let ps = paintWeeks({ ...g, practice: (g.practice || []).filter((x) => x.kind !== 'dual') }, ws, 'dual', { days: work, hours });
    const cw = f.closed ? closedWeeks() : [];
    if (cw.length) ps = paintWeeks({ ...g, practice: ps }, cw, 'dual', { days: ALL, hours });
    return { id: g.id, practice: trim(ps, (q) => q.kind === 'dual', f.from, f.to), ...(f.endYear ? { yearEnd: f.to.slice(5) } : {}) };
  }
  // П/П: недели «без занятий» и дуальные не трогаем; по часам — считаем дни, пока не наберутся
  function practicePatch(g) {
    const ph = +f.hours || practiceHoursOf({ ...g, practice: [] }, S.settings), y = yearOf(g), pr = practiceOf(g);
    const isPP = (q) => q.kind !== 'dual' && (q.days || []).length > 0 && q.source !== 'kundoluk';
    let base = (g.practice || []).map(({ auto, ...q }) => q);
    if (f.keep === 'replace') base = base.flatMap((q) => (!isPP(q) || q.to < f.from ? [q] : q.from < f.from ? [{ ...q, to: addDays(f.from, -1) }] : []));
    const probe = { ...g, practice: base };
    let need = Infinity;
    if (f.mode === 'hours') {
      if (!pr.any) return { err: 'в нагрузке нет часов П/П' };
      // начало в прошлом — меняем и прошедшую практику, поэтому считаем от всех часов года; иначе — от того, что осталось
      const past = f.from < S.weekId, a = past ? y.start : S.weekId;
      let has = 0; for (let d = a; d <= y.end; d = addDays(d, 1)) if (dayStatus(probe, d, S.settings) === 'practice') has += practiceHoursOf(probe, S.settings, d);
      need = (past ? rowsOf(g.id).filter((r) => r.kind === 'practice').reduce((n, r) => n + (+r.hoursYear || 0), 0) : pr.left) - has;
      if (need < ph / 2) return { err: 'часы П/П уже все стоят в графике' };
    }
    const last = f.mode === 'hours' ? addDays(f.from, 400) : f.to, ws = [];
    let got = 0, days = 0, to = null, first = null;
    for (const w of mondays(f.from, last)) {
      if (got >= need) break;
      if (['off', 'dual'].includes(weekKind(probe, w, S.settings))) continue;
      const wp = { ...g, practice: [{ from: w, to: addDays(w, 5), days: f.days, restOff: f.rest === 'off' }] };
      let any = false;
      for (let i = 0; i < 6 && got < need; i++) { const iso = addDays(w, i); if (iso < f.from || iso > last || dayStatus(wp, iso, S.settings) !== 'practice') continue; got += ph; days++; to = iso; first = first || iso; any = true; }
      if (any) ws.push(w);
    }
    if (!days) return { err: 'в эти дни практику поставить нельзя: каникулы или нет занятий' };
    const ids = new Set(base.map((q) => q.id));
    const ps = trim(paintWeeks(probe, ws, 'custom', { days: f.days, restOff: f.days.length < 6 && f.rest === 'off', hours: +f.hours || null }), (q) => isPP(q) && !ids.has(q.id), f.from, f.mode === 'hours' ? to : f.to);
    return { patch: { id: g.id, practice: ps, ppAuto: null }, first, to, days, hours: days * ph, ph, late: to > y.end };
  }
  function build() {
    const gs = chosen(), bad = (t) => ({ err: t });
    if (['dual', 'pp', 'po'].includes(f.kind)) {
      if (!f.from || (!f.to && !(f.kind === 'pp' && f.mode === 'hours'))) return bad('Укажите даты');
      if (f.to < f.from && !(f.kind === 'pp' && f.mode === 'hours')) return bad('Конец раньше начала — проверьте даты');
    }
    if (f.hours !== '' && f.hours != null && (+f.hours < 1 || +f.hours > 12)) return bad('Часов в день можно от 1 до 12');
    if (f.kind === 'dual') {
      if (f.ly.length === 6) return bad('Все дни отмечены как лицейские — на предприятие дней не осталось');
      return { items: gs.map(dualPatch), dualSubjects: f.subj };
    }
    if (f.kind === 'pp') {
      if (!f.days.length) return bad('Отметьте хотя бы один день практики');
      if (f.mode === 'hours') return { starts: gs.map((g) => ({ groupId: g.id, from: f.from, days: f.days, restOff: f.rest === 'off', hours: +f.hours || null, add: f.keep === 'add' })) };
      const calc = gs.map((g) => ({ g, ...practicePatch(g) }));
      return { items: calc.filter((x) => x.patch).map((x) => x.patch), calc };
    }
    if (f.kind === 'po') {
      if (f.n && +f.n > (f.days.length || 6)) return bad(`Отмечено дней: ${f.days.length}, а нужно ставить ${f.n} в неделю`);
      const mk = () => ({ id: 'T' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), from: f.from, to: f.to, days: [...f.days].sort(), perWeek: f.n === '' ? null : +f.n });
      // новый период — первым: при пересечении действует он; целиком перекрытые убираем
      return { items: gs.map((g) => ({ id: g.id, dayHours: +f.hours || null, training: [mk(), ...(g.training || []).filter((x) => x.from < f.from || x.to > f.to)] })) };
    }
    if (f.kind === 'week') {
      const mn = +f.mn || null, mx = +f.mx || null;
      if ((mn || (mx ? Math.min(mx, S.settings.minPairsPerDay) : S.settings.minPairsPerDay)) > (mx || S.settings.maxPairsPerDay)) return bad('Минимум пар больше максимума');
      return { items: gs.map((g) => ({ id: g.id, workDays: [...f.days].sort(), minPairs: mn, maxPairs: mx })) };
    }
    if (f.from && f.to && f.to < f.from) return bad('Конец раньше начала — проверьте даты');
    return { items: gs.map((g) => ({ id: g.id, yearStart: f.from ? f.from.slice(5) : null, yearEnd: f.to ? f.to.slice(5) : null })) };
  }

  // ---------- что получится ----------
  function preview() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!alive()) return;
      const my = ++seq, form = f, b = build();
      form.err = b.err || null; form.calc = b.calc || null;
      if (b.err) { form.res = null; drawRes(); return; }
      try {
        if (b.starts) { // конец считает сервер: у него архив и каникулы
          const r = await api.practiceStart({ starts: b.starts }); if (my !== seq || form !== f) return;
          form.calc = r.items.map((x) => ({ g: gById(x.groupId), ...x, patch: x.err ? null : { id: x.groupId, practice: x.practice } })); b.items = form.calc.filter((x) => x.patch).map((x) => x.patch);
        }
        if (!form.base) form.base = await api.simulate(S.weekId, { only: form.ids });
        const r = b.items.length ? await api.simulate(S.weekId, { only: form.ids, groups: b.items, dualSubjects: b.dualSubjects }) : form.base;
        if (my !== seq || form !== f) return;
        form.res = r;
      } catch (e) { if (my !== seq || form !== f) return; form.err = e.message || String(e); form.res = null; }
      drawRes();
    }, 250);
  }
  function drawRes() {
    const box = $('#pg-res'); if (!box || !f) return;
    const save = $('[data-act=pl-save]'); if (save) save.disabled = !!f.err || !!(f.calc && !f.calc.some((x) => x.patch));
    if (f.err) { box.innerHTML = `<div class="note err">${esc(f.err)}</div>`; return; }
    if (!f.res) { box.innerHTML = '<span class="spinner"></span>'; return; }
    const was = new Map(f.base.groups.map((g) => [g.groupId, g])), now = new Map(f.res.groups.map((g) => [g.groupId, g]));
    const badge = (x) => (x ? `<span class="badge ${STATUS[x.status][0]}">${STATUS[x.status][1]}</span>` : '<span class="muted">—</span>');
    const what = (g, x) => {
      const c = f.calc && f.calc.find((q) => q.g.id === g.id);
      if (c && c.err) return `<span class="st-over">${esc(c.err)}</span>`;
      if (c && !c.days) return '<span class="st-ok">часы П/П уже пройдены или стоят отдельно — добавлять нечего</span>';
      if (c) return `${dmy(c.first)} – ${dmy(c.to)}: ${c.days} дн. × ${c.ph} ч = <b>${c.hours} ч</b>${endNote(c)}`;
      if (!x) return '<span class="muted">нет часов в нагрузке</span>';
      if (f.kind === 'dual' && x.dual) {
        const lyc = x.weeks.filter((w) => w.dual && w.room).length, pairs = x.weeks.reduce((n, w) => n + (w.dual ? w.pairs : 0), 0);
        return `на предприятии ${x.dual.days} дн. = <b>${x.dual.hours} ч</b>, нужно ${x.dual.need} ч ${x.dual.short >= x.practice.dayHours ? `<span class="st-over">— не хватает ${Math.ceil(x.dual.short / x.practice.dayHours)} дн.</span>` : '<span class="st-ok">✓</span>'}<br>в лицее ${lyc ? `${lyc} нед., ${pairs} пар${lyc ? ` — по ${Math.round((pairs / lyc) * 10) / 10} в неделю` : ''}` : 'ни одного дня'}`;
      }
      return x.tips.length ? esc(x.tips[0].text) : 'план выполняется';
    };
    const gs = chosen(), rowsHtml = gs.map((g) => { const a = was.get(g.id), b = now.get(g.id); return `<tr><td><b>${esc(g.code)}</b></td><td class="nowrap">${a && b && a.status !== b.status ? `${badge(a)} → ` : ''}${badge(b)}${b && b.left ? `<div class="hint">останется ${Math.round(b.left)} ч</div>` : ''}</td><td>${what(g, b)}</td></tr>`; });
    box.innerHTML = `<table class="tlist"><thead><tr><th>Группа</th><th>К концу года</th><th>Подробнее</th></tr></thead><tbody>${rowsHtml.join('')}</tbody></table>`;
  }

  const endNote = (c) => `${c.late ? ` <span class="st-over">— позже конца учебного года${c.latest ? `, начните не позже ${dmy(c.latest)}` : ''}</span>` : ''}${c.stopped && c.left >= c.ph ? `<div class="hint st-under">По архиву группа вернулась к учёбе. Осталось ${c.left} ч — ${Math.round(c.left / c.ph)} дн.: задайте для них новое начало</div>` : c.left > 0 && c.left < c.ph ? `<div class="hint">до нормы не хватит ${c.left} ч — меньше полдня</div>` : ''}`;
  // у всех групп сразу: начала оставить, концы посчитать
  let ends = null;
  async function openEnds() {
    const r = await act(() => api.practiceStart({})); if (!r) return; ends = r.items.filter((x) => !x.err);
    const span = (a, b) => (a ? `${dmy(a)} – ${dmy(b)}` : '—');
    openModal(`<div class="hd"><h3>🧮 Конец П/П — по часам нагрузки</h3></div><div class="bd"><p style="margin-top:0">Начало остаётся вашим. Прошедшие недели берутся из архива, каникулы пропускаются. Если практика в каникулы шла, отметьте «П/П идёт» в «Настройки → Рабочая неделя» — концы пересчитаются.</p>
      <table class="tlist"><thead><tr><th><input type="checkbox" data-act="pl-endall" checked></th><th>Группа</th><th>Сейчас</th><th>Станет</th><th>Дней</th></tr></thead><tbody>${ends.map((x, i) => { const same = x.was && x.was.from === x.first && x.was.to === x.to; return `<tr><td><input type="checkbox" data-end="${i}" checked></td><td><b>${esc(x.code)}</b></td><td class="nowrap">${x.was ? span(x.was.from, x.was.to) : '—'}</td><td>${same ? '<span class="muted">без изменений</span>' : `<b>${span(x.first, x.to)}</b>`}${endNote(x)}</td><td class="nowrap">${x.days} × ${x.ph} ч</td></tr>`; }).join('')}</tbody></table></div>
      <div class="ft"><button class="btn" data-act="close">Отмена</button><button class="btn primary" data-act="pl-endgo">Применить</button></div>`, 'wide');
  }

  // ---------- события ----------
  const DONE = { dual: 'Дуальное обучение задано', pp: 'П/П поставлена', po: 'П/О настроено', week: 'Рабочая неделя задана', year: 'Учебный год задан' };
  async function save(items, msg, subj) {
    if (subj && JSON.stringify(subj) !== JSON.stringify(S.settings.dualSubjects || {})) { if (!(await act(() => api.saveSettings({ dualSubjects: subj })))) return; }
    clearTimeout(timer); seq++; f = null;
    if (await saveGroups(items, `${msg}: ${plural(items.length, 'группа', 'группы', 'групп')}`)) { closeModal(); P().sel.clear(); render(); }
  }
  async function onAct(a, el) {
    const p = P(), v = el.dataset.v;
    switch (a) {
      case 'pl-gf': p.gf = v; render(); return true;
      case 'pl-clear': p.sel.clear(); render(); return true;
      case 'pl-open': { const ids = el.dataset.ids ? el.dataset.ids.split(',') : el.dataset.id ? [el.dataset.id] : [...p.sel]; if (ids.length) open(v, ids); return true; }
      case 'pl-fset': f[el.dataset.f] = v; draw(); preview(); return true;
      case 'pl-fdays': f.days = [...v].map(Number); f.rest = el.dataset.r; draw(); preview(); return true;
      case 'pl-dsub': {
        if (alive()) { f.subj = { ...f.subj, [el.dataset.k]: el.dataset.to }; draw(); preview(); return true; }
        S.settings = await act(() => api.saveSettings({ dualSubjects: { ...(S.settings.dualSubjects || {}), [el.dataset.k]: el.dataset.to } })) || S.settings; S.setSaved = true; h.stale(); render(); return true;
      }
      case 'pl-ends': await openEnds(); return true;
      case 'pl-endgo': {
        const ids = $$('[data-end]:checked').map((x) => ends[+x.dataset.end].groupId); if (!ids.length) { toast('Отметьте группы'); return true; }
        const r = await act(() => api.practiceStart({ groupIds: ids, apply: true }), `Конец П/П посчитан: ${plural(ids.length, 'группа', 'группы', 'групп')}`); if (r) { P().undo.push(r.undo); closeModal(); await h.after(); render(); } return true;
      }
      case 'pl-save': { const b = build(); if (b.err) { toast(b.err, 'err'); return true; }
        if (b.starts) { const r = await act(() => api.practiceStart({ starts: b.starts, apply: true }), `${DONE.pp}: ${plural(b.starts.length, 'группа', 'группы', 'групп')}`); if (r) { clearTimeout(timer); seq++; f = null; P().undo.push(r.undo); closeModal(); P().sel.clear(); await h.after(); render(); } return true; } if (!b.items.length) { toast('Сохранять нечего — посмотрите причину ниже', 'err'); return true; } await save(b.items, DONE[f.kind], b.dualSubjects); return true; }
      case 'pl-remove': {
        const drop = { dual: (g) => ({ id: g.id, practice: (g.practice || []).filter((x) => x.kind !== 'dual') }), pp: (g) => ({ id: g.id, ppAuto: null, practice: (g.practice || []).filter((x) => x.kind === 'dual' || !(x.days || []).length || x.source === 'kundoluk') }), po: (g) => ({ id: g.id, training: [] }) }[f.kind];
        await save(chosen().map(drop), { dual: 'Дуальное обучение убрано', pp: 'П/П убрана', po: 'План П/О убран' }[f.kind]); return true;
      }
      default: return false;
    }
  }
  function onChange(el) {
    const a = el.dataset.act, p = P();
    if (a === 'pl-endall') { $$('[data-end]').forEach((x) => (x.checked = el.checked)); return true; }
    if (a === 'pl-selall') { for (const g of list()) if (el.checked) p.sel.add(g.id); else p.sel.delete(g.id); render(); return true; }
    if (a !== 'pl-f' || !f) return false;
    const k = el.dataset.f;
    if (Array.isArray(f[k])) { const i = +el.value; f[k] = el.checked ? [...f[k].filter((x) => x !== i), i].sort() : f[k].filter((x) => x !== i); draw(); } else if (el.type === 'checkbox') f[k] = el.checked;
    else { f[k] = el.value; if (el.type === 'date' && f.kind === 'dual') draw(); }
    preview(); return true;
  }
  return { renderGroups, onAct, onChange };
}
