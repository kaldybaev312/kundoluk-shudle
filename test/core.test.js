// Проверки ядра без внешних файлов: звонки, сопоставление предметов, учёт часов, строгий импорт, П/О на весь день.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBell, bellSlots, guessBell, groupSpan } from '../lib/bells.js';
import { resolveSubject, abbrevScore } from '../lib/kdmatch.js';
import { computeNeeds } from '../lib/needs.js';
import { normSubject } from '../lib/names.js';
import { validate } from '../lib/validate.js';
import { ScheduleService } from '../lib/service.js';
import { MemoryStore } from '../lib/stores.js';

const BELLS = [
  { id: 'b1', name: '1-смена', hours: [{ lesson: 1, bell: '08:00-09:20' }, { lesson: 2, bell: '09:30-10:50' }, { lesson: 3, bell: '11:00-12:20' }, { lesson: 4, bell: '12:30-13:50' }] },
  { id: 'b2', name: '2-смена', hours: [{ lesson: 1, bell: '13:00-14:20' }, { lesson: 2, bell: '14:30-15:50' }, { lesson: 3, bell: '16:00-17:20' }, { lesson: 4, bell: '17:30-18:50' }] },
];

test('звонки: разбор и подбор по времени Excel', () => {
  assert.deepEqual(parseBell('13:00-14:20'), { start: '13:00', end: '14:20' });
  assert.equal(bellSlots(BELLS[1])[2].end, '17:20');
  assert.equal(guessBell(BELLS, ['08:00', '09:30', '11:00', '12:25']).id, 'b1'); // 12:25 ≈ 12:30
  assert.equal(guessBell(BELLS, ['13:00', '14:30', '16:00', '17:25']).id, 'b2');
  assert.deepEqual(groupSpan({ slots: ['13:00', '14:30'], ends: ['14:20', '15:50'] }), { start: '13:00', end: '15:50', s: 780, e: 950 });
});

test('предметы: «Спецтех.» → предметы преподавателя, сокращения, П/О', () => {
  const rows = [
    { id: '1', subject: 'ООП', subjectFull: 'Объектно-ориентированное программирование (ООП)', kind: 'lesson', teacherIds: ['E'] },
    { id: '2', subject: 'Библ. язык. прог.', subjectFull: 'Библиотеки языков программирования', kind: 'lesson', teacherIds: ['E'] },
    { id: '3', subject: 'П/О', subjectFull: 'Производственное обучение', kind: 'training', teacherIds: ['E'] },
    { id: '4', subject: 'Алгебра', subjectFull: 'Алгебра', kind: 'lesson', teacherIds: ['I'] },
  ];
  assert.equal(resolveSubject({ subj: normSubject('Спецтех.'), teacherId: 'E', rows }).rowId, 'auto');
  assert.equal(resolveSubject({ subj: normSubject('П/О'), teacherId: 'E', rows }).rowId, '3');
  assert.equal(resolveSubject({ subj: normSubject('Алгебра'), teacherId: 'X', rows }).how, 'other-teacher');
  assert.equal(resolveSubject({ subj: normSubject('Библиотеки'), teacherId: 'E', rows }).rowId, '2');
  assert.equal(resolveSubject({ subj: normSubject('Химия'), teacherId: 'Z', rows }).rowId, null);
  assert.equal(abbrevScore('Произ.граф', 'Производственная графика'), 1);
});

test('учёт часов: прочитанное уменьшает норму, практика сокращает недели теории', () => {
  const base = { source: 'kundoluk', groupId: 'g', yearStart: '2026-09-14', yearEnd: '2027-06-28', kd: { itemId: 'x' } };
  const rows = [{ ...base, id: 'a', subject: 'Алгебра', kind: 'lesson', hoursYear: 102 }];
  const settings = { hoursPerPair: 2, trainingDayHours: 6, practiceDayHours: 6, holidayWeeks: 2, daysPerWeek: 6 };
  const n0 = computeNeeds(rows, '2026-12-14', { settings }).get('a');
  const behind = computeNeeds([{ ...rows[0], taughtHour: 0, remainingHour: 102 }], '2026-12-14', { settings, firstWeek: '2026-09-14' }).get('a');
  const ahead = computeNeeds(rows, '2026-12-14', { settings, firstWeek: '2026-09-14', hist: new Map([['a', 60]]) }).get('a');
  assert.ok(behind.remaining > n0.remaining && behind.perWeek > n0.perWeek, 'нет прочитанного — норма выше');
  assert.ok(ahead.perWeek < n0.perWeek, 'прочитано больше — норма ниже');
  const withPractice = computeNeeds([...rows, { ...base, id: 'p', subject: 'П/П', kind: 'practice', hoursYear: 320 }], '2026-12-14', { settings }).get('a');
  assert.ok(withPractice.weeksLeft < n0.weeksLeft);
  const po = computeNeeds([{ ...base, id: 'o', subject: 'П/О', kind: 'training', hoursYear: 204 }], '2026-12-14', { settings }).get('o');
  assert.equal(po.unit, 'day');
});

test('П/О весь день: пересечения мастера и уроков группы', () => {
  const dir = { groups: [{ id: 'g1', code: 'A-1', slots: ['08:00', '09:30'], ends: ['09:20', '10:50'] }, { id: 'g2', code: 'B-2', slots: ['09:30'], ends: ['10:50'] }], teachers: [{ id: 't', short: 'Т. М.' }], rooms: [] };
  const ls = [
    { id: '1', groupId: 'g1', day: 0, allDay: true, kind: 'training', subject: 'П/О', teacherIds: ['t'] },
    { id: '2', groupId: 'g2', day: 0, start: '09:30', end: '10:50', subject: 'Физика', teacherIds: ['t'] },
    { id: '3', groupId: 'g1', day: 0, start: '09:30', end: '10:50', subject: 'Алгебра', teacherIds: [] },
  ];
  const errs = validate(ls, dir).filter((c) => c.severity === 'error').map((c) => c.type).sort();
  assert.deepEqual(errs, ['group', 'teacher']);
});

