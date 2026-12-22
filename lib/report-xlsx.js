// Отчёт преподавателей в Excel: «Итог» + лист на каждого (по датам: что, когда, где) + итоги по группам/предметам.
const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const dm = (d) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const safeName = (s, used) => {
  let n = String(s).replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 28) || 'Лист';
  let k = n, i = 2; while (used.has(k.toLowerCase())) k = `${n.slice(0, 25)} ${i++}`;
  used.add(k.toLowerCase()); return k;
};
const head = (ws, row) => { const r = ws.getRow(row); r.font = { bold: true }; r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF2EF' } }; r.alignment = { vertical: 'middle', wrapText: true }; };

export async function buildTeacherReport(ExcelJS, reports, { from, to, title = 'Часы преподавателей' } = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Kundoluk+ · Расписание';
  const period = from || to ? `${from ? dm(from) : '…'} – ${to ? dm(to) : '…'}` : 'весь период';
  const used = new Set(['итог']);
  // Итог
  const sum = wb.addWorksheet('Итог', { views: [{ state: 'frozen', ySplit: 3 }] });
  sum.getCell('A1').value = `${title}, ${period}`; sum.getCell('A1').font = { bold: true, size: 14 };
  sum.getRow(3).values = ['Преподаватель', 'Занятий', 'Часов', 'Групп', 'Предметы и часы'];
  head(sum, 3);
  sum.columns = [{ width: 30 }, { width: 10 }, { width: 10 }, { width: 8 }, { width: 90 }];
  let r = 4;
  for (const rep of reports) {
    sum.getRow(r).values = [rep.teacher.full || rep.teacher.short, rep.lessons, rep.hours, new Set(rep.rows.map((x) => x.group)).size,
      rep.byGroupSubject.map((x) => `${x.group} ${x.subject} — ${x.hours} ч`).join('; ')];
    sum.getRow(r).alignment = { vertical: 'top', wrapText: true };
    r++;
  }
  sum.getRow(r).values = ['Всего', reports.reduce((a, x) => a + x.lessons, 0), reports.reduce((a, x) => a + x.hours, 0)];
  sum.getRow(r).font = { bold: true };
  // по преподавателю
  for (const rep of reports) {
    const ws = wb.addWorksheet(safeName(rep.teacher.short, used), { views: [{ state: 'frozen', ySplit: 4 }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    ws.getCell('A1').value = rep.teacher.full || rep.teacher.short; ws.getCell('A1').font = { bold: true, size: 14 };
    ws.getCell('A2').value = `${period} · занятий ${rep.lessons} · часов ${rep.hours}`;
    ws.getRow(4).values = ['Дата', 'День', 'Пара', 'Время', 'Группа', 'Предмет', 'Часы', 'Кабинет', 'Примечание'];
    head(ws, 4);
    ws.columns = [{ width: 12 }, { width: 5 }, { width: 6 }, { width: 13 }, { width: 18 }, { width: 46 }, { width: 7 }, { width: 10 }, { width: 34 }];
    let i = 5, month = '';
    for (const x of rep.rows) {
      const mo = x.date.slice(0, 7);
      if (mo !== month) { month = mo; const mh = rep.byMonth.find((m) => m.month === mo); ws.getRow(i).values = [`${MONTHS[+mo.slice(5) - 1]} ${mo.slice(0, 4)}`, '', '', '', '', '', mh ? mh.hours : '']; ws.getRow(i).font = { bold: true, color: { argb: 'FF0F6B5C' } }; i++; }
      ws.getRow(i).values = [dm(x.date), DAYS[x.day] || '', x.pair || '', x.start ? `${x.start}–${x.end || ''}` : '', x.group + (x.joint ? ` + ${x.joint}` : ''), x.subject, x.cancelled ? 0 : x.hours, x.room || '', [x.cancelled ? 'не проведено' : '', x.note].filter(Boolean).join('; ')];
      if (x.cancelled) ws.getRow(i).font = { color: { argb: 'FF9AA3AB' }, strike: true };
      i++;
    }
    i++;
    ws.getRow(i).values = ['Итого по группам и предметам']; ws.getRow(i).font = { bold: true }; i++;
    ws.getRow(i).values = ['', '', '', '', 'Группа', 'Предмет', 'Часы', 'Занятий', 'Период']; head(ws, i); i++;
    for (const g of rep.byGroupSubject) { ws.getRow(i).values = ['', '', '', '', g.group, g.subject, g.hours, g.lessons, `${dm(g.first)} – ${dm(g.last)}`]; i++; }
    ws.getRow(i).values = ['', '', '', '', 'Всего', '', rep.hours, rep.lessons]; ws.getRow(i).font = { bold: true };
  }
  return wb;
}

// Отчёт по группам: «Итог» (группы × месяцы) + лист на группу (предметы × месяцы: занятий и часов)
export async function buildGroupReport(ExcelJS, rep, { from, to } = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Kundoluk+ · Расписание';
  const period = from || to ? `${from ? dm(from) : '…'} – ${to ? dm(to) : '…'}` : 'весь период';
  const ms = rep.months, mName = (m) => `${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}`;
  const used = new Set(['итог']);
  const page = { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  const line = { style: 'thin', color: { argb: 'FFD5DCE0' } }, border = { top: line, left: line, bottom: line, right: line };
  // общая таблица: первые столбцы + по два столбца (занятий, часов) на месяц и «Всего»
  const table = (ws, top, leftHead, rows, totalLabel, tail) => {
    const L = leftHead.length, r1 = ws.getRow(top), r2 = ws.getRow(top + 1);
    leftHead.forEach((h, i) => { r1.getCell(i + 1).value = h; ws.mergeCells(top, i + 1, top + 1, i + 1); });
    [...ms.map(mName), 'Всего'].forEach((h, i) => { const c = L + 1 + i * 2; r1.getCell(c).value = h; r2.getCell(c).value = 'занятий'; r2.getCell(c + 1).value = 'часов'; ws.mergeCells(top, c, top, c + 1); });
    const n = L + (ms.length + 1) * 2 + (tail ? 1 : 0);
    if (tail) { r1.getCell(n).value = tail; ws.mergeCells(top, n, top + 1, n); }
    head(ws, top); head(ws, top + 1);
    for (const r of [r1, r2]) r.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    const first = top + 2, last = first + rows.length - 1, col = (c) => ws.getColumn(c).letter;
    rows.forEach((x, i) => {
      const r = ws.getRow(first + i);
      x.left.forEach((v, j) => { r.getCell(j + 1).value = v; });
      ms.forEach((m, j) => { const c = x.months[m]; if (c && c.lessons) { r.getCell(L + 1 + j * 2).value = c.lessons; r.getCell(L + 2 + j * 2).value = c.hours; } });
      for (const k of [0, 1]) r.getCell(L + 1 + ms.length * 2 + k).value = { formula: ms.map((_, j) => col(L + 1 + j * 2 + k) + (first + i)).join('+'), result: k ? x.hours : x.lessons };
      if (tail) r.getCell(n).value = x.tail || '';
      r.alignment = { vertical: 'top', wrapText: true };
    });
    const t = ws.getRow(last + 1); t.getCell(1).value = totalLabel; t.font = { bold: true };
    for (let c = L + 1; c <= L + (ms.length + 1) * 2; c++) { const j = Math.floor((c - L - 1) / 2), k = (c - L - 1) % 2; t.getCell(c).value = { formula: `SUM(${col(c)}${first}:${col(c)}${last})`, result: rows.reduce((a, x) => a + (j < ms.length ? ((x.months[ms[j]] || {})[k ? 'hours' : 'lessons'] || 0) : k ? x.hours : x.lessons), 0) }; }
    for (let r = top; r <= last + 1; r++) for (let c = 1; c <= n; c++) ws.getRow(r).getCell(c).border = border;
    for (let c = L + 1; c <= L + (ms.length + 1) * 2; c++) ws.getColumn(c).width = 9;
    return n;
  };
  const sum = wb.addWorksheet('Итог', { views: [{ state: 'frozen', xSplit: 1, ySplit: 4 }], pageSetup: page });
  sum.getCell('A1').value = `Проведённые уроки по группам и месяцам, ${period}`; sum.getCell('A1').font = { bold: true, size: 14 };
  sum.getColumn(1).width = 18;
  if (!rep.groups.length) { sum.getCell('A3').value = 'Нет занятий за период'; return wb; }
  table(sum, 3, ['Группа'], rep.groups.map((g) => ({ left: [g.code], months: g.total, lessons: g.lessons, hours: g.hours })), 'Всего');
  for (const g of rep.groups) {
    const ws = wb.addWorksheet(safeName(g.code, used), { views: [{ state: 'frozen', xSplit: 1, ySplit: 5 }], pageSetup: page });
    ws.getCell('A1').value = `Группа ${g.code}`; ws.getCell('A1').font = { bold: true, size: 14 };
    ws.getCell('A2').value = [g.name, period].filter(Boolean).join(' · ');
    ws.getColumn(1).width = 46;
    const n = table(ws, 4, ['Предмет'], g.subjects.map((x) => ({ left: [x.subject + (x.subgroup ? ` (${x.subgroup} п/г)` : '')], months: x.months, lessons: x.lessons, hours: x.hours, tail: x.teachers.map((t) => (x.teachers.length > 1 ? `${t.name} (${t.hours} ч)` : t.name)).join(', ') + (x.cancelled ? `; не проведено: ${x.cancelled}` : '') })), 'Всего', 'Преподаватели');
    ws.getColumn(n).width = 40;
  }
  return wb;
}
