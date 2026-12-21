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