test('строгий импорт: ничего локального, предмет из нагрузки, время по звонкам, память', async () => {
  const svc = new ScheduleService(new MemoryStore());
  const sheets = [{ ok: true, file: 'f.xlsx', sheet: 'Лист1', section: 'Группы 2 курс', weekId: '2026-12-14', warnings: [],
    groups: [{ code: 'WEB-6/25', key: 'WEB6/25', name: 'Веб', shift: 1, slots: ['08:00', '09:30', '11:00', '12:25'], order: 1 }, { code: 'ЧУЖАЯ-1', key: 'ЧУЖАЯ1', slots: ['08:00'], order: 2 }],
    teachers: [{ key: 'эминов|р', short: 'Эминов Р.', variants: ['Эминов Р.'], count: 2 }],
    lessons: [
      { groupKey: 'WEB6/25', day: 0, pair: 4, start: '12:25', subject: 'Спецтех.', subjectRaw: 'Спецтех.', kind: 'lesson', teachersRaw: ['Эминов Р.'], room: '1/208' },
      { groupKey: 'WEB6/25', day: 1, pair: 0, allDay: true, subject: 'П/О', subjectRaw: 'П/О', kind: 'training', teachersRaw: ['Эминов Р.'], room: '2/208' },
      { groupKey: 'ЧУЖАЯ1', day: 0, pair: 1, start: '08:00', subject: 'Химия', subjectRaw: 'Химия', kind: 'lesson', teachersRaw: [] },
    ] }];
  await assert.rejects(svc.previewImport(sheets), (e) => e.code === 'NEED_KD');
  await svc.applyKundolukDirectory({ grades: [{ objectId: 'G1', gradeName: 'WEB-6/25 2.2 2025', gradeShift: 1, bellId: null }], teachers: [{ teacherId: 'E', goodName: 'Эминов Расимбег Рустамович' }], bells: BELLS });
  await svc.importKundolukLoad({ details: [{ gradeId: 'G1', gradeName: 'WEB-6/25 2.2 2025', yearStart: '2026-09-15', yearEnd: '2027-07-05', items: [
    { objectId: 'i1', subjectId: 's1', subjectName: 'Объектно-ориентированное программирование (ООП)', staffId: 'E', staffName: 'Эминов Р.Р.', yearHour: 52 },
    { objectId: 'i2', subjectId: 's2', subjectName: 'Производственное обучение', staffId: 'E', staffName: 'Эминов Р.Р.', yearHour: 152 },
  ] }] });
  const pv = await svc.previewImport(sheets);
  assert.equal(pv.groups.find((g) => g.code === 'ЧУЖАЯ-1').target, 'skip');
  assert.equal(pv.subjects.find((x) => x.subject === 'Спецтех.').rowId, 'Ki1'); // единственный спецпредмет преподавателя
  const r = await svc.applyImport({ weekId: '2026-12-14', sheets, mode: 'replaceAll' });
  assert.equal(r.lessons, 2); assert.equal(r.skipped.noGroup, 1);
  const d = await svc.dir();
  assert.equal(d.groups.length, 1); assert.equal(d.teachers.length, 1);
  assert.equal(d.groups[0].section, 'Группы 2 курс');
  const w = await svc.getWeek('2026-12-14');
  const l = w.draft.find((x) => !x.allDay);
  assert.deepEqual([l.start, l.end, l.subject, l.loadRowId], ['12:30', '13:50', 'ООП', 'Ki1']);
  assert.ok(w.draft.find((x) => x.allDay && x.kind === 'training' && x.loadRowId === 'Ki2'));
  assert.equal((await svc.previewImport(sheets)).subjects.find((x) => x.subject === 'Спецтех.').how, 'memory');
  const g = await svc.generate('2026-12-14', { mode: 'rebuild', iterations: 3000 });
  assert.equal(g.conflictSummary.error, 0);
});

import { groupCourse, dayHoursOf, dayStatus, weekPlan } from '../lib/calendar.js';

test('курс и часы дня П/О: 1 курс 6, 2 курс 7, 10 месяцев 7', () => {
  const st = { dayHoursByCourse: { c1: 6, c2: 7, m10: 7 } };
  assert.equal(groupCourse({ kundolukName: 'WEBр-13/26 2.1 2026' }), 'c1');
  assert.equal(groupCourse({ kundolukName: 'WEB-6/25 2.2 2025' }), 'c2');
  assert.equal(groupCourse({ section: 'Группы годичного образования' }), 'm10');
  assert.equal(dayHoursOf({ kundolukName: 'WEB-6/25 2.2 2025' }, st), 7);
  assert.equal(dayHoursOf({ kundolukName: 'WEB-7/26 2.1 2026' }, st), 6);
  assert.equal(dayHoursOf({ kundolukName: 'WEB-7/26 2.1 2026', dayHours: 8 }, st), 8);
});

test('график П/П: Пн–Чт практика + Пт–Сб учёба; Пн–Пт без учебных; каникулы', () => {
  const mt = { practice: [{ from: '2026-12-14', to: '2026-12-26', days: [0, 1, 2, 3], restOff: false }] };
  const mf = { practice: [{ from: '2026-12-14', to: '2026-12-19', days: [0, 1, 2, 3, 4], restOff: true }] };
  assert.deepEqual(weekPlan(mt, '2026-12-14'), ['practice', 'practice', 'practice', 'practice', 'study', 'study']);
  assert.deepEqual(weekPlan(mf, '2026-12-14'), ['practice', 'practice', 'practice', 'practice', 'practice', 'off']);
  assert.equal(dayStatus({}, '2026-12-29', { holidays: [{ from: '2026-12-28', to: '2027-01-10' }] }), 'holiday');
});

