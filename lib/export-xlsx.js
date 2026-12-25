// Экспорт расписания в Excel в формате лицея (как исходные файлы): лист на каждый раздел,
// группы колонками «предмет | ФИО | каб», дни строками, 1 и 2 смена со своими колонками времени.
// ExcelJS передаётся параметром: в Node — import, в браузере — window.ExcelJS.
import { DAYS, parseIso, addDays, MONTHS_GEN, toMin, pad } from './util.js';

const thin = { style: 'thin', color: { argb: 'FF7F7F7F' } };
const border = { top: thin, left: thin, bottom: thin, right: thin };
const font = (o = {}) => ({ name: 'Times New Roman', size: 10, ...o });

export function titleOf(weekId) {
  const a = parseIso(weekId), b = parseIso(addDays(weekId, 5));
  const y1 = a.getMonth() >= 7 ? a.getFullYear() : a.getFullYear() - 1;
  const m = a.getMonth() === b.getMonth() ? `${a.getDate()} ПО ${b.getDate()} ${MONTHS_GEN[b.getMonth()]}` : `${a.getDate()} ${MONTHS_GEN[a.getMonth()]} ПО ${b.getDate()} ${MONTHS_GEN[b.getMonth()]}`;
  return `РАСПИСАНИЕ УРОКОВ С ${m} ${y1}-${y1 + 1} учебного года`;
}

const PAGE = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, paperSize: 9 };
const tShortOf = (dir) => new Map(dir.teachers.map((t) => [t.id, t.short]));
// группы, у которых есть занятия, — по разделам (листам)
function sectionsOf(dir, lessons) {
  const activeIds = new Set(lessons.map((l) => l.groupId)), sections = new Map();
  for (const g of dir.groups.filter((x) => activeIds.has(x.id)).sort((a, b) => (a.sectionOrder ?? 99) - (b.sectionOrder ?? 99) || (a.order ?? 0) - (b.order ?? 0) || a.code.localeCompare(b.code))) {
    const k = g.section || 'Группы'; if (!sections.has(k)) sections.set(k, []); sections.get(k).push(g);
  }
  return sections;
}
function sheetName(section, used) {
  let name = section.replace(/[\\/?*[\]:]/g, ' ').replace(/группы\s*/i, '').replace(/годичного образования/i, 'год. обр.').replace(/\s+/g, ' ').trim().slice(0, 28) || 'Лист';
  while (used.has(name)) name += '_'; used.add(name); return name;
}
export async function buildWorkbook(ExcelJS, { weekId, lessons, dir, settings }) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'Kundoluk+ Расписание';
  const used = new Set(), tShort = tShortOf(dir);
  for (const [section, gs] of sectionsOf(dir, lessons)) {
    const ws = wb.addWorksheet(sheetName(section, used), { pageSetup: { ...PAGE, fitToHeight: 1 } });
    const { hr } = drawWeek(ws, 0, { weekId, lessons, gs, section, dir, settings, tShort });
    ws.views = [{ state: 'frozen', xSplit: 2, ySplit: hr + 1 }];
  }
  if (!wb.worksheets.length) wb.addWorksheet('Пусто');
  return wb;
}
// Месяц одним файлом: лист на раздел, недели — одна под другой, каждая печатается на своей странице.
//   weeks = [{ weekId, lessons, source: 'published' | 'draft' | null }]; первый лист — что вошло
export async function buildMonthWorkbook(ExcelJS, { month, weeks, dir, settings }) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'Kundoluk+ Расписание';
  const used = new Set(['содержание']), tShort = tShortOf(dir), full = weeks.filter((w) => w.lessons.length);
  const name = `${MONTHS_NOM[+month.slice(5) - 1]} ${month.slice(0, 4)}`, toc = wb.addWorksheet('Содержание', { pageSetup: { ...PAGE, orientation: 'portrait', fitToHeight: 1 } });
  toc.columns = [{ width: 30 }, { width: 20 }, { width: 14 }, { width: 40 }];
  toc.getCell('A1').value = `Расписание на ${name}`; toc.getCell('A1').font = font({ size: 16, bold: true });
  toc.getCell('A2').value = settings.schoolName || ''; toc.getCell('A2').font = font({ size: 12 });
  toc.getRow(4).values = ['Неделя', 'Откуда', 'Занятий', 'Примечание'];
  weeks.forEach((w, i) => { toc.getRow(5 + i).values = [`${dm(w.weekId)} – ${dm(addDays(w.weekId, 5))}`, { published: 'опубликовано', draft: 'черновик' }[w.source] || '—', w.lessons.length || '', w.lessons.length ? '' : 'нет занятий: каникулы или неделя ещё не составлена']; });
  for (let r = 4; r < 5 + weeks.length; r++) for (let c = 1; c <= 4; c++) { const x = toc.getCell(r, c); x.border = border; x.font = font({ size: 11, bold: r === 4 }); x.alignment = { wrapText: true, vertical: 'middle' }; if (r === 4) x.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDDEBF7' } }; }
  let row = 6 + weeks.length; toc.getCell(row++, 1).value = 'Листы:';
  for (const [section, gs] of sectionsOf(dir, full.flatMap((w) => w.lessons))) {
    const ws = wb.addWorksheet(sheetName(section, used), { pageSetup: { ...PAGE, fitToHeight: 0 } }); let o = 0;
    full.forEach((w, i) => { const { next } = drawWeek(ws, o, { weekId: w.weekId, lessons: w.lessons, gs, section, dir, settings, tShort }); if (i < full.length - 1) ws.getRow(next).addPageBreak(); o = next + 1; });
    ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 0 }];
    toc.getCell(row, 1).value = { text: ws.name, hyperlink: `#'${ws.name}'!A1` }; toc.getCell(row, 1).font = font({ size: 11, underline: true, color: { argb: 'FF0F6E6A' } }); toc.getCell(row++, 2).value = `групп: ${gs.length}`;
  }
  return wb;
}
const dm = (d) => `${d.slice(8)}.${d.slice(5, 7)}`;
const MONTHS_NOM = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];

