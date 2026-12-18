// Парсер Excel-расписания ПЛ №3.
// Принимает workbook в формате SheetJS (XLSX.read(..., {cellStyles:true})) — работает и в Node, и в браузере.
//
// Формат листа:
//   строка "Группа <специальность> <код>" (объединённые ячейки) — заголовки групп
//   строка ниже — "наименов. предмета" | "ФИО препод" | "№ каб" для каждой группы
//   колонка "Дни недели" — "14.12.26 Понедельник" (объединена на все пары дня)
//   колонки "Время начало пар" — слева (1 смена) и справа (2 смена, после маркера "2 смена")
//   скрытые колонки содержат старые данные — пропускаются
//   "П/П" в любой паре дня = производственная практика на весь день
//   "П/О" в любой паре дня = производственное обучение на весь день (мастер — из колонки ФИО)
import { clean, parseTime, addMin, isoDate, mondayOf, DAYS, MONTHS_GEN } from './util.js';
import { parseGroupHeader, normSubject, parseTeacher } from './names.js';

const DAY_RE = /(понедельник|вторник|среда|четверг|пятница|суббота)/i;
const DAY_IDX = { понедельник: 0, вторник: 1, среда: 2, четверг: 3, пятница: 4, суббота: 5 };
const KNOWN_TEMPLATES = [
  ['08:00', '09:30', '11:00', '12:25'],
  ['11:25', '13:00', '14:30', '16:00'],
  ['13:00', '14:30', '16:00', '17:25'],
];

function decodeCol(s) { let n = 0; for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }
export function encodeCol(c) { let s = ''; c++; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; }
const ref = (r, c) => encodeCol(c) + (r + 1);

function buildGrid(ws) {
  const cells = new Map();
  let maxR = 0, maxC = 0;
  for (const k of Object.keys(ws)) {
    if (k[0] === '!') continue;
    const m = k.match(/^([A-Z]+)(\d+)$/); if (!m) continue;
    const c = decodeCol(m[1]), r = +m[2] - 1;
    const cell = ws[k];
    if (cell.v == null || cell.v === '') continue;
    const text = clean(cell.w != null ? cell.w : cell.v);
    if (!text && typeof cell.v !== 'number') continue;
    cells.set(r * 4096 + c, { v: cell.v, text });
    if (r > maxR) maxR = r; if (c > maxC) maxC = c;
  }
  const hiddenCols = new Set();
  (ws['!cols'] || []).forEach((col, i) => { if (col && col.hidden) hiddenCols.add(i); });
  const hiddenRows = new Set();
  (ws['!rows'] || []).forEach((row, i) => { if (row && row.hidden) hiddenRows.add(i); });
  const merges = (ws['!merges'] || []).map((m) => ({ r1: m.s.r, c1: m.s.c, r2: m.e.r, c2: m.e.c }));
  const mergeIdx = new Map();
  for (const m of merges) for (let r = m.r1; r <= m.r2; r++) for (let c = m.c1; c <= m.c2; c++) mergeIdx.set(r * 4096 + c, m);
  return {
    maxR, maxC, hiddenCols, hiddenRows, merges,
    raw: (r, c) => cells.get(r * 4096 + c),
    text: (r, c) => (cells.get(r * 4096 + c) || {}).text || '',
    merge: (r, c) => mergeIdx.get(r * 4096 + c),
    visible: (c) => !hiddenCols.has(c),
  };
}