test('генерация по графику: дни П/П в черновике, уроки только в учебные дни, норма по доле недели', async () => {
  const svc = new ScheduleService(new MemoryStore());
  await svc.applyKundolukDirectory({ grades: [{ objectId: 'G1', gradeName: 'WEB-6/25 2.2 2025', gradeShift: 2 }], teachers: [{ teacherId: 'A', goodName: 'Асанов Б.' }, { teacherId: 'C', goodName: 'Чолпонов Д.' }], bells: BELLS });
  await svc.importKundolukLoad({ details: [{ gradeId: 'G1', gradeName: 'WEB-6/25 2.2 2025', yearStart: '2026-09-15', yearEnd: '2027-07-05', items: [
    { objectId: 'a', subjectId: 's1', subjectName: 'Алгебра', staffId: 'A', staffName: 'Асанов Б.', yearHour: 136 },
    { objectId: 'b', subjectId: 's2', subjectName: 'Физика', staffId: 'C', staffName: 'Чолпонов Д.', yearHour: 136 },
    { objectId: 'p', subjectId: 's3', subjectName: 'Производственная практика', staffId: null, yearHour: 320 },
  ] }] });
  const g = (await svc.dir()).groups[0];
  assert.equal(g.bellName, '2-смена');
  const full = (await svc.loadReport('2026-12-14')).rows.find((r) => r.subject === 'Алгебра').need;
  await svc.saveDirectory({ groups: [{ id: g.id, practice: [{ id: 'p1', from: '2026-12-14', to: '2026-12-19', days: [0, 1, 2, 3], restOff: false }] }] });
  const part = (await svc.loadReport('2026-12-14')).rows.find((r) => r.subject === 'Алгебра').need;
  assert.ok(part.byGraph && part.share < 0.4 && part.perWeek < full.perWeek, 'неделя с П/П Пн–Чт — теории меньше');
  const res = await svc.generate('2026-12-14', { mode: 'rebuild', iterations: 2000 });
  const pp = res.lessons.filter((l) => l.kind === 'practice').map((l) => l.day).sort();
  assert.deepEqual(pp, [0, 1, 2, 3]);
  assert.ok(res.lessons.filter((l) => !l.allDay).every((l) => l.day >= 4));
  assert.equal(res.conflictSummary.error, 0);
});

async function kdService() {
  const svc = new ScheduleService(new MemoryStore());
  await svc.applyKundolukDirectory({ grades: [{ objectId: 'G1', gradeName: 'A-1/25 2.2 2025', gradeShift: 1 }, { objectId: 'G2', gradeName: 'B-2/25 2.2 2025', gradeShift: 1 }], teachers: [{ teacherId: 'A', goodName: 'Асанов Б.' }, { teacherId: 'C', goodName: 'Чолпонов Д.' }, { teacherId: 'E', goodName: 'Эсенов Ж.' }], bells: BELLS });
  await svc.importKundolukLoad({ details: [
    { gradeId: 'G1', gradeName: 'A-1/25 2.2 2025', yearStart: '2026-09-15', yearEnd: '2027-07-05', items: [{ objectId: 'a1', subjectId: 's1', subjectName: 'Алгебра', staffId: 'A', staffName: 'Асанов Б.', yearHour: 204 }, { objectId: 'a2', subjectId: 's2', subjectName: 'Физика', staffId: 'C', staffName: 'Чолпонов Д.', yearHour: 136 }] },
    { gradeId: 'G2', gradeName: 'B-2/25 2.2 2025', yearStart: '2026-09-15', yearEnd: '2027-07-05', items: [{ objectId: 'b1', subjectId: 's1', subjectName: 'Алгебра', staffId: 'E', staffName: 'Эсенов Ж.', yearHour: 136 }] },
  ] });
  return svc;
}

test('явка преподавателя, без окон, ручное «прочитано»', async () => {
  const svc = await kdService();
  const d = await svc.dir();
  const A = d.teachers.find((t) => t.short.startsWith('Асанов'));
  await svc.saveDirectory({ teachers: [{ id: A.id, avail: ['off', null, null, { from: '09:30', to: '13:50' }, null, 'off'] }] });
  const res = await svc.generate('2026-12-14', { mode: 'rebuild', iterations: 4000 });
  const al = res.lessons.filter((l) => l.teacherIds.includes(A.id));
  assert.ok(al.length > 0 && al.every((l) => l.day !== 0 && l.day !== 5 && !(l.day === 3 && l.start === '08:00')));
  assert.equal(res.conflictSummary.error, 0);
  assert.equal(res.stats.windows, 0);
  // прочитано вручную: больше прочитано → меньше на неделю
  const rows = await svc.loadRows();
  const before = (await svc.loadReport('2026-12-14')).rows.find((r) => r.id === 'Ka1').need;
  await svc.saveLoad(rows.map((r) => (r.id === 'Ka1' ? { ...r, taughtManual: 150, taughtAsOf: '2026-12-14' } : r)));
  const after = (await svc.loadReport('2026-12-14')).rows.find((r) => r.id === 'Ka1').need;
  assert.equal(after.taught, 150); assert.ok(after.perWeek < before.perWeek);
  const fc = await svc.forecast('2026-12-14', d.groups.find((g) => g.code === 'A-1/25').id);
  const alg = fc.rows.find((r) => r.id === 'Ka1');
  assert.ok(Math.abs(alg.taught + alg.hours - 204) <= 4, 'прогноз доводит до часов в год');
});

test('замены: свободный, ведёт предмет — первым; отсутствие на день', async () => {
  const svc = await kdService();
  const d = await svc.dir();
  const g1 = d.groups.find((g) => g.code === 'A-1/25'), A = d.teachers.find((t) => t.short.startsWith('Асанов')), E = d.teachers.find((t) => t.short.startsWith('Эсенов'));
  const l = await svc.upsertLesson('2026-12-14', { groupId: g1.id, day: 1, start: '09:30', loadRowId: 'Ka1', teacherIds: [A.id] });
  const subs = await svc.substitutes('2026-12-14', l.id);
  assert.equal(subs[0].teacherId, E.id); // тоже ведёт алгебру
  await svc.upsertLesson('2026-12-14', { groupId: d.groups.find((g) => g.code === 'B-2/25').id, day: 1, start: '09:30', loadRowId: 'Kb1', teacherIds: [E.id] });
  assert.ok(!(await svc.substitutes('2026-12-14', l.id)).some((c) => c.teacherId === E.id), 'занятый не предлагается');
  const ab = await svc.absence('2026-12-14', A.id, [1]);
  assert.equal(ab.lessons.length, 1);
  const o = ab.lessons[0].options[ab.lessons[0].best];
  assert.equal(o.type, 'subject'); // Эсенов занят — свободный преподаватель группы ведёт свой предмет
  await svc.applySubstitutes('2026-12-14', [{ lessonId: l.id, ...o }]);
  const w = await svc.getWeek('2026-12-14');
  const l2 = w.draft.find((x) => x.id === l.id);
  assert.deepEqual(l2.substituteFor, [A.id]);
  await svc.setSubstitute('2026-12-14', l.id, null);
  assert.deepEqual((await svc.getWeek('2026-12-14')).draft.find((x) => x.id === l.id).teacherIds, [A.id]);
});

