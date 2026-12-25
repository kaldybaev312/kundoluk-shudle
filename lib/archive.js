// Архив: как реально прошли занятия (бумажное расписание, Kundoluk по неделям, ручные правки).
// Из архива считаются прочитанные часы, отчёты преподавателей по датам и предложения настроек.
import { nameKey } from './pl3.js';
import { normSubject } from './names.js';
import { resolveSubject, abbrevScore } from './kdmatch.js';
import { uid, weekIdOf, parseIso, isoDate, clean } from './util.js';

const iso = (s) => {
  const t = clean(s);
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
};
export const dayOfIso = (d) => (parseIso(d).getDay() + 6) % 7; // 0 = Пн

// ---------- разбор источников → «сырые» занятия ----------
// raw: { date, pair, group, gradeId?, subject, subjectPaper?, teacher, hours, joint?, note? }

// JSON «schedule-paper/1» (бумажное расписание, переписанное в файл)
export function parsePaperJson(j) {
  if (!j || !Array.isArray(j.lessons)) throw new Error('Не тот файл: нет списка lessons');
  const ids = j.groups || {};
  return j.lessons.map((l) => ({
    date: iso(l.date), pair: +l.order || +l.pair || 0, group: clean(l.group), gradeId: ids[clean(l.group)] || null,
    subject: clean(l.subject || l.subjectPaper), subjectPaper: clean(l.subjectPaper || ''), teacher: clean(l.teacher),
    hours: +l.hours || +j.hoursPerPair || 2, joint: clean(l.jointGroup || '') || null, jointGradeId: l.jointGroup ? ids[clean(l.jointGroup)] || null : null, note: clean(l.note || ''),
  })).filter((l) => l.date && l.group);
}

// Лист «Все занятия» из Excel (те же колонки): Дата, День, Порядок, Группа, Предмет, На бумаге, Преподаватель, Часы, Вместе с, Примечание
export function parseArchiveRows(rows) {
  const head = (rows[0] || []).map((x) => clean(x).toLowerCase());
  const col = (...names) => head.findIndex((h) => names.some((n) => h.startsWith(n)));
  const c = { date: col('дата'), pair: col('порядок', 'пара', '№'), group: col('группа'), subject: col('предмет'), paper: col('на бумаге'), teacher: col('преподаватель'), hours: col('часы'), joint: col('вместе'), note: col('примеч') };
  if (c.date < 0 || c.group < 0 || c.subject < 0) throw new Error('Нужен лист с колонками «Дата», «Группа», «Предмет», «Преподаватель»');
  const out = [];
  for (const r of rows.slice(1)) {
    const v = (k) => (c[k] >= 0 ? r[c[k]] : null);
    let d = v('date');
    if (typeof d === 'number') { const x = new Date(Math.round((d - 25569) * 86400000)); d = x.toISOString().slice(0, 10); }
    const date = iso(d instanceof Date ? isoDate(d) : d);
    if (!date || !clean(v('group'))) continue;
    out.push({ date, pair: +v('pair') || 0, group: clean(v('group')), gradeId: null, subject: clean(v('subject')), subjectPaper: clean(v('paper') || ''), teacher: clean(v('teacher')), hours: +v('hours') || 2, joint: clean(v('joint') || '') || null, note: clean(v('note') || '') });
  }
  return out;
}

// Kundoluk: journal/GetStaffJournalScheduleWeekly (уроки недели по преподавателям) → сырые занятия
export function parseKdWeek(rows, weekId) {
  const out = [];
  const seen = new Set();
  for (const s of rows || []) {
    const date = iso(String(s.lessonDay || '').slice(0, 10));
    if (!date || weekIdOf(parseIso(date)) !== weekId) continue;
    const k = [date, s.gradeId, s.lesson, s.subjectId, s.staffId, s.subjectGroupId || ''].join('|');
    if (seen.has(k)) continue; seen.add(k);
    const bell = /(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})/.exec(String(s.bell || s.bellName || ''));
    out.push({ date, pair: +s.lesson || 0, group: clean(String(s.gradeName || '').replace(/\s+\d\.\d\s+\d{4}\s*$/, '')), gradeId: s.gradeId || null, subject: clean(s.subjectName), subjectPaper: '', teacher: clean(s.staffName), staffId: s.staffId || null, subjectId: s.subjectId || null,
      subgroup: s.subjectGroupName ? (/2/.test(s.subjectGroupName) ? 2 : 1) : 0, room: clean(s.roomName || ''), start: bell ? bell[1].padStart(5, '0') : null, end: bell ? bell[2].padStart(5, '0') : null, hours: 2, note: 'Kundoluk' });
  }
  return out;
}