function findWeek(dayLabels, title) {
  // Кандидаты понедельника из меток дней ("14.12.26 Понедельник") — только если день недели совпадает
  const votes = new Map();
  for (const { text, day } of dayLabels) {
    const m = text.match(/(\d{1,2})\.(\d{1,2})\.(\d{2,4})/);
    if (!m) continue;
    let y = +m[3]; if (y < 100) y += 2000;
    const d = new Date(y, +m[2] - 1, +m[1]);
    if ((d.getDay() + 6) % 7 !== day) continue;
    const mon = isoDate(mondayOf(d));
    votes.set(mon, (votes.get(mon) || 0) + 1);
  }
  // Из заголовка: "С 14 ПО 19 декабрь 2026-2027"
  let fromTitle = null;
  const t = (title || '').toLowerCase();
  const tm = t.match(/с\s*(\d{1,2})\s*(?:[а-я]+\s*)?по\s*(\d{1,2})\s*([а-я]+)/);
  if (tm) {
    const mi = MONTHS_GEN.findIndex((mn) => tm[3].startsWith(mn.slice(0, 4)));
    const ym = t.match(/(20\d\d)\s*[-–]\s*(20\d\d)/) || t.match(/(20\d\d)/);
    if (mi >= 0 && ym) {
      const y = ym[2] ? (mi >= 7 ? +ym[1] : +ym[2]) : +ym[1];
      const d = new Date(y, mi, +tm[1]);
      fromTitle = isoDate(mondayOf(d));
    }
  }
  let best = null, bestN = 0;
  for (const [k, n] of votes) if (n > bestN) { best = k; bestN = n; }
  return { weekId: best || fromTitle, fromLabels: best, fromTitle };
}

function templateGuess(known, idx) {
  // known: Map(pairIdx -> time). Ищем известный шаблон, совпадающий хотя бы по одной паре
  for (const tpl of KNOWN_TEMPLATES) {
    let ok = false, bad = false;
    for (const [i, t] of known) { if (tpl[i] === t) ok = true; else if (tpl[i]) bad = true; }
    if (ok && !bad && tpl[idx]) return tpl[idx];
  }
  for (const tpl of KNOWN_TEMPLATES) for (const [i, t] of known) if (tpl[i] === t && tpl[idx]) return tpl[idx];
  // иначе: предыдущая + 90 мин
  let lastI = -1, lastT = null;
  for (const [i, t] of known) if (i < idx && i > lastI) { lastI = i; lastT = t; }
  return lastT ? addMin(lastT, 90 * (idx - lastI)) : null;
}