test('удаление группы: уроки и нагрузка уходят, из Kundoluk не возвращается', async () => {
  const svc = await kdService();
  const g1 = (await svc.dir()).groups.find((g) => g.code === 'A-1/25');
  await svc.upsertLesson('2026-12-14', { groupId: g1.id, day: 1, start: '09:30', loadRowId: 'Ka1', teacherIds: [] });
  const r = await svc.deleteGroups([g1.id]);
  assert.equal(r.lessons, 1);
  assert.ok(!(await svc.loadRows()).some((x) => x.groupId === g1.id));
  await svc.applyKundolukDirectory({ grades: [{ objectId: 'G1', gradeName: 'A-1/25 2.2 2025' }], teachers: [] });
  assert.ok(!(await svc.dir()).groups.some((g) => g.code === 'A-1/25'));
  await svc.restoreKdGroups(null);
  await svc.applyKundolukDirectory({ grades: [{ objectId: 'G1', gradeName: 'A-1/25 2.2 2025' }], teachers: [] });
  assert.ok((await svc.dir()).groups.some((g) => g.code === 'A-1/25'));
});

test('смены и свои звонки вручную; график учебного процесса Kundoluk', async () => {
  const svc = await kdService();
  let g = (await svc.dir()).groups.find((x) => x.code === 'A-1/25');
  assert.equal(g.bellName, '1-смена');
  await svc.saveDirectory({ groups: [{ id: g.id, shiftManual: 2, bellId: '' }] });
  g = (await svc.dir()).groups.find((x) => x.code === 'A-1/25');
  assert.equal(g.bellName, '2-смена');
  const { bells } = await svc.saveLocalBells([{ name: 'Смена 11:25', hours: [{ bell: '11:25-12:45' }, { bell: '13:00-14:20' }, { bell: '14:30-15:50' }, { bell: '16:00-17:20' }] }]);
  await svc.saveDirectory({ groups: [{ id: g.id, bellId: bells[0].id }] });
  g = (await svc.dir()).groups.find((x) => x.code === 'A-1/25');
  assert.deepEqual([g.bellName, g.slots[0], g.ends[3]], ['Смена 11:25', '11:25', '17:20']);
  await svc.applyKundolukWeeks({ weeks: { G1: { weeksString: '#1_2#1_2#7_7#3_3#3_3', firstWeek: '2026-12-07' } } });
  const r = await svc.graphFromKundoluk();
  assert.equal(r.periods, 2);
  const p = (await svc.dir()).groups.find((x) => x.code === 'A-1/25').practice;
  assert.deepEqual(p.map((x) => [x.from, x.to, x.kind]), [['2026-12-21', '2026-12-26', 'holiday'], ['2026-12-28', '2027-01-09', 'practice_all']]);
});

test('не проведённые уроки: долг переносится, лимит пропусков, замена другим предметом', async () => {
  const svc = await kdService();
  const d = await svc.dir();
  const g1 = d.groups.find((g) => g.code === 'A-1/25'), A = d.teachers.find((t) => t.short.startsWith('Асанов')), C = d.teachers.find((t) => t.short.startsWith('Чолпонов'));
  const ids = [];
  for (const [day, st] of [[0, '08:00'], [1, '08:00'], [2, '08:00']]) ids.push((await svc.upsertLesson('2026-12-14', { groupId: g1.id, day, start: st, loadRowId: 'Ka1', teacherIds: [A.id] })).id);
  const r0 = (await svc.loadReport('2026-12-14')).rows.find((r) => r.id === 'Ka1');
  // отсутствует весь понедельник–среду: 2 урока можно не провести (4 ч), третий — только замена
  const ab = await svc.absence('2026-12-14', A.id, [0, 1, 2]);
  assert.equal(ab.lessons.length, 3);
  assert.ok(ab.lessons.some((x) => x.options.some((o) => o.type === 'subject' && o.teacherId === C.id)), 'есть замена другим предметом группы');
  await svc.applySubstitutes('2026-12-14', [{ lessonId: ids[0], type: 'cancel' }, { lessonId: ids[1], type: 'cancel' }]);
  const ab2 = await svc.absence('2026-12-14', A.id, [2]);
  assert.ok(ab2.lessons[0].mustReplace && ab2.lessons[0].options.find((o) => o.type === 'cancel').disabled);
  const r1 = (await svc.loadReport('2026-12-14')).rows.find((r) => r.id === 'Ka1');
  assert.equal(r1.need.missed, 4); assert.equal(r1.scheduled, r0.scheduled - 2);
  await svc.publish('2026-12-14', { force: true });
  const next = (await svc.loadReport('2026-12-21')).rows.find((r) => r.id === 'Ka1').need;
  assert.ok(next.remaining > 0 && next.lag > 0, 'сорванные часы остаются долгом');
});