// ---------- сопоставление с группами, преподавателями и строками нагрузки ----------
export function makeMatcher(dir, loadRows) {
  const gByKd = new Map(), gByCode = new Map();
  for (const g of dir.groups) { if (g.kundolukId) gByKd.set(g.kundolukId, g); gByCode.set(clean(g.code).toLowerCase(), g); if (g.kundolukName) gByCode.set(clean(g.kundolukName).replace(/\s+\d\.\d\s+\d{4}\s*$/, '').toLowerCase(), g); }
  for (const [alias, id] of Object.entries(dir.groupAliases || {})) { const g = dir.groups.find((x) => x.id === id); if (g) gByCode.set(clean(alias).toLowerCase(), g); }
  const tFull = new Map(), tShort = new Map(), tSur = new Map(), tKd = new Map();
  const add = (m, k, t) => { if (!k) return; if (!m.has(k)) m.set(k, t); else if (m.get(k) !== t) m.set(k, null); };
  for (const t of dir.teachers) {
    if (t.kundolukId) tKd.set(t.kundolukId, t);
    for (const n of [t.full, t.short]) { const k = nameKey(n); if (!k) continue; add(tFull, k, t); add(tShort, k.split(' ').slice(0, 2).join(' '), t); add(tSur, k.split(' ')[0], t); }
  }
  const aliasT = new Map(Object.entries(dir.teacherAliases || {}).map(([k, v]) => [nameKey(k) || k, v]));
  const teacherOf = (name, staffId) => {
    if (staffId && tKd.has(staffId)) return tKd.get(staffId);
    const k = nameKey(name); if (!k) return null;
    if (aliasT.has(k)) return dir.teachers.find((t) => t.id === aliasT.get(k)) || null;
    return tFull.get(k) || tShort.get(k.split(' ').slice(0, 2).join(' ')) || (k.split(' ').length === 1 ? tSur.get(k) : null) || null;
  };
  const groupOf = (name, gradeId) => (gradeId && gByKd.get(gradeId)) || gByCode.get(clean(name).toLowerCase()) || null;
  const rowsByG = new Map();
  for (const r of loadRows) { if (!rowsByG.has(r.groupId)) rowsByG.set(r.groupId, []); rowsByG.get(r.groupId).push(r); }
  const memo = dir.archiveSubjectMap || {};
  const rowOf = (g, subject, teacherId, hours) => {
    const rows = rowsByG.get(g.id) || [];
    if (!rows.length) return null;
    const mk = g.id + '|' + clean(subject).toLowerCase();
    if (memo[mk] && rows.some((r) => r.id === memo[mk])) return rows.find((r) => r.id === memo[mk]);
    const s = normSubject(subject);
    const kind = /практик/i.test(subject) || (hours >= 6 && /п\/п/i.test(subject)) ? 'practice' : /производственн\w* обучен|^п\/о$/i.test(subject) ? 'training' : s.kind;
    const full = (r) => clean(r.subjectFull || r.subject).toLowerCase();
    const exact = rows.filter((r) => full(r) === clean(subject).toLowerCase() || clean(r.subject).toLowerCase() === clean(subject).toLowerCase());
    if (exact.length) return exact.find((r) => (r.teacherIds || []).includes(teacherId)) || exact[0];
    // «Охрана труда» ↔ «Охрана труда и производственная экология», «Англ.яз.» ↔ «Иностранный язык» и т. п.
    const near = rows.filter((r) => r.kind === kind && [r.subjectFull, r.subject].some((n) => n && (abbrevScore(n, subject) === 1 || abbrevScore(subject, n) === 1)));
    if (near.length) return near.find((r) => (r.teacherIds || []).includes(teacherId)) || (near.length === 1 ? near[0] : null) || near[0];
    const res = resolveSubject({ subj: { ...s, kind }, teacherId, rows });
    if (res.rowId && res.rowId !== 'auto' && ['exact', 'abbr', 'teacher', 'other-teacher'].includes(res.how)) return rows.find((r) => r.id === res.rowId) || null;
    return null;
  };
  return { teacherOf, groupOf, rowOf };
}

