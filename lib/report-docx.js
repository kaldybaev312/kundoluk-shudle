// Отчёт для руководства в Word: «Выполнение учебного плана» — сводка по лицею и подробно по каждой группе.
// docx (библиотека) передаётся снаружи: на сервере и в браузере она подключается по-разному.
import { COURSE_NAMES } from './calendar.js';
import { progressSum, finishDay, lostOf } from './plan.js';

const FONT = 'Times New Roman';
const W = 9922; // ширина текста: А4, поля 2 и 1,5 см (в двадцатых долях пункта)
const C = { ok: '1F7A3D', tight: '9A5B00', late: 'B3261E', head: 'E3F2F1', sum: 'F3F5F6', done: '00736B', plan: '9ED3CD', lost: 'E08A80', grey: '545D68', line: 'BFC6CD' };
const STATUS = { ok: 'успевает', tight: 'впритык', late: 'не успевает' };
export const FACT = { archive: 'по архиву проведённых занятий', manual: 'введены вручную или взяты из анкет', published: 'по опубликованным неделям, до них — расчёт по плану', plan: 'расчёт по плану (доля прошедших учебных дней), а не по журналу' };
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const dmy = (iso) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '');
const num = (n) => String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
const plural = (n, a, b, c) => { const x = Math.abs(n) % 100, y = x % 10; return `${num(n)}\u00a0${x > 10 && x < 20 ? c : y === 1 ? a : y > 1 && y < 5 ? b : c}`; };
const groupsN = (n) => plural(n, 'группа', 'группы', 'групп');
// «НПО - 7231. Электрик … (409202.400902) Очная (2г)» → «Электрик …»
const trade = (s) => String(s || '').replace(/^\s*[НС]ПО\s*-\s*/, '').replace(/^\d+\s*[.\s]\s*/, '').replace(/\s*\d*\s*\(\d[\d.]*\).*$/, '').trim();
const mark = (id) => 'g_' + String(id).replace(/[^A-Za-z0-9]/g, '_').slice(0, 34);