test('база условий: правила групп и предметов, источник часов, автопилот', async () => {
  const svc = await kdService();
  // правило группы: «A-» → 2 смена, 7 ч
  await svc.saveGroupRules([{ field: 'code', contains: 'A-', shift: 2, dayHours: 7 }]);
  let g = (await svc.dir()).groups.find((x) => x.code === 'A-1/25');
  assert.deepEqual([g.bellName, g.ruleDayHours], ['2-смена', 7]);
  // ручной выбор сильнее правила
  await svc.saveDirectory({ groups: [{ id: g.id, shiftManual: 1, bellId: '' }] });
  assert.equal((await svc.dir()).groups.find((x) => x.code === 'A-1/25').bellName, '1-смена');
  // правило предмета: алгебра не первой парой и не в субботу, кабинет 305
  await svc.saveSubjectRules([{ subject: 'алгебр', notPairs: [1], days: [0, 1, 2, 3, 4], room: '305' }]);
  const res = await svc.generate('2026-12-14', { mode: 'rebuild', iterations: 3000 });
  const alg = res.lessons.filter((l) => l.subject === 'Алгебра');
  assert.ok(alg.length && alg.every((l) => l.pair !== 1 && l.day !== 5 && l.room === '305'));
  // часы Kundoluk не берём, если источник «план»
  const rows = await svc.loadRows();
  await svc.saveLoad(rows.map((r) => (r.id === 'Ka1' ? { ...r, taughtHour: 200 } : r)));
  const plan = (await svc.loadReport('2026-12-14')).rows.find((r) => r.id === 'Ka1').need.taught;
  assert.ok(plan < 100);
  await svc.saveSettings({ taughtSource: 'kundoluk' });
  assert.ok((await svc.loadReport('2026-12-14')).rows.find((r) => r.id === 'Ka1').need.taught >= 200);
  await svc.saveSettings({ taughtSource: 'plan' });
  const fx = await svc.fixTaught('2026-12-14', {});
  assert.ok(fx.rows >= 3);
  // автопилот: следующая неделя из прошлой
  await svc.applyGenerated('2026-12-14', res.lessons);
  await svc.publish('2026-12-14', { force: true });
  await svc.saveSettings({ autopilot: { enabled: true, weekday: 3, hour: 15, basis: 'prev', autoPublish: false } }); // четверг
  const r = await svc.autopilotTick(new Date('2026-12-17T10:00:00Z')); // четверг 16:00 по Бишкеку
  assert.equal(r.weekId, '2026-12-21'); assert.ok(r.lessons > 0); assert.equal(r.errors, 0);
  assert.equal(await svc.autopilotTick(new Date('2026-12-17T11:00:00Z')), null); // второй раз — нет
  const st = await svc.setupStatus('2026-12-21');
  assert.equal(st.kundoluk.groups, 2);
});

test('анкета преподавателя: ссылка, предзаполнение, ответы сразу и на проверку', async () => {
  const svc = await kdService();
  const links = await svc.surveyLinks();
  const A = links.find((x) => x.short.startsWith('Асанов'));
  assert.ok(A.token.length >= 12 && A.rows === 1);
  const g = await svc.surveyGet(A.token);
  assert.equal(g.rows[0].subject, 'Алгебра');
  await assert.rejects(svc.surveyGet('нет-такой'), (e) => e.status === 404);
  const grp = g.groups.find((x) => x.code === 'B-2/25');
  const r = await svc.surveySubmit(A.token, {
    avail: [null, 'off', null, { from: '09:30', to: '13:50' }, null, 'off'], room: '305', maxPerDay: 3, canSubjects: ['Физика'],
    rows: [{ rowId: g.rows[0].rowId, wrong: 'hours', hours: 170, taught: 60, subgroups: true }],
    missing: [{ groupId: grp.id, subject: 'Геометрия', hours: 34 }],
  });
  assert.equal(r.review, 3);
  const d = await svc.dir();
  const t = d.teachers.find((x) => x.id === A.teacherId);
  assert.deepEqual([t.avail[1], t.room, t.maxPerDay, t.canSubjects[0]], ['off', '305', 3, 'Физика']);
  assert.equal((await svc.loadRows()).find((x) => x.id === 'Ka1').taughtManual, 60);
  const rev = await svc.surveyReview();
  const hrs = rev.find((x) => x.kind === 'hours');
  await svc.surveyDecide(hrs.teacherId, hrs.id, 'accept');
  const rep = await svc.loadReport('2026-12-14');
  assert.equal(rep.rows.find((x) => x.id === 'Ka1').hoursYear, 170);
  assert.equal((await svc.surveyLinks()).find((x) => x.teacherId === A.teacherId).review, 2);
});

test('оптимизации: внимание, журнал, кэш, явка вместо нерабочих дней, страница преподавателя', async () => {
  const svc = await kdService();
  const W = '2026-12-14';
  // нерабочие дни переходят в явку
  const d0 = await svc.dir();
  const t0 = d0.teachers.find((x) => x.short.startsWith('Асанов'));
  t0.offDays = [2]; t0.avail = [];
  await svc.store.set('dir', d0);
  const t1 = (await svc.dir()).teachers.find((x) => x.id === t0.id);
  assert.equal(t1.avail[2], 'off'); assert.deepEqual(t1.offDays, []);
  // кэш расчёта: второй раз тот же объект, после записи — новый
  const rows = await svc.loadRows(), st = await svc.settings();
  const a = await svc._needs(W, rows, st, []), b = await svc._needs(W, rows, st, []);
  assert.equal(a, b);
  await svc.saveSettings({ reserveWeeks: 3 });
  assert.notEqual(await svc._needs(W, rows, await svc.settings(), []), a);
  // «что требует внимания»: пустая неделя — недоставлено
  const at = await svc.attention(W);
  assert.ok(at.items.some((x) => x.area === 'Нагрузка недели' && x.action && x.action.act === 'gen-open'));
  // генерация + публикация → журнал и расписание преподавателя
  const gen = await svc.generate(W, { mode: 'rebuild', iterations: 3000, seed: 1 });
  await svc.applyGenerated(W, gen.lessons);
  await svc.publish(W, { force: true, note: 'тест' });
  const j = await svc.journal();
  assert.ok(j.some((x) => x.kind === 'publish' && /v1/.test(x.text)));
  const { token } = (await svc.surveyLinks()).find((x) => x.teacherId === t0.id);
  const my = await svc.teacherSchedule(token, W);
  assert.ok(my.published && my.lessons.length > 0 && my.lessons.every((l) => l.group && l.subject));
  assert.ok(my.lessons.every((l) => l.day !== 2), 'в «не приходит» уроков нет');
  await assert.rejects(svc.teacherSchedule('нет', W), (e) => e.status === 404);
});