// сырое занятие → занятие архива (с id групп/преподавателей/строк нагрузки). Совместное — две записи (у каждой группы своя строка).
export function toArchiveLessons(raw, m, src) {
  const out = [];
  for (const x of raw) {
    const t = m.teacherOf(x.teacher, x.staffId);
    const mk = (groupName, gradeId, jointOf) => {
      const g = m.groupOf(groupName, gradeId);
      const r = g ? m.rowOf(g, x.subject, t && t.id, x.hours) : null;
      return { id: uid('A'), date: x.date, day: dayOfIso(x.date), pair: x.pair, start: x.start || null, end: x.end || null, groupId: g ? g.id : null, group: groupName, subject: r ? r.subject : x.subject, subjectFull: x.subject, subjectPaper: x.subjectPaper || '',
        kind: r ? r.kind : (x.hours >= 6 ? (/практик/i.test(x.subject) ? 'practice' : 'training') : 'lesson'), teacherIds: t ? [t.id] : [], teacher: x.teacher, hours: x.hours, subgroup: x.subgroup || 0, room: x.room || '', loadRowId: r ? r.id : null, jointOf: jointOf || null, note: x.note || '', src };
    };
    const a = mk(x.group, x.gradeId, null);
    out.push(a);
    if (x.joint) out.push({ ...mk(x.joint, x.jointGradeId, a.id), jointWith: x.group });
  }
  return out;
}

// повторное сопоставление (после того как добавили преподавателя/группу или указали соответствие)
export function rematch(lessons, m) {
  let changed = 0;
  for (const l of lessons) {
    if (l.locked) continue;
    const before = JSON.stringify([l.groupId, l.teacherIds, l.loadRowId]);
    const g = l.groupId ? { id: l.groupId } : m.groupOf(l.group, null);
    if (g && !l.groupId) l.groupId = g.id;
    if (!l.manualTeacher) { const t = m.teacherOf(l.teacher, null); if (t) l.teacherIds = [t.id]; }
    if (g && !l.manualRow) { const r = m.rowOf(g, l.subjectFull || l.subject, l.teacherIds[0], l.hours); if (r) { l.loadRowId = r.id; l.subject = r.subject; l.kind = r.kind; } }
    if (JSON.stringify([l.groupId, l.teacherIds, l.loadRowId]) !== before) changed++;
  }
  return changed;
}

// ---------- сводки ----------
export function archiveStats(lessons) {
  const own = lessons.filter((l) => !l.jointOf);
  return {
    lessons: lessons.length, hours: lessons.filter((l) => !l.cancelled).reduce((s, l) => s + (+l.hours || 0), 0),
    teacherHours: own.filter((l) => !l.cancelled).reduce((s, l) => s + (+l.hours || 0), 0),
    noGroup: lessons.filter((l) => !l.groupId).length,
    noTeacher: lessons.filter((l) => !l.teacherIds.length && l.kind !== 'practice').length,
    noRow: lessons.filter((l) => l.groupId && !l.loadRowId).length,
  };
}

// часы по строкам нагрузки за недели < untilWeek
// hoursOf — сколько часов засчитать за занятие (день П/П — по часам, которые задал завуч, а не по 6 ч с бумаги)
export function hoursByRow(weeks, untilWeek, hoursOf = (l) => +l.hours || 0) {
  const m = new Map();
  for (const w of weeks) { if (untilWeek && w.weekId >= untilWeek) continue; for (const l of w.lessons) if (l.loadRowId && !l.cancelled) m.set(l.loadRowId, (m.get(l.loadRowId) || 0) + hoursOf(l)); }
  return m;
}

// Отчёт преподавателя: занятия по датам + итоги по группам/предметам и по месяцам
export function teacherReport(items) {
  const rows = [...items].sort((a, b) => a.date.localeCompare(b.date) || (a.pair || 0) - (b.pair || 0) || String(a.group).localeCompare(String(b.group)));
  const byGS = new Map(), byMonth = new Map();
  let hours = 0;
  for (const r of rows) {
    if (r.cancelled) continue;
    hours += r.hours;
    const k = r.group + '|' + r.subject;
    if (!byGS.has(k)) byGS.set(k, { group: r.group, subject: r.subject, lessons: 0, hours: 0, first: r.date, last: r.date });
    const x = byGS.get(k); x.lessons++; x.hours += r.hours; x.last = r.date;
    const mo = r.date.slice(0, 7);
    byMonth.set(mo, (byMonth.get(mo) || 0) + r.hours);
  }
  return { rows, hours, lessons: rows.filter((r) => !r.cancelled).length, byGroupSubject: [...byGS.values()].sort((a, b) => a.group.localeCompare(b.group) || a.subject.localeCompare(b.subject)), byMonth: [...byMonth].map(([month, h]) => ({ month, hours: h })) };
}