export function buildPlanReport(D, data, { detail = true, date = new Date() } = {}) {
  const { Document, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType, ShadingType, BorderStyle, HeadingLevel, Footer, PageNumber, LevelFormat, VerticalAlign, TableLayoutType, InternalHyperlink, Bookmark } = D;
  const run = (t, o = {}) => new TextRun({ text: String(t), font: FONT, size: 24, ...o });
  // текст со **жирным** внутри
  const rich = (t, o = {}) => String(t).split('**').map((x, i) => (x ? run(x, { ...o, bold: i % 2 === 1 || o.bold }) : null)).filter(Boolean);
  const p = (t, o = {}, r = {}) => new Paragraph({ spacing: { after: 120 }, ...o, children: Array.isArray(t) ? t : rich(t, r) });
  const h = (level, children, o = {}) => new Paragraph({ heading: level, ...o, children: Array.isArray(children) ? children : [new TextRun(children)] });
  const bullet = (t) => p(t, { numbering: { reference: 'dots', level: 0 }, spacing: { after: 60 } });
  const note = (t) => p(t, { spacing: { before: 60, after: 160 } }, { size: 20, color: C.grey });

  const line = { style: BorderStyle.SINGLE, size: 4, color: C.line }, none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const box = { top: line, bottom: line, left: line, right: line };
  // cols: [{ w, t, a }] — доля ширины, заголовок, выравнивание; rows: массивы ячеек — строка | { t, b, c, fill, kids }
  //   keep — маленькую таблицу не делить между страницами
  function table(cols, rows, { size = 19, sum = false, keep = false, pad = 40 } = {}) {
    const total = cols.reduce((n, c) => n + c.w, 0), ws = cols.map((c) => Math.floor((c.w / total) * W)); ws[0] += W - ws.reduce((a, b) => a + b, 0);
    const cell = (x, i, head, last, end) => {
      const v = x && typeof x === 'object' ? x : { t: x };
      return new TableCell({ width: { size: ws[i], type: WidthType.DXA }, borders: box, verticalAlign: head ? VerticalAlign.CENTER : VerticalAlign.TOP, margins: { top: pad, bottom: pad, left: 80, right: 80 },
        ...(head || last || v.fill ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: v.fill || (head ? C.head : C.sum) } } : {}),
        children: (Array.isArray(v.t) ? v.t : [v.t ?? '']).map((t) => new Paragraph({ keepNext: keep && !end, alignment: head ? AlignmentType.CENTER : cols[i].a === 'r' ? AlignmentType.RIGHT : cols[i].a === 'c' ? AlignmentType.CENTER : AlignmentType.LEFT, children: v.kids || [run(t, { size, bold: head || last || v.b, color: v.c })] })) });
    };
    return new Table({ width: { size: W, type: WidthType.DXA }, columnWidths: ws, layout: TableLayoutType.FIXED, rows: [
      new TableRow({ tableHeader: true, cantSplit: true, children: cols.map((c, i) => cell(c.t, i, true)) }),
      ...rows.map((r, k) => new TableRow({ cantSplit: true, children: r.map((x, i) => cell(x, i, false, sum && k === rows.length - 1, k === rows.length - 1)) }))] });
  }
  // полоса «прочитано — поставим — не успеем»
  function bar(q) {
    const parts = [[q.taught, C.done], [q.ahead, C.plan], [q.lost, C.lost]].filter(([v]) => v > 0), all = parts.reduce((n, [v]) => n + v, 0); if (!all) return null;
    const ws = parts.map(([v]) => Math.max(60, Math.round((v / all) * W))); ws[ws.indexOf(Math.max(...ws))] += W - ws.reduce((a, b) => a + b, 0);
    return new Table({ width: { size: W, type: WidthType.DXA }, columnWidths: ws, layout: TableLayoutType.FIXED, rows: [new TableRow({ height: { value: 220, rule: 'exact' }, children: parts.map(([, c], i) => new TableCell({ width: { size: ws[i], type: WidthType.DXA }, borders: { top: none, bottom: none, left: none, right: none }, shading: { type: ShadingType.CLEAR, color: 'auto', fill: c }, children: [new Paragraph({ children: [run('', { size: 8 })] })] })) })] });
  }
  const barText = (q) => new Paragraph({ spacing: { before: 60, after: 160 }, children: [['■ ', C.done, `прочитано ${num(q.taught)} ч (${q.pct}\u00a0%)`], ['■ ', C.plan, `поставим до конца года ${num(q.ahead)} ч`], ...(q.lost ? [['■ ', C.lost, `не помещается ${num(q.lost)} ч${q.lostPractice ? (q.lost > q.lostPractice ? `, из них П/П ${num(q.lostPractice)} ч` : ' (П/П)') : ''}`]] : [])].flatMap(([s, c, t], i) => [run((i ? '     ' : '') + s, { size: 20, color: c }), run(t, { size: 20 })]) });
  const st = (g) => ({ t: STATUS[g.status], b: g.status === 'late', c: C[g.status] });

  const gs = data.groups, by = (s) => gs.filter((g) => g.status === s), late = by('late'), tight = by('tight'), ok = by('ok');
  const T = data.sum, lostT = T.lostStudy, courses = Object.keys(COURSE_NAMES).filter((c) => gs.some((g) => g.course === c));
  // что с практикой — словами
  const practice = (g) => {
    if (g.dual) return g.dual.short >= g.practice.dayHours ? { t: `дуальное: не хватает ${plural(Math.ceil(g.dual.short / g.practice.dayHours), 'дня', 'дней', 'дней')}`, c: C.tight } : { t: 'дуальное: хватает' };
    if (!g.practice.year) return { t: '—' };
    const d = g.practice.diff; return !d ? { t: 'хватает' } : { t: `${d > 0 ? 'лишних' : 'не хватает'} ${Math.abs(d)} дн.`, c: C.tight };
  };
  const reasons = (g) => g.tips.map((x) => x.text.replace(/учебн\. дн\./g, 'учебных дней')).slice(0, 3);
  const finish = (g) => (g.status === 'late' && !g.left ? '—' : g.finish ? dmy(finishDay(g)) : g.left ? `после ${dmy(g.end)}` : '—');
  const noPP = (g) => (g.dual ? Math.max(0, Math.round(g.practice.left || 0)) : g.practice.diff < 0 ? Math.round(-g.practice.diff * g.practice.dayHours) : 0); // часов П/П нет в графике
  const facts = Object.keys(FACT).map((k) => [k, gs.filter((g) => g.fact === k).length]).filter(([, n]) => n);

  // ---------- сводка ----------
  const one = gs.length === 1 ? gs[0] : null;
  const out = [
    p(data.school || '', { alignment: AlignmentType.CENTER, spacing: { after: 60 } }, { color: C.grey }),
    h(HeadingLevel.TITLE, 'Выполнение учебного плана', { alignment: AlignmentType.CENTER }),
    p(`${data.year} учебный год · по состоянию на ${dmy(data.weekId)}${one ? ` · группа ${one.code}` : data.partial ? ` · включено групп: ${gs.length}` : ''}`, { alignment: AlignmentType.CENTER, spacing: { after: 280 } }),
  ];
  if (!one) {
    out.push(h(HeadingLevel.HEADING_1, '1. Главное'),
      p(`Из ${plural(gs.length, 'группы', 'групп', 'групп')} план успевают выполнить **${ok.length + tight.length}**, из них впритык — **${tight.length}**. Не успевают **${late.length}**. ${lostT ? `Без изменений к концу года останется непрочитанным **${num(lostT)} ч** теории и П/О.` : 'Все часы теории и П/О помещаются в год.'}`),
      ...(T.lostPractice ? [p(`Кроме того, у ${plural(gs.filter((g) => noPP(g) > 0).length, 'группы', 'групп', 'групп')} в графике не хватает дней производственной практики — всего **${num(T.lostPractice)} ч** П/П. Их нужно поставить в график.`)] : []),
      ...[bar(T)].filter(Boolean), barText(T),
      ...(facts.some(([k]) => k === 'plan') ? [p(`**Внимание:** ${facts.length === 1 ? 'прочитанные часы — это' : `у ${plural(facts.find(([k]) => k === 'plan')[1], 'группы', 'групп', 'групп')} прочитанные часы — это`} расчёт по доле прошедших учебных дней, а не факт по журналу.`, {}, { size: 22 })] : []),
      table([{ w: 24, t: 'Курс' }, { w: 10, t: 'Групп', a: 'r' }, { w: 13, t: 'Успевают', a: 'r' }, { w: 12, t: 'Впритык', a: 'r' }, { w: 15, t: 'Не успевают', a: 'r' }, { w: 14, t: 'План, ч', a: 'r' }, { w: 14, t: 'Прочитано', a: 'r' }, { w: 15, t: 'Не успеем, ч', a: 'r' }],
        [...courses.map((c) => [COURSE_NAMES[c], gs.filter((g) => g.course === c)]), ['Всего', gs]].map(([n, xs]) => { const q = progressSum(xs), k = (s) => xs.filter((g) => g.status === s).length; return [n, xs.length, k('ok'), k('tight'), { t: k('late'), c: k('late') ? C.late : undefined }, num(q.year), `${q.pct}\u00a0%`, num(q.lostStudy)]; }), { sum: true }),
      note('«План» — часы по нагрузке за год вместе с П/О и П/П. «Не успеем» — теория и П/О, для которых до конца года не остаётся учебных дней.'));
    let n = 2;
    if (late.length) out.push(h(HeadingLevel.HEADING_1, `${n++}. Группы, которые не успевают`),
      table([{ w: 17, t: 'Группа' }, { w: 14, t: 'Курс' }, { w: 14, t: 'Теории и П/О не успеем, ч', a: 'r' }, { w: 14, t: 'П/П нет в графике, ч', a: 'r' }, { w: 62, t: 'Причина и что можно сделать' }], late.map((g) => [link(g), COURSE_NAMES[g.course], g.progress.lostStudy ? { t: num(g.progress.lostStudy), b: true } : '—', noPP(g) ? { t: num(noPP(g)), b: true } : '—', { t: reasons(g).length ? reasons(g) : ['—'] }])));
    out.push(h(HeadingLevel.HEADING_1, `${n++}. Все группы`),
      table([{ w: 17, t: 'Группа' }, { w: 15, t: 'Курс' }, { w: 10, t: 'План', a: 'r' }, { w: 14, t: 'Прочитано', a: 'r' }, { w: 7, t: '%', a: 'r' }, { w: 11, t: 'Не успеем', a: 'r' }, { w: 21, t: 'П/П' }, { w: 16, t: 'Итог' }, { w: 16, t: 'Последние занятия', a: 'c' }],
        [...gs].sort((a, b) => courses.indexOf(a.course) - courses.indexOf(b.course) || a.code.localeCompare(b.code, 'ru', { numeric: true })).map((g) => [link(g), COURSE_NAMES[g.course], num(g.progress.year), num(g.progress.taught), g.progress.pct, g.progress.lostStudy ? { t: num(g.progress.lostStudy), c: C.late, b: true } : '—', practice(g), st(g), finish(g)]), { size: 18 }), note('План, прочитано и «не успеем» — в часах.'));
    if (data.teachers.length) out.push(h(HeadingLevel.HEADING_1, `${n++}. Преподаватели, которым не хватает дней`),
      p('Чтобы провести все часы, этим преподавателям в отдельные недели нужно больше дней, чем они могут приходить.'),
      table([{ w: 30, t: 'Преподаватель' }, { w: 18, t: 'Часов до конца года', a: 'r' }, { w: 18, t: 'В среднем в неделю, ч', a: 'r' }, { w: 24, t: 'Самая тяжёлая неделя' }, { w: 16, t: 'Недель с перебором', a: 'r' }], data.teachers.map((t) => [t.short, num(t.hours), t.avg, `с ${dmy(t.peakWeek)}: ${t.peak} ч`, t.over.length])));
    out.push(h(HeadingLevel.HEADING_1, `${n}. Как это посчитано`));
  }
  const how = [
    `Это прогноз: программа от ${dmy(data.weekId)} неделя за неделей расставляет оставшиеся часы — без окон, не больше ${data.maxPairs} пар в день, с учётом каникул, П/О, графика П/П и дуального обучения.`,
    `Прочитанные часы: ${facts.map(([k, c]) => `${one || facts.length === 1 ? '' : `${groupsN(c)} — `}${FACT[k]}`).join('; ')}.`,
    'Болезни и срывы занятий заранее не учтены. Остаток меньше одного занятия не считается отставанием. В таблице по месяцам неделя отнесена к месяцу, в котором начинается.',
  ];
  const sign = [p(`${data.signature || 'Заместитель директора'} ____________________ /____________________/`, { spacing: { before: 480, after: 60 }, keepLines: true }), p(`Составлено ${dmy(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`)}`, {}, { size: 20, color: C.grey })];
  if (!one) out.push(...how.map(bullet), ...sign);

  // ---------- по группам ----------
  function link(g) { return detail && !one ? { kids: [new InternalHyperlink({ anchor: mark(g.groupId), children: [run(g.code, { size: 19, bold: true, color: '0F6E6A' })] })] } : { t: g.code, b: true }; }
  function group(g, i) {
    const q = g.progress, kind = (k) => g.subjects.filter((x) => (k === 'lesson' ? !['training', 'practice'].includes(x.kind) : x.kind === k));
    const pp = !g.dual && g.practice.diff < 0 ? ` В график нужно добавить ${plural(-g.practice.diff, 'день', 'дня', 'дней')} П/П (${num(noPP(g))} ч).` : '';
    const verdict = g.status === 'late' ? (g.left ? `Группа **не успевает**: к ${dmy(g.end)} останется непрочитанным ${num(q.lostStudy)} ч.${pp}` : `Группа **не успевает**: если поставить всю практику по нагрузке, для пар не хватит дней.${pp}`)
      : `Группа ${g.status === 'tight' ? '**успевает впритык**' : '**успевает**'} ${pp ? 'прочитать теорию и П/О' : 'выполнить план'}.${pp}${g.finish ? ` Последние занятия — ${dmy(finishDay(g))}${g.weeksEarly > 0 ? `, запас ${plural(g.weeksEarly, 'неделя', 'недели', 'недель')}` : ''}.` : ''}`;
    const ahead = (x) => Math.round(x.hoursYear) - x.taught - lostOf(x);
    const row = (name, xs) => { const s = (f) => xs.reduce((n, x) => n + f(x), 0), lost = s(lostOf); return [name, num(s((x) => Math.round(x.hoursYear))), num(s((x) => x.taught)), num(s(ahead)), lost ? { t: num(lost), c: C.late, b: true } : '—']; };
    const kinds = [['Теория', kind('lesson')], ['П/О', kind('training')], ['П/П', kind('practice')]].filter(([, xs]) => xs.length);
    const sorted = [...kind('lesson').sort((a, b) => a.subjectFull.localeCompare(b.subjectFull, 'ru')), ...kind('training'), ...kind('practice')];
    const months = g.months.filter((m) => m.pairs || m.train || m.practice || m.dual), hasDual = months.some((m) => m.dual), hasPP = months.some((m) => m.practice), hasPO = months.some((m) => m.train);
    const tips = reasons(g);
    return [
      h(HeadingLevel.HEADING_1, [new Bookmark({ id: mark(g.groupId), children: [new TextRun(`Группа ${g.code}`)] })], { pageBreakBefore: !(one && i === 0) }),
      p([COURSE_NAMES[g.course], trade(g.program), g.size ? plural(g.size, 'обучающийся', 'обучающихся', 'обучающихся') : '', g.curator ? `куратор ${g.curator}` : ''].filter(Boolean).join(' · '), {}, { color: C.grey, size: 22 }),
      p(verdict), ...[bar(q)].filter(Boolean), barText(q),
      ...(g.lag != null && Math.abs(g.lag) >= 4 ? [p(g.lag > 0 ? `На сегодня отставание от равномерного плана — **${num(g.lag)} ч**.` : `На сегодня опережение равномерного плана — ${num(-g.lag)} ч.`)] : []),
      ...(g.dual ? [p(`Дуальное обучение с ${dmy(g.dual.from)} по ${dmy(g.dual.to)}: на предприятии ${plural(g.dual.days, 'день', 'дня', 'дней')}, ${num(g.dual.hours)} ч, нужно ${num(g.dual.need)} ч.`)] : []),
      table([{ w: 30, t: 'Часы' }, { w: 16, t: 'План на год', a: 'r' }, { w: 16, t: 'Прочитано', a: 'r' }, { w: 18, t: 'Поставим', a: 'r' }, { w: 18, t: 'Не успеем', a: 'r' }], [...kinds.map(([t, xs]) => row(t, xs)), row('Всего', g.subjects)], { sum: true, keep: true, pad: 20 }),
      ...(tips.length ? [h(HeadingLevel.HEADING_2, g.status === 'ok' ? 'На что обратить внимание' : 'Причина и что можно сделать'), ...tips.map(bullet)] : []),
      h(HeadingLevel.HEADING_2, 'По предметам'),
      table([{ w: 50, t: 'Предмет' }, { w: 23, t: 'Преподаватель' }, { w: 8, t: 'План', a: 'r' }, { w: 14, t: 'Прочитано', a: 'r' }, { w: 13, t: 'Поставим', a: 'r' }, { w: 13, t: 'Не\u00a0успеем', a: 'r' }],
        sorted.map((x) => [`${x.subjectFull || x.subject}${g.dual && x.atWork ? ' (на предприятии)' : ''}`, x.teachers.length ? x.teachers.join(', ') : { t: 'нет', c: C.late }, num(x.hoursYear), num(x.taught), num(ahead(x)), x.late ? { t: num(lostOf(x)), c: C.late, b: true } : '—']), { size: 18, pad: 6 }),
      ...(months.length ? [h(HeadingLevel.HEADING_2, 'По месяцам до конца года'),
        table([{ w: 30, t: '' }, ...months.map((m) => ({ w: 12, t: `${MONTHS[+m.month.slice(5) - 1].slice(0, 3)} ${m.month.slice(2, 4)}`, a: 'r' }))],
          [['Пар в лицее', 'pairs', true], ['Дней П/О', 'train', hasPO], ['Дней П/П', 'practice', hasPP], ['Дней на предприятии', 'dual', hasDual]].filter(([, , on]) => on).map(([t, k]) => [t, ...months.map((m) => m[k] || '—')]), { size: 18, keep: true, pad: 14 })] : []),
    ];
  }
  if (detail || one) [...gs].sort((a, b) => courses.indexOf(a.course) - courses.indexOf(b.course) || a.code.localeCompare(b.code, 'ru', { numeric: true })).forEach((g, i) => out.push(...group(g, i)));
  if (one) out.push(h(HeadingLevel.HEADING_2, 'Как это посчитано'), ...how.map(bullet), ...sign);

  const hs = (size, before, after) => ({ run: { font: FONT, size, bold: true, color: '1B1F24' }, paragraph: { spacing: { before, after }, keepNext: true } });
  return new Document({
    creator: 'Kundoluk+ · Расписание', title: `Выполнение учебного плана ${data.year}`, description: '',
    styles: { default: { document: { run: { font: FONT, size: 24 } }, title: hs(36, 0, 80), heading1: hs(28, 300, 120), heading2: hs(24, 160, 70) } },
    numbering: { config: [{ reference: 'dots', levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 400, hanging: 260 } } } }] }] },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1021, bottom: 1021, left: 1134, right: 850 } } },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [run(`Выполнение учебного плана ${data.year} · стр. `, { size: 18, color: C.grey }), new TextRun({ children: [PageNumber.CURRENT, ' из ', PageNumber.TOTAL_PAGES], font: FONT, size: 18, color: C.grey })] })] }) }, children: out }],
  });
}
export const planReportName = (data) => `Выполнение_плана_${data.groups.length === 1 ? data.groups[0].code.replace(/[\\/:*?"<>|\s]+/g, '-') + '_' : ''}${data.weekId}.docx`;