test('состояние урока: отмена, замена, возврат к плану', async () => {
  const { lessonState, restoreOriginal } = await import('../lib/lesson.js');
  const l = { id: 'x', subject: 'Физика', teacherIds: ['B'], substituteFor: ['A'] };
  assert.equal(lessonState(l), 'substitute');
  assert.deepEqual(restoreOriginal(l).teacherIds, ['A']);
  const s2 = { subject: 'Химия', loadRowId: 'K2', substituteSubject: { subject: 'Физика', loadRowId: 'K1' } };
  assert.equal(lessonState(s2), 'subjectSwap');
  assert.equal(restoreOriginal(s2).loadRowId, 'K1');
  assert.equal(lessonState({ cancelled: true }), 'cancelled');
});

test('блочная генерация: 3–4 пары в день, без окон', async () => {
  const { generate } = await import('../lib/solver.js');
  const slots = ['08:00', '09:30', '11:00', '12:30', '14:00'];
  const groups = [0, 1, 2].map((i) => ({ id: 'g' + i, code: 'Г' + i, slots, ends: ['09:20', '10:50', '12:20', '13:50', '15:20'] }));
  const teachers = [0, 1, 2, 3, 4].map((i) => ({ id: 't' + i, short: 'П' + i }));
  const load = [];
  let n = 0;
  // у групп 14, 17 и 20 пар на неделю; преподаватели общие
  for (const [gi, total] of [[0, 14], [1, 17], [2, 20]]) {
    for (let k = 0; k < total; k++) { const subj = 'S' + (k % 7); const id = `r${gi}_${subj}`; let r = load.find((x) => x.id === id); if (!r) { r = { id, groupId: 'g' + gi, subject: subj, teacherIds: ['t' + ((k + gi) % 5)], need: { count: 0, unit: 'pair', lag: 0 } }; load.push(r); } r.need.count++; n++; }
  }
  const res = generate({ lessons: [], load, dir: { groups, teachers, rooms: [] }, settings: { minPairsPerDay: 3, maxPairsPerDay: 4, lessonMinutes: 80 }, options: { mode: 'rebuild', iterations: 40000, seed: 3 } });
  assert.equal(res.unplaced.length, 0);
  assert.equal(res.created, n);
  assert.equal(res.stats.windows, 0);
  for (const g of groups) for (let d = 0; d < 6; d++) {
    const idx = res.lessons.filter((l) => l.groupId === g.id && l.day === d).map((l) => slots.indexOf(l.start)).sort((a, b) => a - b);
    if (!idx.length) continue;
    assert.ok(idx.length >= 3 && idx.length <= 4, `${g.code} день ${d}: ${idx.length} пар`);
    assert.equal(idx[idx.length - 1] - idx[0] + 1, idx.length, 'без окон');
    assert.equal(idx[0], 0, 'с первой пары');
  }
  // преподаватель не в двух местах
  const seen = new Set();
  for (const l of res.lessons) for (const t of l.teacherIds) { const k = t + l.day + l.start; assert.ok(!seen.has(k), 'двойная занятость ' + k); seen.add(k); }
});

test('pl3service: расписание для СКУД и сопоставление явки', async () => {
  const { pl3Payload, matchStaffDay, nameKey } = await import('../lib/pl3.js');
  assert.equal(nameKey('Иванова Айгуль Асановна'), nameKey('Иванова А.А.'));
  const dir = { groups: [{ id: 'g', code: 'WEB-7/26', slots: ['08:00', '09:30'], ends: ['09:20', '10:50'] }], teachers: [{ id: 't', short: 'Иванова А.А.', full: 'Иванова Айгуль Асановна' }] };
  const p = pl3Payload('2026-12-14', [
    { groupId: 'g', day: 0, start: '08:00', end: '09:20', pair: 1, subject: 'ООП', teacherIds: ['t'], room: '208' },
    { groupId: 'g', day: 1, start: '08:00', end: '09:20', pair: 1, subject: 'ООП', teacherIds: ['t'], cancelled: true },
    { groupId: 'g', day: 2, allDay: true, kind: 'training', subject: 'П/О', teacherIds: ['t'] },
  ], dir);
  assert.equal(p.groups.length, 1);
  assert.deepEqual(p.groups[0].lessons.map((l) => [l.weekday, l.bell, l.staffName]), [[1, '08:00-09:20', 'Иванова Айгуль Асановна'], [3, '08:00-10:50', 'Иванова Айгуль Асановна']]);
  const m = matchStaffDay({ date: '2026-12-14', teachers: [{ fio: 'Иванова Айгуль Асановна', status: 'absent' }, { fio: 'Петров Б.', status: 'ok' }] }, dir);
  assert.equal(m.staff[0].teacherId, 't');
  assert.equal(m.staff[1].teacherId, null);
});

test('общая ссылка анкеты: найти себя по ФИО и получить личную ссылку', async () => {
  const svc = await kdService();
  const c = await svc.surveyCommon({});
  assert.ok(c.token && c.enabled);
  const d = await svc.dir();
  const t = d.teachers.find((x) => (x.full || x.short).split(' ')[0].length >= 4);
  const fam = (t.full || t.short).split(' ')[0];
  const r = await svc.surveyFind(c.token, fam.slice(0, 4).toLowerCase());
  assert.ok(r.items.some((x) => x.teacherId === t.id), 'нашёл по началу фамилии');
  assert.equal((await svc.surveyFind(c.token, 'ab')).items.length, 0);
  const cl = await svc.surveyClaim(c.token, t.id);
  const own = await svc.surveyGet(cl.token);
  assert.ok(own.teacher);
  // старая ссылка после замены не работает; выключенная — тоже
  const c2 = await svc.surveyCommon({ regen: true });
  await assert.rejects(svc.surveyFind(c.token, fam), (e) => e.status === 404);
  await svc.surveyCommon({ enabled: false });
  await assert.rejects(svc.surveyFind(c2.token, fam), (e) => e.status === 404);
  assert.ok((await svc.surveyLinks()).find((x) => x.teacherId === t.id).viaCommon);
});