export function parseSheet(ws, sheetName, opts = {}) {
  const lessonMinutes = opts.lessonMinutes || 80;
  const g = buildGrid(ws);
  const warnings = [];
  const warn = (r, c, msg) => warnings.push({ ref: r == null ? '' : ref(r, c), msg });

  // 1. строка заголовков групп
  let hr = -1;
  for (let r = 0; r <= Math.min(g.maxR, 40) && hr < 0; r++) {
    let n = 0, hasTime = false;
    for (let c = 0; c <= g.maxC; c++) {
      if (!g.visible(c)) continue;
      const t = g.text(r, c);
      if (/^группа(\s|$)/i.test(t)) n++;
      if (/время|дни недели/i.test(t)) hasTime = true;
    }
    if (n >= 2 || (n >= 1 && hasTime)) hr = r;
  }
  if (hr < 0) return { sheet: sheetName, ok: false, error: 'Не найдена строка с заголовками «Группа …»', groups: [], lessons: [], warnings };

  // заголовок листа и «Утверждаю»
  let title = '', approve = '', director = '';
  for (let r = 0; r < hr; r++) for (let c = 0; c <= g.maxC; c++) {
    const t = g.text(r, c);
    if (!title && /расп/i.test(t)) title = t;
    if (/утверждаю/i.test(t)) { approve = t; director = g.text(r + 1, c); }
  }
  let section = '';
  for (let r = 0; r < hr && !section; r++) for (let c = 0; c <= g.maxC; c++) { const t = g.text(r, c); if (/^группы\s/i.test(t)) { section = t; break; } }

  // 2. колонки дня/времени, группы
  let dayCol = 1; const timeCols = []; const starts = [];
  for (let c = 0; c <= g.maxC; c++) {
    const t = g.text(hr, c);
    if (!t) continue;
    if (/дни/i.test(t)) dayCol = c;
    else if (/время/i.test(t)) { if (g.visible(c)) timeCols.push(c); }
    else if (/группа(\s|$)/i.test(t)) { if (g.visible(c)) starts.push(c); else warn(hr, c, `Скрытая группа пропущена: «${t}»`); }
  }
  if (!timeCols.length) timeCols.push(0);
  const bounds = [...new Set([...starts, ...timeCols, dayCol])].sort((a, b) => a - b);

  // 3. строка подписей (предмет/ФИО/каб)
  let lr = hr + 1;
  for (let r = hr + 1; r <= hr + 3; r++) {
    let found = false; for (let c = 0; c <= g.maxC; c++) if (/предмет/i.test(g.text(r, c))) found = true;
    if (found) { lr = r; break; }
  }
  const labelAt = (c) => {
    const m = g.merge(lr, c);
    return m ? g.text(m.r1, m.c1) : g.text(lr, c);
  };

  // 4. первая строка дней + маркеры смен
  const dayLabels = [];
  for (let r = lr + 1; r <= g.maxR; r++) {
    const t = g.text(r, dayCol);
    const m = t.match(DAY_RE);
    if (m) dayLabels.push({ r, text: t, day: DAY_IDX[m[1].toLowerCase()] });
  }
  if (!dayLabels.length) return { sheet: sheetName, ok: false, error: 'Не найдены дни недели в колонке «Дни недели»', groups: [], lessons: [], warnings };
  const firstDayRow = dayLabels[0].r;
  const shiftMarks = [];
  for (let r = lr + 1; r < firstDayRow; r++) for (let c = 0; c <= g.maxC; c++) {
    const m = g.text(r, c).match(/([12])\s*смена/i); if (m) shiftMarks.push({ c, shift: +m[1] });
  }

  // 5. группы
  const groups = [];
  for (const s of starts) {
    const next = bounds.find((b) => b > s);
    const e = next != null ? next - 1 : Math.min(s + 4, g.maxC);
    const subjectCols = [], teacherCols = [], roomCols = [];
    for (let c = s; c <= e; c++) {
      if (!g.visible(c)) continue;
      const lab = labelAt(c);
      if (/предмет/i.test(lab)) subjectCols.push(c);
      else if (/фио|препод/i.test(lab)) teacherCols.push(c);
      else if (/каб/i.test(lab)) roomCols.push(c);
    }
    const head = parseGroupHeader(g.text(hr, s));
    if (!subjectCols.length) { warn(hr, s, `У группы «${head.code}» нет видимой колонки предмета — пропущена`); continue; }
    let shift = null;
    for (const mk of shiftMarks) if (mk.c <= s && (!shift || mk.c >= shift.c)) shift = mk;
    shift = shift ? shift.shift : null;
    let timeCol;
    if (shift === 2) timeCol = timeCols.find((c) => c > s) ?? timeCols[0];
    else timeCol = [...timeCols].reverse().find((c) => c < s) ?? timeCols[0];
    groups.push({ ...head, header: g.text(hr, s), col: s, colEnd: e, subjectCols, teacherCols, roomCols, shift, timeCol, roomStats: {}, slots: [] });
  }

  // 6. дни → строки пар
  const hasLessonContent = (r) => groups.some((grp) => grp.subjectCols.some((c) => g.text(r, c)));
  const days = [];
  dayLabels.forEach((dl, i) => {
    const m = g.merge(dl.r, dayCol);
    let r1 = dl.r, r2;
    if (m && m.r2 > m.r1) { r1 = m.r1; r2 = m.r2; }
    else r2 = Math.min((dayLabels[i + 1] ? dayLabels[i + 1].r - 1 : g.maxR), dl.r + 6);
    if (dayLabels[i + 1] && r2 >= dayLabels[i + 1].r) r2 = dayLabels[i + 1].r - 1;
    const slotRows = [];
    let seenTime = false;
    for (let r = r1; r <= r2; r++) {
      if (g.hiddenRows.has(r)) continue;
      if (timeCols.some((tc) => parseTime(g.text(r, tc)) || parseTime((g.raw(r, tc) || {}).v))) { slotRows.push(r); seenTime = true; continue; }
      // строка после последней пары без времени, но с уроками — дополнительная пара (время подберём по шаблону)
      if (seenTime && hasLessonContent(r)) slotRows.push(r);
    }
    days.push({ ...dl, r1, r2, slotRows });
  });
  // время по колонкам: col -> pairIdx -> Map(time->count)
  const timeObs = new Map();
  for (const tc of timeCols) timeObs.set(tc, new Map());
  for (const d of days) d.slotRows.forEach((r, p) => {
    for (const tc of timeCols) {
      const t = parseTime(g.text(r, tc)) || parseTime((g.raw(r, tc) || {}).v);
      if (!t) continue;
      const mp = timeObs.get(tc); if (!mp.has(p)) mp.set(p, new Map());
      mp.get(p).set(t, (mp.get(p).get(t) || 0) + 1);
    }
  });
  const inferred = new Map();
  const timeFor = (tc, r, p) => {
    const t = parseTime(g.text(r, tc)) || parseTime((g.raw(r, tc) || {}).v);
    if (t) return t;
    const key = tc + ':' + p;
    if (inferred.has(key)) return inferred.get(key);
    const mp = timeObs.get(tc) || new Map();
    let res = null;
    if (mp.has(p)) { let bn = 0; for (const [tt, n] of mp.get(p)) if (n > bn) { bn = n; res = tt; } }
    if (!res) {
      const known = new Map(); for (const [i, m] of mp) { let bt = null, bn = 0; for (const [tt, n] of m) if (n > bn) { bn = n; bt = tt; } known.set(i, bt); }
      res = templateGuess(known, p);
      if (res) warn(null, null, `Колонка ${encodeCol(tc)}: время ${p + 1}-й пары не указано — принято ${res}`);
    }
    inferred.set(key, res);
    return res;
  };

  // значение ячейки с учётом вертикальных объединений внутри блока группы
  const cellText = (r, c, grp) => {
    const t = g.text(r, c);
    if (t) return t;
    const m = g.merge(r, c);
    if (m && m.c1 >= grp.col && m.c2 <= grp.colEnd) return g.text(m.r1, m.c1);
    return '';
  };

  // 7. уроки
  const lessons = [];
  const slotRowSet = new Set(days.flatMap((d) => d.slotRows));
  for (const grp of groups) {
    const slotTimes = new Map(); // pairIdx -> time
    const practiceDays = new Set();
    const trainingDays = new Map(); // day -> { teachers:Set, room, ref, pairs }
    for (const d of days) {
      d.slotRows.forEach((r, p) => {
        const start = timeFor(grp.timeCol, r, p);
        if (start && !slotTimes.has(p)) slotTimes.set(p, start);
        const subs = grp.subjectCols.map((c) => cellText(r, c, grp));
        const teachers = grp.teacherCols.map((c) => cellText(r, c, grp));
        const room = grp.roomCols.map((c) => cellText(r, c, grp)).find(Boolean) || '';
        if (room) grp.roomStats[room] = (grp.roomStats[room] || 0) + 1;
        const filled = subs.map((s, i) => [s, i]).filter(([s]) => s);
        if (!filled.length) {
          const t = teachers.find(Boolean);
          if (t) warn(r, grp.teacherCols[teachers.indexOf(t)], `${grp.code}: преподаватель «${t}» без предмета — пропущено`);
          return;
        }
        if (!start) { warn(r, grp.timeCol, `${grp.code}: не удалось определить время пары`); return; }
        for (const [s, i] of filled) {
          const subj = normSubject(s);
          if (subj.kind === 'practice') { practiceDays.add(d.day); continue; }
          if (subj.kind === 'training') {
            if (!trainingDays.has(d.day)) trainingDays.set(d.day, { teachers: new Set(), rooms: {}, ref: sheetName + '!' + ref(r, grp.subjectCols[i]), pairs: [] });
            const e = trainingDays.get(d.day);
            (filled.length > 1 ? [teachers[i] || teachers[0]] : teachers.filter(Boolean)).forEach((t) => t && e.teachers.add(clean(t)));
            if (room) e.rooms[room] = (e.rooms[room] || 0) + 1;
            e.pairs.push(p + 1);
            continue;
          }
          const tList = filled.length > 1 ? [teachers[i] || teachers[0]] : teachers.filter(Boolean);
          lessons.push({
            groupKey: grp.key, groupCode: grp.code,
            day: d.day, pair: p + 1, start, end: addMin(start, lessonMinutes),
            subject: subj.short, subjectFull: subj.full, subjectRaw: subj.raw, kind: subj.kind,
            teachersRaw: tList.filter(Boolean),
            room, subgroup: filled.length > 1 ? i + 1 : 0,
            ref: sheetName + '!' + ref(r, grp.subjectCols[i]),
          });
        }
      });
      // строки без времени с содержимым
      for (let r = d.r1; r <= d.r2; r++) {
        if (slotRowSet.has(r)) continue;
        const s = grp.subjectCols.map((c) => g.text(r, c)).find(Boolean);
        if (s) warn(r, grp.subjectCols[0], `${grp.code}: «${s}» в строке без времени пары — не импортировано`);
      }
    }
    for (const [day, e] of trainingDays) {
      if (practiceDays.has(day)) continue;
      const others = lessons.filter((l) => l.groupKey === grp.key && l.day === day && !l.allDay);
      if (others.length) warn(null, null, `${grp.code}: в день П/О (${DAYS[day]}) есть другие уроки (${others.map((l) => l.subject).join(', ')}) — П/О считается на весь день, проверьте`);
      const room = Object.entries(e.rooms).sort((a, b) => b[1] - a[1])[0];
      lessons.push({
        groupKey: grp.key, groupCode: grp.code, day, pair: 0, start: null, end: null, allDay: true,
        subject: 'П/О', subjectFull: 'Производственное обучение', subjectRaw: 'П/О', kind: 'training',
        teachersRaw: [...e.teachers], room: room ? room[0] : '', subgroup: 0, ref: e.ref,
      });
    }
    for (const day of practiceDays) {
      lessons.push({
        groupKey: grp.key, groupCode: grp.code, day, pair: 0, start: null, end: null, allDay: true,
        subject: 'П/П', subjectFull: 'Производственная практика', subjectRaw: 'П/П', kind: 'practice',
        teachersRaw: [], room: '', subgroup: 0, ref: sheetName,
      });
    }
    grp.slots = [...slotTimes.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
    const rs = Object.entries(grp.roomStats).sort((a, b) => b[1] - a[1]);
    grp.homeRoom = rs.length && rs[0][1] >= 3 ? rs[0][0] : '';
  }
  // содержимое за пределами дней (после последней строки дня)
  for (const grp of groups) {
    for (let r = lr + 1; r <= g.maxR; r++) {
      if (days.some((d) => r >= d.r1 && r <= d.r2)) continue;
      const s = grp.subjectCols.map((c) => g.text(r, c)).find(Boolean);
      if (s && !/смена|директор|упмр|утверждаю/i.test(s)) warn(r, grp.subjectCols[0], `${grp.code}: «${s}» вне блока дня — не импортировано`);
    }
  }

  const week = findWeek(dayLabels, title);
  if (week.fromLabels && week.fromTitle && week.fromLabels !== week.fromTitle) warn(null, null, `Даты в колонке дней (${week.fromLabels}) не совпадают с заголовком (${week.fromTitle}) — взяты даты из колонки дней`);
  if (!week.fromLabels && week.fromTitle) warn(null, null, `Даты у дней недели не совпадают с днями недели (опечатка в годе?) — неделя взята из заголовка: ${week.fromTitle}`);
  const teacherNames = new Map();
  for (const l of lessons) for (const t of l.teachersRaw) {
    const p = parseTeacher(t); if (!p) continue;
    if (!teacherNames.has(p.key)) teacherNames.set(p.key, { ...p, variants: new Set(), count: 0 });
    const e = teacherNames.get(p.key); e.variants.add(clean(t)); e.count++;
  }
  return {
    sheet: sheetName, ok: true, title, section, approve, director,
    weekId: week.weekId, weekFromTitle: week.fromTitle, weekFromLabels: week.fromLabels,
    days: days.map((d) => ({ day: d.day, label: d.text, pairs: d.slotRows.length })),
    groups: groups.map((x) => ({ code: x.code, key: x.key, name: x.name, header: x.header, shift: x.shift, slots: x.slots, homeRoom: x.homeRoom, order: x.col })),
    lessons,
    teachers: [...teacherNames.values()].map((t) => ({ key: t.key, short: t.short, surname: t.surname, i1: t.i1, i2: t.i2, variants: [...t.variants], count: t.count })),
    warnings,
  };
}

export function parseWorkbook(wb, fileName = '', opts = {}) {
  const sheets = [];
  for (const name of wb.SheetNames) {
    const res = parseSheet(wb.Sheets[name], name, opts);
    res.file = fileName;
    if (res.ok || res.error) sheets.push(res);
  }
  return sheets;
}

export { DAYS };