// Нарисовать неделю на листе, начиная со строки o + 1; вернуть строку шапки и последнюю занятую строку
function drawWeek(ws, o, { weekId, lessons, gs, section, dir, settings, tShort }) {
  // шаблоны времени: первый — слева, остальные — колонка справа (2 смена)
  const tplKey = (g) => (g.slots || [])[0] || '';
  const leftTpl = tplKey(gs[0]);
  const left = gs.filter((g) => tplKey(g) === leftTpl);
  const right = gs.filter((g) => tplKey(g) !== leftTpl);
  const ordered = [...left, ...right];
  const nRows = Math.max(1, ...gs.map((g) => (g.slots || []).length));
  const lt = left[0].slots || [];
  const rt = right[0] ? right[0].slots || [] : [];

  let col = 3; const gcol = new Map();
  for (const g of ordered) { gcol.set(g.id, col); col += 3; }
  const rightTimeCol = right.length ? col : null;
  const lastCol = rightTimeCol || col - 1;

  ws.getColumn(1).width = 8; ws.getColumn(2).width = 8;
  for (const g of ordered) { const c = gcol.get(g.id); ws.getColumn(c).width = 12; ws.getColumn(c + 1).width = 15; ws.getColumn(c + 2).width = 6.5; }
  if (rightTimeCol) ws.getColumn(rightTimeCol).width = 8;

  ws.mergeCells(o + 1, 1, o + 1, Math.max(lastCol - 4, 3));
  ws.getCell(o + 1, 1).value = titleOf(weekId);
  ws.getCell(o + 1, 1).font = font({ size: 14, bold: true });
  ws.getCell(o + 1, lastCol - 2).value = settings.approve || '"Утверждаю" Директор';
  ws.getCell(o + 2, lastCol - 2).value = settings.director || '';
  ws.getCell(o + 1, lastCol - 2).font = font({ bold: true }); ws.getCell(o + 2, lastCol - 2).font = font();
  ws.getCell(o + 3, 1).value = section; ws.getCell(o + 3, 1).font = font({ size: 12, bold: true, italic: true });

  const hr = o + 5;
  ws.getCell(hr, 1).value = 'Время начало пар'; ws.getCell(hr, 2).value = 'Дни недели';
  for (const g of ordered) {
    const c = gcol.get(g.id);
    ws.mergeCells(hr, c, hr, c + 2);
    ws.getCell(hr, c).value = `Группа ${g.name ? g.name + ' ' : ''}${g.code}`;
    ws.getCell(hr + 1, c).value = 'наименов. предмета'; ws.getCell(hr + 1, c + 1).value = 'ФИО препод'; ws.getCell(hr + 1, c + 2).value = '№ каб';
  }
  if (rightTimeCol) ws.getCell(hr, rightTimeCol).value = 'Время начало пар';
  if (right.length) {
    ws.getCell(hr + 2, gcol.get(left[0].id)).value = '1 смена';
    ws.getCell(hr + 2, gcol.get(right[0].id)).value = '2 смена';
  }
  for (let c = 1; c <= lastCol; c++) for (const r of [hr, hr + 1]) {
    const cell = ws.getCell(r, c);
    cell.font = font({ bold: r === hr, size: r === hr ? 10 : 8 }); cell.border = border;
    cell.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: r === hr ? 'FFDDEBF7' : 'FFF2F2F2' } };
  }
  ws.getRow(hr).height = 42;
  for (let c = 1; c <= lastCol; c++) ws.getCell(hr + 2, c).font = font({ bold: true, italic: true });

  let r = hr + 3;
  const byKey = new Map();
  for (const l of lessons) {
    const k = l.groupId + '|' + l.day;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(l);
  }
  for (let d = 0; d < 6; d++) {
    const r1 = r;
    ws.mergeCells(r1, 2, r1 + nRows - 1, 2);
    const date = parseIso(addDays(weekId, d));
    ws.getCell(r1, 2).value = `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${String(date.getFullYear()).slice(2)} ${DAYS[d]}`;
    ws.getCell(r1, 2).alignment = { textRotation: 90, vertical: 'middle', horizontal: 'center', wrapText: true };
    ws.getCell(r1, 2).font = font({ bold: true });
    for (let i = 0; i < nRows; i++) {
      ws.getCell(r1 + i, 1).value = (lt[i] || '').replace(':', '-');
      if (rightTimeCol) ws.getCell(r1 + i, rightTimeCol).value = (rt[i] || '').replace(':', '-');
    }
    for (const g of ordered) {
      const c = gcol.get(g.id);
      const ls = byKey.get(g.id + '|' + d) || [];
      const practice = ls.find((l) => l.allDay);
      if (practice && practice.kind === 'training') { // П/О — весь день: предмет | мастер | кабинет
        const names = (practice.teacherIds || []).map((id) => ((dir.teachers || []).find((t) => t.id === id) || {}).short).filter(Boolean).join(', ');
        [[0, 'П/О'], [1, names], [2, practice.room || '']].forEach(([k, v]) => {
          ws.mergeCells(r1, c + k, r1 + nRows - 1, c + k);
          const cell = ws.getCell(r1, c + k);
          cell.value = v; cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }; cell.font = font({ bold: k === 0 });
        });
        continue;
      }
      if (practice) {
        ws.mergeCells(r1, c, r1 + nRows - 1, c + 2);
        ws.getCell(r1, c).value = 'П/П — производственная практика';
        ws.getCell(r1, c).alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        ws.getCell(r1, c).font = font({ italic: true, bold: true });
        ws.getCell(r1, c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
        continue;
      }
      const slots = g.slots || [];
      const rowOf = (l) => {
        let i = slots.indexOf(l.start);
        if (i < 0) { let best = 1e9; slots.forEach((s, k) => { const dd = Math.abs(toMin(s) - toMin(l.start)); if (dd < best) { best = dd; i = k; } }); }
        return i < 0 ? 0 : i;
      };
      const cells = new Map();
      for (const l of ls.sort((a, b) => (a.subgroup || 0) - (b.subgroup || 0))) {
        const i = rowOf(l);
        if (!cells.has(i)) cells.set(i, []);
        cells.get(i).push(l);
      }
      for (const [i, arr] of cells) {
        const sub = arr.map((l) => l.subject + (l.subgroup ? ` (${l.subgroup})` : '')).join(' / ');
        const tch = arr.map((l) => (l.teacherIds || []).map((t) => tShort.get(t) || '').join(', ')).join(' / ');
        const room = [...new Set(arr.map((l) => l.room).filter(Boolean))].join(' / ');
        ws.getCell(r1 + i, c).value = sub; ws.getCell(r1 + i, c + 1).value = tch; ws.getCell(r1 + i, c + 2).value = room;
      }
    }
    for (let i = 0; i < nRows; i++) for (let c = 1; c <= lastCol; c++) {
      const cell = ws.getCell(r1 + i, c);
      cell.border = border;
      if (!cell.font || !cell.font.bold) cell.font = font({ bold: c === 1 || c === rightTimeCol });
      if (!cell.alignment) cell.alignment = { vertical: 'middle', wrapText: true, horizontal: c === 1 || c === rightTimeCol ? 'center' : 'left' };
    }
    r += nRows;
    // разделитель
    ws.getRow(r).height = 5; r++;
  }
  ws.getCell(r + 1, Math.max(3, Math.floor(lastCol / 2))).value = `${settings.signature || 'Заместитель директора по УПМР'} ________________`;
  ws.getCell(r + 1, Math.max(3, Math.floor(lastCol / 2))).font = font({ size: 11 });
  return { hr, next: r + 2 };
}