test('архив: загрузка бумажного расписания, правка, прочитанные часы, отчёт преподавателя', async () => {
  const svc = await kdService();
  const d = await svc.dir();
  const rows = (await svc.loadRows()).filter((r) => r.source === 'kundoluk' && r.kind !== 'practice' && (r.teacherIds || []).length);
  const r0 = rows[0];
  const g = d.groups.find((x) => x.id === r0.groupId), t = d.teachers.find((x) => x.id === r0.teacherIds[0]);
  const W = '2026-09-14';
  const json = { format: 'schedule-paper/1', hoursPerPair: 2, groups: { [g.code]: g.kundolukId || 'x' }, lessons: [
    { date: '2026-09-15', order: 1, group: g.code, subject: r0.subjectFull || r0.subject, teacher: t.full || t.short, hours: 2 },
    { date: '2026-09-16', order: 2, group: g.code, subject: r0.subjectFull || r0.subject, teacher: t.full || t.short, hours: 2 },
    { date: '2026-09-22', order: 1, group: g.code, subject: r0.subjectFull || r0.subject, teacher: 'Неизвестный Н.Н.', hours: 2 },
  ] };
  const imp = await svc.archiveImport({ format: 'paper', data: json });
  assert.equal(imp.weeks.length, 2);
  assert.equal(imp.lessons, 3);
  assert.equal(imp.noTeacher, 1);
  const w = await svc.archiveWeek(W);
  assert.equal(w.lessons[0].loadRowId, r0.id, 'связано со строкой нагрузки');
  assert.deepEqual(w.lessons[0].teacherIds, [t.id]);
  // прочитанные часы по архиву: 3 занятия × 2 ч к неделе после архива
  const rep = await svc.loadReport('2026-10-05');
  assert.equal(rep.rows.find((x) => x.id === r0.id).need.taught, 6);
  // сопоставление неизвестного → тот же преподаватель
  const m = await svc.archiveMap({ kind: 'teacher', from: 'Неизвестный Н.Н.', to: t.id });
  assert.equal(m.changed, 1);
  // правка: отметить «не проведено» → минус 2 часа
  const l = w.lessons[1];
  await svc.archiveEdit(W, { upsert: [{ ...l, groupId: g.id, loadRowId: r0.id, teacherIds: [t.id], cancelled: true }] });
  assert.equal((await svc.loadReport('2026-10-05')).rows.find((x) => x.id === r0.id).need.taught, 4);
  // отчёт преподавателя по датам
  const tr = await svc.teacherLessons(t.id, {});
  assert.equal(tr.rows.length, 3);
  assert.equal(tr.hours, 4);
  assert.equal(tr.byGroupSubject[0].group, g.code);
  // архив выключен — часы не берутся
  await svc.saveSettings({ archiveAsTaught: false });
  assert.notEqual((await svc.loadReport('2026-10-05')).rows.find((x) => x.id === r0.id).need.taught, 4);
});

test('архив: недели из Kundoluk (журнал → расписание)', async () => {
  const { parseKdWeek } = await import('../lib/archive.js');
  const rows = [
    { staffId: 's1', staffName: 'Иванова А.А.', gradeId: 'g1', gradeName: 'WEB-7/26 1.1 2026', subjectId: 'x', subjectName: 'Физика', lessonDay: '2026-11-30T00:00:00', lesson: 2, bell: '09:30-10:50', roomName: '208' },
    { staffId: 's1', staffName: 'Иванова А.А.', gradeId: 'g1', gradeName: 'WEB-7/26 1.1 2026', subjectId: 'x', subjectName: 'Физика', lessonDay: '2026-11-30T00:00:00', lesson: 2, bell: '09:30-10:50', roomName: '208' },
    { staffId: 's1', staffName: 'Иванова А.А.', gradeId: 'g1', gradeName: 'WEB-7/26', subjectId: 'x', subjectName: 'Физика', lessonDay: '2026-12-08T00:00:00', lesson: 1 },
  ];
  const out = parseKdWeek(rows, '2026-11-30');
  assert.equal(out.length, 1, 'дубликаты и чужая неделя отброшены');
  assert.equal(out[0].group, 'WEB-7/26');
  assert.equal(out[0].start, '09:30');
  assert.equal(out[0].room, '208');
});

test('архив → анкеты преподавателей и черновик недели', async () => {
  const svc = await kdService();
  const d = await svc.dir();
  const rows = (await svc.loadRows()).filter((r) => r.source === 'kundoluk' && r.kind === 'lesson' && (r.teacherIds || []).length);
  const r0 = rows[0];
  const g = d.groups.find((x) => x.id === r0.groupId), t = d.teachers.find((x) => x.id === r0.teacherIds[0]);
  // 5 недель: преподаватель ведёт только Пн и Ср, по 2 пары
  const lessons = [];
  for (let k = 0; k < 5; k++) for (const day of [0, 2]) for (const p of [1, 2]) {
    const dt = new Date(Date.UTC(2026, 8, 14 + 7 * k + day)).toISOString().slice(0, 10);
    lessons.push({ date: dt, order: p, group: g.code, subject: r0.subjectFull || r0.subject, teacher: t.full || t.short, hours: 2 });
  }
  await svc.archiveImport({ format: 'paper', data: { format: 'schedule-paper/1', groups: { [g.code]: g.kundolukId }, lessons } });
  const res = await svc.archiveFillSurveys({ apply: true });
  assert.ok(res.filled >= 1);
  const t2 = (await svc.dir()).teachers.find((x) => x.id === t.id);
  assert.deepEqual(t2.avail.map((x) => x === 'off'), [false, true, false, true, true, true], 'явка по архиву: только Пн и Ср');
  const sg = await svc.surveyGet(t2.surveyToken);
  assert.ok(sg.prefillNote && /20 занятий/.test(sg.prefillNote));
  assert.equal(sg.submittedAt, null, 'не считается, что ответил сам');
  // неделя архива → черновик другой недели
  const r = await svc.archiveToDraft('2026-09-14', '2027-01-11');
  assert.equal(r.lessons, 4);
  const w = await svc.getWeek('2027-01-11');
  assert.equal(w.draft.length, 4);
  assert.ok(w.draft.every((l) => l.start && g.slots.includes(l.start)));
});

test('архив: совместные занятия, накладки, вид группы, перенос в черновик без дублей', async () => {
  const svc = await kdService();
  const d = await svc.dir();
  const rows = (await svc.loadRows()).filter((r) => r.source === 'kundoluk' && r.kind === 'lesson' && (r.teacherIds || []).length);
  const r0 = rows[0];
  const g1 = d.groups.find((x) => x.id === r0.groupId), g2 = d.groups.find((x) => x.id !== g1.id && x.kundolukId);
  const t = d.teachers.find((x) => x.id === r0.teacherIds[0]);
  const S = r0.subjectFull || r0.subject;
  await svc.archiveImport({ format: 'paper', data: { format: 'schedule-paper/1', groups: { [g1.code]: g1.kundolukId, [g2.code]: g2.kundolukId }, lessons: [
    { date: '2026-09-14', order: 1, group: g1.code, subject: S, teacher: t.short, hours: 2, jointGroup: g2.code }, // совместное
    { date: '2026-09-15', order: 1, group: g1.code, subject: S, teacher: t.short, hours: 2 },
    { date: '2026-09-15', order: 1, group: g2.code, subject: S, teacher: t.short, hours: 2 }, // поток без отметки
    { date: '2026-09-16', order: 2, group: g1.code, subject: S, teacher: t.short, hours: 2 },
    { date: '2026-09-16', order: 2, group: g2.code, subject: 'Совсем другой предмет', teacher: t.short, hours: 2 }, // накладка
    { date: '2026-09-17', order: 1, group: g1.code, subject: S, teacher: t.short, hours: 2 },
    { date: '2026-09-17', order: 3, group: g1.code, subject: S, teacher: t.short, hours: 2 }, // окно
  ] } });
  const cl = await svc.archiveClashes();
  assert.deepEqual(cl.map((x) => x.kind).sort(), ['clash', 'stream']);
  const gv = await svc.archiveGroup(g1.id);
  assert.ok(gv.problems.some((p) => p.kind === 'window'));
  assert.ok(gv.problems.some((p) => p.kind === 'teacher'));
  assert.equal(gv.subjects.find((x) => x.rowId === r0.id).hours, 10);
  // поток → совместное: преподавателю один раз
  const before = (await svc.teacherLessons(t.id)).hours;
  await svc.archiveMarkJoint({ all: 'stream' });
  assert.equal((await svc.teacherLessons(t.id)).hours, before - 2);
  assert.equal((await svc.archiveClashes()).filter((x) => x.kind === 'stream').length, 0);
  // в черновик: совместное не дублируется
  await svc.archiveToDraft('2026-09-14', '2027-02-01');
  const w = await svc.getWeek('2027-02-01');
  const mon = w.draft.filter((l) => l.day === 0);
  assert.equal(mon.filter((l) => l.groupId === g1.id).length, 1);
  assert.equal(mon.filter((l) => l.groupId === g2.id).length, 1);
});

test('архив загружен раньше справочника — пересвязывается сам; группы без справочника видны', async () => {
  const svc = await kdService();
  const full = await svc.dir();
  const g = full.groups.find((x) => x.kundolukId), t = full.teachers[0];
  await svc.store.set('dir', { ...full, groups: [], teachers: [] });
  await svc.archiveImport({ format: 'paper', data: { format: 'schedule-paper/1', groups: { [g.code]: g.kundolukId }, lessons: [{ date: '2026-09-15', order: 1, group: g.code, subject: 'Что-то', teacher: t.short, hours: 2 }] } });
  const gs = await svc.archiveGroups();
  assert.equal(gs[0].id, 'raw:' + g.code, 'видна как «нет в справочнике»');
  assert.equal((await svc.archiveGroup('raw:' + g.code)).lessons.length, 1);
  await svc.store.set('dir', full);
  const l = await svc.archiveList();
  assert.equal(l.total.noGroup, 0, 'пересвязано после загрузки справочника');
  assert.equal((await svc.archiveWeek('2026-09-14')).lessons[0].groupId, g.id);
});

test('отчёт по группам: в каждом месяце сколько каких уроков; отменённые отдельно; Excel', async () => {
  const svc = await kdService();
  const g = (await svc.dir()).groups.find((x) => x.kundolukId);
  const L = (date, order, subject, hours = 2) => ({ date, order, group: g.code, subject, teacher: 'Кто-то К.К.', hours });
  await svc.archiveImport({ format: 'paper', data: { groups: { [g.code]: g.kundolukId }, lessons: [L('2026-09-29', 1, 'Черчение йцу'), L('2026-09-30', 1, 'черчение йцу'), L('2026-10-01', 1, 'Черчение йцу'), L('2026-10-02', 1, 'Вязание фыв'), L('2026-10-02', 2, 'Вязание фыв')] } });
  const w = await svc.archiveWeek('2026-09-28');
  const c = w.lessons.find((l) => l.date === '2026-10-02' && l.pair === 2);
  await svc.archiveEdit('2026-09-28', { upsert: [{ ...c, subject: c.subjectFull, cancelled: true }] });
  const r = await svc.groupsMonthly({});
  assert.deepEqual(r.months, ['2026-09', '2026-10']);
  const x = r.groups.find((y) => y.id === g.id);
  const ch = x.subjects.find((s) => /черчение/i.test(s.subject)), v = x.subjects.find((s) => /вязание/i.test(s.subject));
  assert.deepEqual([ch.months['2026-09'].lessons, ch.months['2026-09'].hours, ch.months['2026-10'].lessons], [2, 4, 1]);
  assert.deepEqual([v.months['2026-10'].lessons, v.cancelled], [1, 1]);
  assert.deepEqual([x.lessons, x.hours, x.total['2026-10'].hours], [4, 8, 4]);
  assert.equal((await svc.groupsMonthly({ from: '2026-10-01' })).groups[0].lessons, 2);
  const { buildGroupReport } = await import('../lib/report-xlsx.js');
  const wb = await buildGroupReport((await import('exceljs')).default, r, {});
  assert.equal(wb.worksheets.length, 2);
});
