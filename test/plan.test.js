// Рабочие недели, лимиты дня, планы П/О и П/П, симуляция года и правки черновика. Все данные вымышлены.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generate } from '../lib/solver.js';
import { validate } from '../lib/validate.js';
import { dayStatus, dayLimits, workDaysOf, trainingPlan, paintWeeks, weekKind, practiceEnd, PRESETS, practiceHoursOf, dualPlace, countDays, periodLabel } from '../lib/calendar.js';
import { computeNeeds, eduYearBounds } from '../lib/needs.js';
import { weekRoom, trimToRoom, topUpDays, fitsFullDays, simulateYear, progressOf, progressSum, finishDay } from '../lib/plan.js';
import { ScheduleService } from '../lib/service.js';
import { MemoryStore } from '../lib/stores.js';
import { isoDate, addDays, parseIso } from '../lib/util.js';

const S1 = ['08:00', '09:30', '11:00', '12:30'], E1 = ['09:20', '10:50', '12:20', '13:50'];
const grp = (id, x = {}) => ({ id, code: id, slots: S1, ends: E1, offDays: [], ...x });
const tch = (id, x = {}) => ({ id, short: id, ...x });
const row = (id, g, t, count, x = {}) => ({ id, groupId: g, subject: id, subjectFull: id, kind: 'lesson', teacherIds: [t], need: { count, unit: 'pair' }, ...x });
const perDay = (lessons, gid) => [0, 1, 2, 3, 4, 5].map((d) => lessons.filter((l) => l.groupId === gid && l.day === d && !l.allDay).map((l) => S1.indexOf(l.start)).sort((a, b) => a - b));
const holes = (idx) => (idx.length ? idx[idx.length - 1] - idx[0] + 1 - idx.length : 0);
const WK = '2026-10-05'; // понедельник

test('генератор: любое число пар — без окон и не больше 4 в день, ничего не теряется', () => {
  for (let n = 1; n <= 26; n++) {
    const load = [];
    for (let k = 0; k < n; k++) { const s = 'П' + (k % 6); const r = load.find((x) => x.id === s); if (r) r.need.count++; else load.push(row(s, 'Г', 'Т' + (k % 6), 1)); }
    const r = generate({ load, dir: { groups: [grp('Г')], teachers: [0, 1, 2, 3, 4, 5].map((i) => tch('Т' + i)) }, settings: { minPairsPerDay: 3, maxPairsPerDay: 4 }, options: { iterations: 1500 } });
    const un = r.unplaced.reduce((a, u) => a + u.count, 0), pd = perDay(r.lessons, 'Г');
    assert.equal(r.lessons.length + un, n, `пар ${n}: потерь нет`);
    assert.ok(pd.every((x) => x.length <= 4 && holes(x) === 0), `пар ${n}: ${JSON.stringify(pd)}`);
    if (n <= 24 && ![1, 2, 5].includes(n)) assert.ok(pd.every((x) => !x.length || x.length >= 3), `пар ${n}: дни по 3–4`);
    if (n <= 20) assert.equal(un, 0, `пар ${n}: всё поместилось`);
  }
});

test('генератор: закреплённая 3-я пара не даёт окна; занятый преподаватель → «не поместилось», а не окно', () => {
  const lock = { id: 'L1', groupId: 'Г', day: 2, start: '11:00', end: '12:20', subject: 'А', teacherIds: ['Т1'], locked: true, loadRowId: 'А' };
  const r = generate({ lessons: [lock], load: [row('А', 'Г', 'Т1', 3), row('Б', 'Г', 'Т2', 3)], dir: { groups: [grp('Г')], teachers: [tch('Т1'), tch('Т2')] }, settings: {}, options: { iterations: 3000 } });
  assert.ok(r.lessons.some((l) => l.id === 'L1' && l.day === 2 && l.start === '11:00'), 'закреплённый урок на месте');
  assert.ok(perDay(r.lessons, 'Г').every((x) => holes(x) === 0));
  // преподаватель приходит только на 1-ю и 4-ю пару — подряд не поставить
  const av = [0, 1, 2, 3, 4, 5].map((d) => (d === 0 ? { from: '12:30', to: '13:50' } : 'off'));
  const r2 = generate({ load: [row('В', 'Г', 'Т3', 2)], dir: { groups: [grp('Г')], teachers: [tch('Т3', { avail: av })] }, settings: {}, options: { iterations: 1000 } });
  assert.ok(perDay(r2.lessons, 'Г').every((x) => holes(x) === 0));
  assert.ok(r2.unplaced.length && /преподаватель|окна/.test(r2.unplaced[0].reason), 'причина указана');
});

test('рабочая неделя: общая → по курсу → правило → группа; рабочая суббота; сокращённый день', () => {
  const g = grp('Г', { courseManual: 'c2' });
  const s = { workDays: [0, 1, 2, 3, 4], workDaysByCourse: { c1: [0, 1, 2] } };
  assert.deepEqual(workDaysOf(g, s), [0, 1, 2, 3, 4]);
  assert.deepEqual(workDaysOf({ ...g, courseManual: 'c1' }, s), [0, 1, 2]);
  assert.deepEqual(workDaysOf({ ...g, courseManual: 'c1', ruleWorkDays: [3] }, s), [3]);
  assert.deepEqual(workDaysOf({ ...g, ruleWorkDays: [3], workDays: [0, 5] }, s), [0, 5]);
  assert.equal(dayStatus(g, '2026-10-10', s), 'off', 'суббота — не учебная');
  const sp = { ...s, specialDays: [{ from: '2026-10-10', to: '2026-10-10', kind: 'work' }, { from: '2026-10-06', to: '2026-10-06', kind: 'short', maxPairs: 2 }] };
  assert.equal(dayStatus(g, '2026-10-10', sp), 'study', 'рабочая суббота');
  assert.deepEqual(dayLimits(g, '2026-10-06', sp), { min: 2, max: 2, short: true });
  assert.deepEqual(dayLimits(g, '2026-10-10', { maxPairsPerDay: 4, minPairsPerDay: 3, maxPairsByDay: [0, 0, 0, 0, 0, 3] }), { min: 3, max: 3, short: false });
  // каникулы только одному курсу
  const h = { holidays: [{ from: '2026-10-05', to: '2026-10-10', scope: 'c1' }] };
  assert.equal(dayStatus(g, WK, h), 'study'); assert.equal(dayStatus({ ...g, courseManual: 'c1' }, WK, h), 'holiday');
});

test('вместимость недели: лишнее урезается по отставанию, 5 пар добираются до 6', () => {
  const g = grp('Г');
  const s = { minPairsPerDay: 3, maxPairsPerDay: 4, workDays: [0, 1, 2, 3, 4] };
  const room = weekRoom(g, WK, s);
  assert.equal(room.study.length, 5);
  const rows = [row('А', 'Г', 'Т', 14, { need: { count: 14, unit: 'pair', lag: 6, perWeek: 14 } }), row('Б', 'Г', 'Т', 10, { need: { count: 10, unit: 'pair', lag: 0, perWeek: 10 } })];
  const cut = trimToRoom(rows, room);
  assert.deepEqual(cut.map((x) => [x.rowId, x.by]), [['Б', 4]]);
  assert.ok(!fitsFullDays(5, room.limits) && fitsFullDays(6, room.limits) && fitsFullDays(7, room.limits));
  const five = [row('А', 'Г', 'Т', 3, { need: { count: 3, unit: 'pair', remaining: 20 } }), row('Б', 'Г', 'Т', 2, { need: { count: 2, unit: 'pair', remaining: 60 } })];
  assert.deepEqual(topUpDays(five, room).map((x) => [x.rowId, x.by]), [['Б', 1]]);
  const last = [row('А', 'Г', 'Т', 2, { need: { count: 2, unit: 'pair', remaining: 4 } })];
  assert.deepEqual(topUpDays(last, room), [], 'часов больше нет — короткий день остаётся');
});

test('план П/О: только в разрешённые дни, ровно столько дней в неделю', () => {
  const g = grp('Г', { training: [{ id: 'x', from: '2026-10-05', to: '2026-10-31', days: [1, 3], perWeek: 2 }, { id: 'y', from: '2026-11-02', to: '2026-11-30', days: [], perWeek: 0 }] });
  assert.deepEqual(trainingPlan(g, WK, {}), { days: [1, 3], perWeek: 2, own: true });
  const r = { id: 'ПО', groupId: 'Г', subject: 'П/О', kind: 'training', teacherIds: ['М'], hoursYear: 200, source: 'kundoluk' };
  const n = (wk) => computeNeeds([r], wk, { settings: {}, groups: new Map([['Г', g]]) }).get('ПО');
  assert.equal(n(WK).count, 2); assert.equal(n('2026-11-02').count, 0);
  const room = weekRoom(g, WK, {});
  const res = generate({ load: [{ ...r, need: { count: 2, unit: 'day' } }, row('А', 'Г', 'Т', 6)], dir: { groups: [{ ...g, limits: room.limits, trainDays: room.trainDays }], teachers: [tch('М'), tch('Т')] }, settings: {}, options: { iterations: 1000 } });
  assert.deepEqual(res.lessons.filter((l) => l.allDay).map((l) => l.day).sort(), [1, 3]);
  const c = validate([{ id: 'q', groupId: 'Г', day: 0, allDay: true, kind: 'training', subject: 'П/О', teacherIds: ['М'] }], { groups: [g], teachers: [tch('М')] }, {}, WK);
  assert.ok(c.some((x) => /по плану — Вт, Чт/.test(x.msg)));
});

test('график П/П: закрасить недели, вернуть учёбу, посчитать конец по часам', () => {
  let g = grp('Г');
  g = { ...g, practice: paintWeeks(g, ['2026-10-05', '2026-10-12', '2026-10-19'], 'mt') };
  assert.equal(g.practice.length, 1, 'соседние недели — один период');
  assert.deepEqual([g.practice[0].from, g.practice[0].to], ['2026-10-05', '2026-10-24']);
  assert.equal(weekKind(g, '2026-10-12'), 'mt');
  g = { ...g, practice: paintWeeks(g, ['2026-10-12'], 'study') };
  assert.deepEqual(['2026-10-05', '2026-10-12', '2026-10-19'].map((w) => weekKind(g, w)), ['mt', 'study', 'mt']);
  const kd = grp('К', { practice: [{ id: 'k', from: WK, to: '2026-10-10', days: [0, 1, 2, 3, 4, 5], source: 'kundoluk' }] });
  assert.equal(weekKind({ ...kd, practice: paintWeeks(kd, [WK], 'study') }, WK), 'study', 'ручное важнее Kundoluk');
  assert.deepEqual(practiceEnd(grp('Г', { practiceHours: 6 }), WK, PRESETS.mt, 48), { to: '2026-10-15', days: 8, hours: 48 });
});

test('симуляция года: успевает — не успевает — после урезания недели', () => {
  const mk = (hours) => [1, 2, 3, 4].map((i) => ({ id: 'R' + i, groupId: 'Г', subject: 'П' + i, kind: 'lesson', teacherIds: ['Т'], hoursYear: hours, source: 'kundoluk' }));
  const run = (hours, settings = {}, loss = 0) => simulateYear({ rows: mk(hours), groups: [grp('Г')], teachers: [tch('Т', { maxPerDay: 4 })], weekId: '2027-01-11', taught: new Map(), settings: { holidays: [{ from: '2027-03-22', to: '2027-03-27' }], minPairsPerDay: 3, maxPairsPerDay: 4, ...settings }, loss });
  const ok = run(150);
  assert.equal(ok.groups[0].status, 'ok'); assert.equal(ok.groups[0].left, 0); assert.ok(ok.groups[0].finish);
  assert.ok(ok.groups[0].weeks.every((w) => w.pairs <= w.room), 'не больше вместимости');
  const late = run(330);
  assert.equal(late.groups[0].status, 'late'); assert.ok(late.groups[0].left > 0 && late.groups[0].tips.length);
  assert.ok(run(230).groups[0].left < run(230, { workDays: [0, 1, 2] }).groups[0].left, 'меньше учебных дней — больше остаётся');
  assert.equal(run(150, {}, 0.1).groups[0].left, 0, 'сорванные 10 % догоняются');
  assert.equal(ok.groups[0].weeks.find((w) => w.weekId === '2027-03-22').pairs, 0, 'в каникулы занятий нет');
});

test('свой учебный год: курс и группа важнее дат Kundoluk', () => {
  const b = eduYearBounds('2026-12-14', { yearEnd: '2027-06-30', endMD: '05-31', startMD: '09-14' });
  assert.deepEqual([isoDate(b.start), isoDate(b.end)], ['2026-09-14', '2027-05-31']);
});

const service = async () => {
  const s = new ScheduleService(new MemoryStore());
  await s.saveSettings({ kundolukMaster: false });
  await s.saveDirectory({ groups: [grp('G1', { code: 'АА-1' }), grp('G2', { code: 'ББ-2' })], teachers: [tch('T1', { short: 'Первый А.' }), tch('T2', { short: 'Второй Б.' })] });
  return s;
};
const les = (id, g, day, i, x = {}) => ({ id, groupId: g, day, start: S1[i], end: E1[i], pair: i + 1, subject: 'Физика', subjectFull: 'Физика', kind: 'lesson', teacherIds: ['T1'], room: '', subgroup: 0, ...x });

test('правка урока: «не проведён» и замена не теряются; закреплённое место не занять', async () => {
  const s = await service();
  await s.applyGenerated(WK, [les('a', 'G1', 0, 0), les('b', 'G1', 0, 1, { locked: true }), les('c', 'G2', 1, 0)]);
  await s.cancelLesson(WK, 'a', 'болезнь');
  await s.setSubstitute(WK, 'c', 'T2');
  let w = (await s.getWeek(WK)).draft;
  await s.upsertLesson(WK, { ...w.find((l) => l.id === 'a'), room: '12' });
  await s.upsertLesson(WK, { ...w.find((l) => l.id === 'c'), room: '14' });
  w = (await s.getWeek(WK)).draft;
  assert.equal(w.find((l) => l.id === 'a').cancelled.reason, 'болезнь');
  assert.deepEqual(w.find((l) => l.id === 'c').substituteFor, ['T1']);
  await assert.rejects(s.moveLesson(WK, 'a', { day: 0, start: S1[1] }), /закреплён/);
});

test('копия и подготовка недели: по плану, закреплённое остаётся, каникулы пропускаются', async () => {
  const s = await service();
  await s.applyGenerated(WK, [les('a', 'G1', 0, 0, { cancelled: { reason: 'x' } }), les('b', 'G1', 0, 1, { teacherIds: ['T2'], substituteFor: ['T1'] }), les('c', 'G1', 0, 2)]);
  const next = '2026-10-12';
  await s.applyGenerated(next, [les('z', 'G1', 0, 1, { locked: true, subject: 'Химия' })]);
  await s.copyWeek(WK, next, 'draft');
  const w = (await s.getWeek(next)).draft;
  assert.ok(w.some((l) => l.id === 'z' && l.subject === 'Химия'), 'закреплённый урок не тронут');
  assert.ok(w.every((l) => !l.cancelled && !l.substituteFor), 'отмены и замены не копируются');
  assert.deepEqual(w.filter((l) => l.id !== 'z').map((l) => l.start).sort(), [S1[0], S1[2]]);
  // прошлая неделя пустая (каникулы) — основа берётся из последней недели с уроками
  await s.deriveLoad(WK, ['G1']);
  const r = await s.prepareWeek('2026-10-26', { basis: 'prev' });
  assert.ok(r.lessons >= 3 && !r.skipped);
});

test('настройки: пустое число не становится нулём, ошибка понятна; скрытую группу нагрузка не возвращает', async () => {
  const s = await service();
  await s.saveSettings({ maxPairsPerDay: '', hoursPerPair: '2' });
  assert.equal((await s.settings()).maxPairsPerDay, 4);
  await assert.rejects(s.saveSettings({ maxPairsPerDay: 0 }), /от 1 до 8/);
  await assert.rejects(s.saveSettings({ minPairsPerDay: 5 }), /больше максимума/);
  await assert.rejects(s.saveSettings({ holidays: [{ from: '2026-10-10', to: '2026-10-01', name: 'Осень' }] }), /раньше начала/);
  const det = { gradeId: 'kd1', gradeName: 'ВВ-3', objectId: 'o', items: [{ objectId: 'i', subjectName: 'Физика', yearHour: 40 }] };
  await s.importKundolukLoad({ details: [det] });
  const g = (await s.dir()).groups.find((x) => x.kundolukId === 'kd1');
  await s.saveDirectory({ groups: [{ id: g.id, inactive: true }] });
  await s.importKundolukLoad({ details: [det] });
  assert.equal((await s.dir()).groups.find((x) => x.id === g.id).inactive, true);
});

test('П/П: пройдено ровно столько, сколько дней графика прошло; без графика — ничего', () => {
  const row = { id: 'p', groupId: 'g', source: 'kundoluk', kind: 'practice', hoursYear: 420, yearStart: '2026-09-01', yearEnd: '2027-06-30' };
  const settings = { hoursPerPair: 2, daysPerWeek: 6, practiceHoursByCourse: { c1: 7, c2: 7, m10: 7 }, holidays: [{ from: '2026-12-28', to: '2027-01-09' }] };
  const left = (practice, wk) => computeNeeds([row], wk, { settings, groups: new Map([['g', { id: 'g', code: 'A-1/25', practice }]]) }).get('p').remaining;
  const mt = (from, to) => [{ id: 'x', from, to, days: [0, 1, 2, 3], restOff: false }];
  assert.equal(left([], '2027-02-01'), 420);
  assert.equal(left(mt('2027-02-01', '2027-05-29'), '2027-02-01'), 420, 'будущая практика не считается пройденной');
  assert.equal(left(mt('2027-01-18', '2027-05-29'), '2027-02-01'), 420 - 8 * 7, 'прошло две недели Пн–Чт');
  assert.equal(left(mt('2027-01-18', '2027-02-06'), '2027-02-01'), 420 - 8 * 7, 'от длины будущего графика не зависит');
});

test('график и симуляция через сервис; отмена закраски; чужой файл не восстанавливается', async () => {
  const s = await service();
  const r = await s.paintGraph({ items: [{ groupId: 'G1', weekIds: [WK] }], kind: 'mf' });
  assert.equal(weekKind((await s.dir()).groups.find((g) => g.id === 'G1'), WK), 'mf');
  await s.saveDirectory({ groups: r.undo });
  assert.equal(weekKind((await s.dir()).groups.find((g) => g.id === 'G1'), WK), 'study');
  const sim = await s.simulate(WK, { maxPairs: 3 });
  assert.deepEqual(sim.groups, [], 'без часов в год считать нечего');
  await assert.rejects(s.restore({ чужое: 1 }), /не резервная копия/);
  const b = await s.backup();
  assert.ok(b.dir && (await s.restore(b)).keys);
});

// ---------- часы П/П и дуальное обучение ----------
test('часы П/П: по курсу 7/8/8, важнее — правило, группа, период; часы П/О отдельно', async () => {
  const s = await service(); const st = await s.settings();
  assert.deepEqual(['c1', 'c2', 'm10'].map((c) => practiceHoursOf(grp('Г', { courseManual: c }), st)), [7, 8, 8]);
  const g = grp('Г', { courseManual: 'c1', rulePracticeHours: 6, practice: [{ from: WK, to: '2026-10-10', days: [0, 1], hours: 5 }] });
  assert.equal(practiceHoursOf(g, st), 6);
  assert.equal(practiceHoursOf({ ...g, practiceHours: 9 }, st), 9);
  assert.equal(practiceHoursOf(g, st, WK), 5, 'у периода — свои часы');
  assert.equal(countDays(g, WK, parseIso('2026-10-10'), st).practiceH, 10);
  await assert.rejects(s.saveSettings({ practiceHoursByCourse: { c1: 20 } }), /от 1 до 12/);
  await s.saveSettings({ practiceHoursByCourse: { c1: 6 } });
  assert.deepEqual((await s.settings()).practiceHoursByCourse, { c1: 6, c2: 8, m10: 8 }, 'остальные курсы не сбились');
});

test('каникулы: П/П и дуальное продолжаются, только если так отмечено', () => {
  const g = grp('Г', { practice: [{ from: WK, to: '2026-10-10', days: [0, 1, 2, 3, 4], kind: 'dual' }] });
  const h = { from: WK, to: '2026-10-10' };
  assert.equal(dayStatus(g, WK, { holidays: [h] }), 'holiday');
  assert.equal(dayStatus(g, WK, { holidays: [{ ...h, keepPractice: true }] }), 'dual');
  assert.equal(dayStatus(g, '2026-10-10', { holidays: [{ ...h, keepPractice: true }] }), 'holiday', 'день в лицее — всё равно каникулы');
});

const DS = { hoursPerPair: 2, daysPerWeek: 6, reserveWeeks: 0, minPairsPerDay: 1, maxPairsPerDay: 4, practiceHoursByCourse: { c1: 7, c2: 8, m10: 8 }, dayHoursByCourse: { c1: 6, c2: 7, m10: 7 }, holidays: [{ from: '2026-08-31', to: '2026-08-31' }] };
const dualGroup = (x = {}) => grp('D1', { courseManual: 'm10', practice: [{ id: 'p', from: '2026-11-30', to: '2027-06-12', days: [0, 1, 2, 3, 5], restOff: false, kind: 'dual', source: 'manual' }], ...x });
const kdRow = (id, subject, hoursYear, x = {}) => ({ id, groupId: 'D1', source: 'kundoluk', subject, subjectFull: subject, kind: 'lesson', teacherIds: ['T1'], hoursYear, yearStart: '2026-09-14', yearEnd: '2027-06-12', ...x });
const dualRows = () => [kdRow('kg', 'Кыргызский язык', 60), kdRow('fv', 'Физическая культура', 60), kdRow('sp', 'Электроматериаловедение', 120), kdRow('po', 'П/О', 400, { kind: 'training', subjectFull: 'Производственное обучение' }), kdRow('pp', 'П/П', 480, { kind: 'practice', subjectFull: 'Производственная практика' })];

test('дуальное: где читается предмет; завуч может поменять', () => {
  const place = (n, s, k = 'lesson') => dualPlace({ subject: n, subjectFull: n, kind: k }, s);
  assert.deepEqual(['Кыргызский язык', 'Физическая культура', 'Иностранный язык', 'История', 'Основы бизнеса и предпринимательства'].map((n) => place(n)), Array(5).fill('lyceum'));
  assert.deepEqual(['Электроматериаловедение', 'Чтение чертежей и схем', 'Информационные технологии в профессиональной деятельности', 'Физиология питания'].map((n) => place(n)), Array(4).fill('work'));
  assert.equal(place('Производственное обучение', {}, 'training'), 'work');
  assert.equal(place('Электроматериаловедение', { dualSubjects: { электроматериаловедение: 'lyceum' } }), 'lyceum');
  assert.equal(place('Производственная практика', { dualSubjects: { 'производственная практика': 'lyceum' } }, 'practice'), 'work', 'П/П всегда на предприятии');
});

test('дуальное: в лицее — только общие предметы, часы предприятия делятся по остатку', () => {
  const g = dualGroup(), gm = new Map([['D1', g]]), rows = dualRows();
  assert.equal(weekKind(g, '2027-01-11'), 'dual'); assert.match(periodLabel(g.practice[0]), /в лицее Пт/);
  const at = (wk) => computeNeeds(rows, wk, { settings: DS, groups: gm });
  const before = at('2026-11-23'), a = at('2027-02-01'), b = at('2027-02-08');
  assert.ok(before.get('sp').away === false && before.get('sp').count + before.get('po').count > 0, 'до начала — обычные занятия');
  for (const id of ['sp', 'po', 'pp']) { assert.equal(a.get(id).count, 0, id + ' в лицее не ставится'); assert.ok(a.get(id).away || id === 'pp'); }
  const gain = ['sp', 'po', 'pp'].reduce((n, id) => n + b.get(id).taught - a.get(id).taught, 0);
  assert.ok(Math.abs(gain - 40) <= 2, `неделя = 5 дней × 8 ч, а вышло ${gain}`);
  assert.ok(b.get('pp').taught - a.get('pp').taught > b.get('sp').taught - a.get('sp').taught, 'где осталось больше — туда больше часов');
  // введённое вручную: дальше считаются дуальные дни после отметки
  const m = computeNeeds(rows.map((r) => (r.id === 'sp' ? { ...r, taughtManual: 120, taughtAsOf: '2027-01-11' } : r)), '2027-02-01', { settings: DS, groups: gm });
  assert.equal(m.get('sp').remaining, 0);
});

test('дуальное: симуляция заканчивает план; спецпредметы в лицее не стоят', () => {
  const g = dualGroup(), rows = dualRows(), wk = '2026-11-30';
  const taught = new Map([...computeNeeds(rows, wk, { settings: DS, groups: new Map([['D1', g]]) })].map(([id, n]) => [id, n.taught]));
  const sim = simulateYear({ rows, groups: [g], teachers: [{ id: 'T1', short: 'Т' }], weekId: wk, taught, settings: DS });
  const q = sim.groups[0];
  assert.equal(q.status, 'ok', JSON.stringify(q.tips)); assert.equal(q.left, 0);
  assert.equal(q.dual.days, 28 * 5); assert.equal(q.dual.hours, 28 * 40);
  assert.ok(q.weeks.every((w) => w.train === 0 && w.pairs <= 4), 'в лицее — один день общих предметов');
  // мало дуальных дней — программа говорит, сколько не хватает
  const few = simulateYear({ rows, groups: [dualGroup({ practice: [{ ...g.practice[0], days: [0] }], workDays: [0, 4] })], teachers: [], weekId: wk, taught, settings: DS }).groups[0];
  assert.notEqual(few.status, 'ok'); assert.ok(few.dual.short > 0 && few.tips.some((t) => /предприятии/.test(t.text)));
});

test('дуальное через сервис: закраска, составление, дни «Дуальное» вместо П/П', async () => {
  const s = await service(); const wk = '2027-01-11';
  await s.saveDirectory({ groups: [{ ...dualGroup({ practice: [] }), code: 'ДО-1' }] });
  const l = (id, d, i, subject, x = {}) => ({ id, groupId: 'D1', day: d, start: S1[i], end: E1[i], subject, subjectFull: subject, kind: 'lesson', teacherIds: ['T1'], ...x });
  await s.applyGenerated(wk, [l('q1', 0, 0, 'Электроматериаловедение'), l('q2', 4, 0, 'Кыргызский язык'), { id: 'q3', groupId: 'D1', day: 1, start: null, end: null, allDay: true, subject: 'П/П', kind: 'practice', teacherIds: [], source: 'graph' }]);
  await s.paintGraph({ items: [{ groupId: 'D1', weekIds: [wk] }], kind: 'dual', custom: { days: [0, 1, 2, 3, 5], hours: 7 } });
  await s.applyGraphToWeek(wk);
  const w = (await s.getWeek(wk)).draft.filter((x) => x.groupId === 'D1');
  assert.deepEqual(w.filter((x) => x.dual).map((x) => x.day).sort(), [0, 1, 2, 3, 5]);
  assert.ok(w.some((x) => x.id === 'q2') && !w.some((x) => x.id === 'q1' || x.id === 'q3'), 'день в лицее цел, остальное заменено');
  const g = (await s.dir()).groups.find((x) => x.id === 'D1');
  assert.equal(practiceHoursOf(g, await s.settings(), wk), 7); assert.equal(addDays(wk, 5), g.practice[0].to);
});

// ---------- база в облаке ----------
function fakeCol() {
  const m = new Map(), log = []; const pick = (d, o) => (o && o.projection ? { _id: d._id, updatedAt: d.updatedAt } : structuredClone(d));
  return { m, log,
    async findOne(q, o) { log.push(o ? 'сверка' : 'чтение'); const d = m.get(q._id); return d ? pick(d, o) : null; },
    find(q, o) { log.push(o ? 'список' : 'пачка'); const xs = [...m.values()].filter((d) => (q._id instanceof RegExp ? q._id.test(d._id) : q._id.$in.includes(d._id))); return { toArray: async () => xs.map((d) => pick(d, o)) }; },
    async updateOne(q, u) { log.push('запись'); m.set(q._id, { _id: q._id, ...structuredClone(u.$set) }); }, async deleteOne(q) { m.delete(q._id); } };
}
test('база: одно подключение, перечитывается только изменившееся, правки копий не портят память', async () => {
  const { MongoStore } = await import('../lib/stores-node.js');
  const col = fakeCol(); let opened = 0;
  const s = new MongoStore('mongodb://x', 'т', { connect: async () => { opened++; await new Promise((r) => setTimeout(r, 10)); return col; } });
  await Promise.all([s.get('dir'), s.get('load'), s.keys('week:')]); assert.equal(opened, 1);
  for (let i = 0; i < 30; i++) col.m.set('week:' + i, { _id: 'week:' + i, updatedAt: new Date(1000 + i), value: { n: i } });
  assert.equal((await s.keys('week:')).length, 30); col.log.length = 0;
  for (let i = 0; i < 30; i++) assert.equal((await s.get('week:' + i)).n, i);
  assert.deepEqual(col.log, [], 'недели уже в памяти');
  const a = await s.get('week:1'); a.n = 99; assert.equal((await s.get('week:1')).n, 1);
  // другой сервер изменил неделю — увидим после сверки, остальное не перечитываем
  col.m.set('week:2', { _id: 'week:2', updatedAt: new Date(5000), value: { n: 'новое' } }); await s.keys('week:');
  assert.equal((await s.get('week:2')).n, 'новое'); assert.deepEqual(col.log, ['список', 'пачка']);
  // прошло время — всё сверяется одним запросом, читается только изменившееся
  for (const x of s.mem.values()) x.seen = 0; col.m.set('week:5', { _id: 'week:5', updatedAt: new Date(6000), value: { n: 'ещё' } }); col.log.length = 0;
  for (let i = 0; i < 30; i++) await s.get('week:' + i);
  assert.deepEqual(col.log, ['список', 'чтение']); assert.equal((await s.get('week:5')).n, 'ещё');
  await s.set('week:3', { n: 7, пусто: undefined }); assert.deepEqual(await s.get('week:3'), { n: 7 }); await s.del('week:3'); assert.equal(await s.get('week:3'), null);
  let tries = 0; const bad = new MongoStore('mongodb://u:тайна@x', 'т', { connect: async () => { tries++; throw new Error('нет связи mongodb://u:тайна@x'); } });
  await assert.rejects(bad.get('a'), (e) => /не отвечает/.test(e.message) && !/тайна/.test(e.message)); await assert.rejects(bad.get('a')); assert.equal(tries, 2);
});

// ---------- отчёт для руководства ----------
test('выполнение плана: часы сходятся, последний день не позже конца года', () => {
  const x = (kind, hoursYear, taught, left, late) => ({ kind, hoursYear, taught, left, late });
  const g = { end: '2027-06-12', finish: '2027-06-07', subjects: [x('lesson', 68, 20, 10.4, true), x('lesson', 34, 10, 1, false), x('training', 100, 40, 0, false), x('practice', 80, 0, 24, true)] };
  const q = progressOf(g);
  assert.deepEqual([q.year, q.taught, q.lost, q.lostStudy, q.lostPractice, q.ahead], [282, 70, 34, 10, 24, 178]);
  assert.equal(q.taught + q.ahead + q.lost, q.year); assert.ok(q.pctEnd < 100);
  assert.equal(progressSum([g, g]).lost, 68);
  assert.equal(finishDay(g), '2027-06-12'); assert.equal(finishDay({ end: '2027-07-05', finish: '2027-06-07' }), '2027-06-12');
});
test('отчёт в Word: сводка, страница группы, источник прочитанных часов', async () => {
  const docx = await import('docx'), { buildPlanReport, planReportName } = await import('../lib/report-docx.js'), JSZip = (await import('jszip')).default;
  const s = await service(), wk = '2027-01-11';
  await s.saveSettings({ kundolukMaster: false });
  await s.store.set('load', { rows: [...dualRows(), ...dualRows().map((r) => ({ ...r, id: r.id + '2', groupId: 'D2' }))] });
  await s.saveDirectory({ groups: [{ ...dualGroup(), code: 'ДО-1' }, { ...dualGroup({ practice: [] }), id: 'D2', code: 'ДО/2-1' }] });
  const text = async (data, o) => { const z = await JSZip.loadAsync(await docx.Packer.toBuffer(buildPlanReport(docx, data, o))); return (await z.file('word/document.xml').async('string')).replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, ''); };
  const all = await s.planReport(wk), t = await text(all);
  assert.equal(all.groups.length, 2); assert.ok(all.groups.every((g) => g.fact === 'plan' && g.months.length));
  assert.match(t, /Выполнение учебного плана/); assert.match(t, /расчёт по доле прошедших учебных дней/); assert.match(t, /Группа ДО-1/); assert.match(t, /Группа ДО\/2-1/); assert.match(t, /Электроматериаловедение \(на предприятии\)/);
  assert.doesNotMatch(t, /undefined|NaN|\*\*/);
  const short = await text(all, { detail: false }); assert.doesNotMatch(short, /Группа ДО-1/); assert.match(short, /ДО-1/);
  const one = await s.planReport(wk, { groupIds: ['D2'] }); assert.equal(one.groups.length, 1);
  assert.equal(planReportName(one), 'Выполнение_плана_ДО-2-1_2027-01-11.docx'); assert.match(await text(one), /группа ДО\/2-1/);
});

// ---------- заявки, роли, копии, кабинеты, месяц ----------
const WD = '2027-01-11', T0 = Date.parse('2027-01-11T02:00:00Z'); // понедельник, 08:00 в Бишкеке
async function school() {
  const s = await service();
  await s.saveSettings({ kundolukMaster: false });
  await s.saveDirectory({ groups: [{ id: 'G1', code: 'ДО-1', slots: S1, ends: E1, curator: 'Мастеров Марат Маратович', homeRoom: '101' }, { id: 'G2', code: 'ДО-2', slots: S1, ends: E1, homeRoom: '102' }],
    teachers: [{ id: 'T1', short: 'Первый А.', full: 'Первый Асан', surveyToken: 'tok1' }, { id: 'T2', short: 'Второй Б.', full: 'Второй Бакыт', surveyToken: 'tok2' }, { id: 'T3', short: 'Мастеров М. М.', full: 'Мастеров Марат Маратович', surveyToken: 'tok3' }] });
  const l = (id, g, d, i, t, x = {}) => ({ id, groupId: g, day: d, start: S1[i], end: E1[i], subject: 'Физика', subjectFull: 'Физика', kind: 'lesson', teacherIds: [t], ...x });
  await s.applyGenerated(WD, [l('a', 'G1', 0, 0, 'T1'), l('b', 'G1', 0, 2, 'T1'), l('c', 'G2', 1, 0, 'T1'), l('d', 'G2', 0, 1, 'T2')]);
  await s.publish(WD, { force: true });
  return s;
}
test('заявка: только до начала занятия, без повторов; чужие заявки и группы закрыты', async () => {
  const s = await school(), at = (h, m = 0) => T0 + ((h - 8) * 60 + m) * 60000;
  await assert.rejects(s.requestCreate('tok1', { date: WD, lessonIds: ['a'], reason: 'болезнь' }, at(8, 5)), /уже началось/);
  await assert.rejects(s.requestCreate('tok1', { date: WD, reason: 'болезнь' }, at(15)), /уже начались/);
  await assert.rejects(s.requestCreate('tok1', { date: '2027-01-10', reason: 'болезнь' }, at(8)), /прошёл/);
  await assert.rejects(s.requestCreate('tok1', { date: WD, lessonIds: ['d'], reason: 'болезнь' }, at(7)), /обновите/, 'чужое занятие');
  await assert.rejects(s.requestCreate('нет', { date: WD, reason: 'болезнь' }, at(7)), /недействительна/);
  const r = await s.requestCreate('tok1', { date: WD, lessonIds: ['b'], reason: 'командировка', proposeTeacherId: 'T2' }, at(8, 5));
  assert.equal(r.status, 'new'); assert.equal(r.propose, 'Второй Б.'); assert.equal(r.whole, false);
  await assert.rejects(s.requestCreate('tok1', { date: WD, lessonIds: ['b'], reason: 'болезнь' }, at(8, 6)), /уже отправлена/);
  await assert.rejects(s.requestWithdraw('tok2', r.id), /не найдена/);
  assert.equal((await s.getWeek(WD)).draft.find((l) => l.id === 'b').teacherIds[0], 'T1', 'заявка сама расписание не меняет');
  assert.equal((await s.teacherHome('tok3')).groups[0].code, 'ДО-1', 'куратор видит свою группу');
  assert.equal((await s.teacherGroupWeek('tok3', 'G1', WD)).lessons.length, 2);
  await assert.rejects(s.teacherGroupWeek('tok3', 'G2', WD), /не ваша/);
});
test('заявка: замена видна всем сразу, остальные правки черновика — нет; причина ученикам не показывается', async () => {
  const s = await school(); const r = await s.requestCreate('tok1', { date: WD, lessonIds: ['b'], reason: 'болезнь', proposeTeacherId: 'T2' }, T0 - 3600000);
  await s.moveLesson(WD, 'd', { day: 3, start: S1[0] }); // незаконченная правка завуча
  const p = await s.requestPlan(r.id); assert.deepEqual(p.lessons.map((l) => l.lessonId), ['b']); const o = p.lessons[0].options[p.lessons[0].best]; assert.equal(o.teacherId, 'T2'); assert.match(o.label, /предлагает сам/);
  const a = await s.requestAccept(r.id, { pairs: [{ lessonId: 'b', type: 'teacher', teacherId: 'T2' }], note: 'Выздоравливайте' }); assert.equal(a.version, 2);
  const g1 = await s.groupWeek('G1', WD), b = g1.lessons.find((l) => l.id === 'b'); assert.deepEqual([b.state, b.teachers, b.was], ['substitute', ['Второй Б.'], ['Первый А.']]);
  assert.equal((await s.groupWeek('G2', WD)).lessons.find((l) => l.id === 'd').day, 0, 'перенос остался в черновике');
  await assert.rejects(s.requestAccept(r.id, {}), /уже ответили/);
  await s.cancelLesson(WD, 'a', 'болеет гриппом'); await s.publishLessons(WD, ['a'], 'Отмена');
  assert.doesNotMatch(JSON.stringify([await s.publicSchedule({ weekId: WD }), await s.groupWeek('G1', WD), await s.dayOverview(WD)]), /грипп|болезнь|tok1/);
  const j = await s.subsJournal({ from: WD, to: '2027-01-16' }); assert.deepEqual(j.total, { subs: 1, cancelled: 1 }); assert.equal(j.absent[0].short, 'Первый А.'); assert.equal(j.subs[0].short, 'Второй Б.');
  assert.deepEqual((await s.dayOverview(WD)).counts, { lessons: 3, subs: 1, cancelled: 1, practice: 0 });
});
test('заявка на весь день до публикации: программа не ставит этому преподавателю занятия', async () => {
  const s = await school(), wk = '2027-01-18'; const r = await s.requestCreate('tok1', { date: '2027-01-19', reason: 'командировка' }, T0);
  assert.equal(r.whole, true); await s.requestAccept(r.id, {});
  await s.store.set('load', { rows: [0, 1, 2, 3].map((i) => ({ id: 'r' + i, groupId: 'G1', subject: 'П' + i, subjectFull: 'П' + i, kind: 'lesson', teacherIds: ['T1'], pairsPerWeek: 3, source: 'manual' })) });
  const g = await s.generate(wk, { mode: 'rebuild', iterations: 3000 }); assert.ok(g.lessons.length >= 9 && g.lessons.every((l) => l.day !== 1));
});
test('вход: роли, подбор пароля, смена кода; в копию коды не попадают', async () => {
  const { Access } = await import('../lib/access-node.js'), { Backups } = await import('../lib/backup-node.js');
  const s = await school(), a = new Access(s.store, 'пароль-завуча');
  await assert.rejects(a.loginManager('123456', 'x'), /не включён/); await assert.rejects(a.setManager('123'), /не меньше 6/);
  await a.setManager('код-руководства'); const m = (await a.loginManager('код-руководства', 'x')).token, z = (await a.loginAdmin('пароль-завуча', 'x')).token;
  assert.deepEqual([await a.role(m), await a.role(z), await a.role(''), await a.role(m + 'x'), await a.role(z, Date.now() + 40 * 86400000)], ['manager', 'admin', null, null, null]);
  assert.equal(await new Access(s.store, 'другой пароль').role(z), null, 'после смены пароля старый вход не действует');
  for (let i = 0; i < 8; i++) await assert.rejects(a.loginAdmin('мимо', 'y'), /Неверный/);
  await assert.rejects(a.loginAdmin('пароль-завуча', 'y'), /Слишком много/); assert.ok((await a.loginAdmin('пароль-завуча', 'z')).token, 'другой адрес не заблокирован');
  await new Promise((r) => setTimeout(r, 3)); await a.setManager('новый-код'); assert.equal(await a.role(m), null);
  assert.doesNotMatch(JSON.stringify(await s.store.get('access')), /код-руководства|новый-код|пароль/);
  const b = new Backups(s.store, s); assert.ok(await b.tick(T0)); assert.equal(await b.tick(T0 + 3600000), null, 'за день — одна'); assert.ok(await b.tick(T0 + 86400000));
  const data = await b.read('2027-01-11'); assert.ok(data.dir && !('access' in data) && !Object.keys(data).some((k) => k.startsWith('bak')));
  await s.saveDirectory({ groups: [{ id: 'G1', code: 'ДРУГАЯ' }] }); await b.restore('2027-01-11'); assert.equal((await s.dir()).groups.find((g) => g.id === 'G1').code, 'ДО-1');
  assert.ok((await b.list()).some((x) => x.kind === 'before')); assert.ok(await a.role((await a.loginManager('новый-код', 'q')).token), 'восстановление не сбросило вход');
  for (let i = 2; i < 40; i++) await b.tick(T0 + i * 86400000); const autos = (await b.list()).filter((x) => x.kind === 'auto'); assert.ok(autos.length <= 17 && autos.some((x) => x.id === '2027-02-01'), `хранится ${autos.length}`);
});
test('кабинеты: группа сидит у себя, исключения — правило предмета и свой кабинет преподавателя', async () => {
  const { roomFor } = await import('../lib/rooms.js'); const g = { homeRoom: '101' }, S = { subjectRules: [{ id: 'x', subject: 'Физкультура', room: 'с/з' }] };
  assert.equal(roomFor({ subject: 'Химия', subjectFull: 'Химия' }, g, { room: '305' }, S), '101');
  assert.equal(roomFor({ subject: 'Химия', subjectFull: 'Химия' }, g, { room: '305', ownRoom: true }, S), '305');
  assert.equal(roomFor({ subject: 'Физкультура', subjectFull: 'Физкультура' }, g, { room: '305', ownRoom: true }, S), 'с/з');
  assert.equal(roomFor({ subject: 'Химия', row: { room: '7' } }, g, {}, S), '7'); assert.equal(roomFor({ subject: 'П/П', kind: 'practice' }, g, {}, S), '');
  const s = await school(); await s.upsertLesson(WD, { groupId: 'G1', day: 2, start: S1[0], subject: 'Химия', teacherIds: ['T2'] }); assert.equal((await s.getWeek(WD)).draft.find((l) => l.subject === 'Химия').room, '101');
  const r = await s.fillRooms(WD); assert.equal(r.set, 4); assert.equal((await s.getWeek(WD)).draft.find((l) => l.id === 'd').room, '102');
});
test('месяц: какие недели входят, один файл Excel; время лицея — Бишкек', async () => {
  const { localNow } = await import('../lib/util.js'), { buildMonthWorkbook } = await import('../lib/export-xlsx.js'), ExcelJS = (await import('exceljs')).default;
  assert.deepEqual(localNow(Date.parse('2027-01-10T19:30:00Z')), { date: '2027-01-11', time: '01:30', min: 90, dow: 0, weekId: '2027-01-11' });
  const s = await school(); assert.deepEqual(s.monthWeeks('2027-01'), ['2026-12-28', '2027-01-04', '2027-01-11', '2027-01-18', '2027-01-25']); assert.deepEqual(s.monthWeeks('2027-08').slice(0, 2), ['2027-08-02', '2027-08-09'], '1 августа — воскресенье');
  await assert.rejects(s.exportMonth('2027-03'), /ни одной/); await s.copyWeek(WD, '2027-01-18', 'draft');
  const m = await s.exportMonth('2027-01'); assert.deepEqual(m.weeks.map((w) => w.source), [null, null, 'published', 'draft', null]);
  const wb = await buildMonthWorkbook(ExcelJS, m); assert.equal(wb.worksheets[0].name, 'Содержание'); const txt = JSON.stringify(wb.worksheets[1].getSheetValues()); assert.match(txt, /11 ПО 16/); assert.match(txt, /18 ПО 23/); assert.match(txt, /Физика/);
  assert.equal(wb.worksheets[1].rowBreaks ? wb.worksheets[1].rowBreaks.length : 1, 1);
});

// ---------- П/П от начала, архив, отсутствие, день, новый год ----------
const ppGroup = (x = {}) => ({ id: 'G', code: 'ДО-1', kundolukName: 'ДО-1 2.2 2025', ...x });
test('П/П от начала: конец по часам, каникулы и «без занятий» пропускаются, прошлое — по архиву', async () => {
  const { autoPractice, startPractice, startOf } = await import('../lib/practice.js');
  const S = { holidays: [{ from: '2026-12-21', to: '2026-12-26' }], practiceHoursByCourse: { c2: 8 } }, need = { hours: 320, start: '2026-09-01', end: '2027-07-05' };
  const mf = { from: '2026-11-02', days: [0, 1, 2, 3, 4], restOff: true }, run = (g, a, n = need, arch) => autoPractice({ ...g, ...startPractice(g, a) }, n, S, arch);
  let r = run(ppGroup(), mf); assert.deepEqual([r.res.to, r.res.days, r.res.left], ['2027-01-01', 40, 0], '7 недель, каникулы, ещё неделя');
  r = run(ppGroup({ practice: [{ id: 'o', from: '2026-12-28', to: '2027-01-09', days: [], restOff: true, kind: 'off' }] }), mf); assert.equal(r.res.to, '2027-01-15'); assert.equal(r.practice.filter((p) => p.auto).length, 2, 'между частями — перерыв');
  assert.equal(run(ppGroup(), { ...mf, hours: 6 }).res.days, 53, 'свои часы в дне'); assert.equal(run(ppGroup(), { ...mf, from: '2027-06-01' }).res.late, true); assert.ok(run(ppGroup(), { ...mf, from: '2027-06-01' }).res.latest < '2027-06-01');
  const wk = (w, n) => [w, new Set([0, 1, 2, 3, 4].slice(0, n).map((i) => addDays(w, i)))], arch = new Map([wk('2026-11-02', 5), wk('2026-11-09', 5), wk('2026-11-16', 0)]);
  r = run(ppGroup(), mf, need, arch); assert.deepEqual([r.res.days, r.res.left, r.res.stopped], [10, 240, '2026-11-16'], 'вернулись к учёбе — сама не продолжает');
  const g2 = { ...ppGroup(), practice: r.practice }, r2 = run(g2, { ...mf, from: '2027-03-01' }, need, arch); assert.equal(r2.res.days, 30, 'вторая часть — остаток'); assert.ok(r2.practice.some((p) => !p.auto && p.from === '2026-11-02'));
  assert.equal(startOf({ practice: [{ from: '2026-11-02', to: '2026-12-26', days: [0] }, { from: '2027-01-11', to: '2027-03-06', days: [0] }] }).from, '2026-11-02'); assert.equal(startOf({ practice: [{ from: '2026-10-05', to: '2026-10-31', days: [0] }, { from: '2027-03-01', to: '2027-03-20', days: [0] }] }).from, '2027-03-01');
});
test('П/П от начала: конец сдвигается при каникулах, часах и стёртых неделях; отмена возвращает прежнее', async () => {
  const s = await school(); await s.store.set('load', { rows: [{ id: 'p', groupId: 'G1', subject: 'П/П', kind: 'practice', teacherIds: [], hoursYear: 70, source: 'manual' }] });
  await s.saveDirectory({ groups: [{ id: 'G1', courseManual: 'c1', practice: [{ id: 'x', from: '2027-02-01', to: '2027-02-06', days: [0, 1, 2, 3, 4], restOff: true, source: 'manual' }] }] });
  const g = async () => (await s.dir()).groups.find((x) => x.id === 'G1'), end = async () => (await g()).ppAuto.res.to;
  assert.equal((await s.practiceStart({})).items[0].to, '2027-02-12'); assert.equal((await g()).ppAuto, undefined, 'предпросмотр ничего не меняет');
  const r = await s.practiceStart({ apply: true }); assert.equal(await end(), '2027-02-12');
  await s.saveSettings({ holidays: [{ from: '2027-02-08', to: '2027-02-13', name: 'К' }] }); assert.equal(await end(), '2027-02-19');
  await s.paintGraph({ items: [{ groupId: 'G1', weekIds: ['2027-02-01'] }], kind: 'study' }); assert.equal(await end(), '2027-02-26');
  await s.saveSettings({ practiceHoursByCourse: { c1: 5 } }); assert.equal((await g()).ppAuto.res.days, 14);
  await s.saveDirectory({ groups: r.undo }); assert.equal((await g()).ppAuto, null); assert.equal((await g()).practice.length, 1);
});
test('архив: предмет не из нагрузки и лишние часы — в соседний предмет; часы не меняются, день П/П — по часам завуча', async () => {
  const s = await school(), row = (id, subject, h, t = 'T1', x = {}) => ({ id, groupId: 'G1', subject, subjectFull: subject, kind: 'lesson', teacherIds: [t], hoursYear: h, source: 'manual', ...x });
  await s.store.set('load', { rows: [row('a', 'Алгебра', 4), row('g', 'Геометрия', 20), row('f', 'Фреймворки', 40, 'T2'), row('h', 'Химия', 2, 'T2'), row('p', 'Производственная практика', 40, 'T3', { kind: 'practice' })] });
  const L = (date, order, subject, teacher, hours = 2, subjectPaper = subject) => ({ date, order, group: 'ДО-1', subject, subjectPaper, teacher, hours });
  await s.archiveImport({ format: 'paper', data: { lessons: [...['15', '16', '17', '18'].map((d) => L(`2026-09-${d}`, 1, 'Алгебра', 'Первый Асан')), L('2026-09-15', 2, 'Двигатели и моторы', 'Второй Бакыт', 2, 'Спецтех'), L('2026-09-21', 1, 'Производственная практика', 'Мастеров Марат Маратович', 6)] } });
  const b = (await s.archiveList()).total, it = (await s.archiveSuggest()).items.filter((x) => x.lessonIds); assert.deepEqual(it.map((x) => [x.kind, x.rowId, x.lessonIds.length]).sort(), [['over', 'g', 2]].sort(), 'у второго два предмета — программа не угадывает');
  await s.archiveApplySuggest(it.map((x) => x.id)); const a = (await s.archiveList()).total; assert.deepEqual([a.hours, a.teacherHours, a.lessons], [b.hours, b.teacherHours, b.lessons]);
  await s.archiveRematch(); const h = (await s._archTaught('2026-10-05', await s.settings())).hours; assert.deepEqual([h.get('a'), h.get('g'), h.get('p')], [4, 4, 7], 'П/П: 1 день × 7 ч, а не 6 с бумаги');
  await s.saveDirectory({ groups: [{ id: 'G1', practice: [{ id: 'o', from: '2026-09-14', to: '2026-10-03', days: [], restOff: true, kind: 'off', source: 'manual' }] }] }); const off = (await s.archiveSuggest()).items.find((x) => x.kind === 'graph'); assert.deepEqual(off.paint[0].weekIds, ['2026-09-14'], 'неделя 21.09 — была П/П'); await s.archiveApplySuggest([off.id]); assert.equal((await s.dir()).groups[0].practice[0].from, '2026-09-21');
  await s.store.set('load', { rows: (await s.loadRows()).filter((r) => r.id !== 'h') }); assert.equal((await s.archiveSuggest()).items.find((x) => x.kind === 'subject').rowId, 'f', 'теперь предмет у него один');
});
test('долгое отсутствие: новые недели — без него, замены по неделям, вышел раньше — занятия вернулись', async () => {
  const s = await school(), now = Date.now; Date.now = () => T0 - 3 * 3600000;
  try {
    await assert.rejects(s.awaySave({ teacherId: 'T1', from: '2027-01-12', to: '2027-01-11' }), /раньше первого/);
    const x = await s.awaySave({ teacherId: 'T1', from: '2027-01-11', to: '2027-01-24', reason: 'болезнь' }); await assert.rejects(s.awaySave({ teacherId: 'T1', from: '2027-01-20', to: '2027-02-01' }), /уже записано/);
    const p = await s.awayPlan(x.id); assert.deepEqual(p.weeks.map((w) => w.lessons.length), [3]);
    await s.awayApply(x.id, { weeks: [{ weekId: WD, pairs: ['a', 'b', 'c'].map((id) => ({ lessonId: id, type: 'teacher', teacherId: 'T2' })) }] });
    const st = async () => (await s._published(WD)).lessons.filter((l) => l.teacherIds.includes('T2')).length; assert.equal(await st(), 4);
    assert.ok([...(await s._absentDays('2027-01-18')).get('T1')].length === 6); assert.equal((await s._subCounts('2027-01-18')).get('T2'), 3);
    assert.doesNotMatch(JSON.stringify([await s.publicSchedule({ weekId: WD }), await s.dayOverview(WD)]), /болезнь/);
    const e = await s.awayEnd(x.id, '2027-01-11'); assert.equal(e.back, 1, 'вторник вернулся'); assert.equal(await st(), 3); assert.equal((await s.awayList())[0].to, '2027-01-11');
  } finally { Date.now = now; }
});
test('как прошёл день: исключения попадают в опубликованное, правки черновика — нет; будущее не отметить', async () => {
  const s = await school(), eve = T0 + 11 * 3600000; await s.moveLesson(WD, 'c', { day: 4, start: S1[0] });
  await assert.rejects(s.dayMark('2027-01-12', {}, eve), /сегодняшний или прошедший/); assert.deepEqual(await s.unmarkedDays(eve), [WD]);
  const r = await s.dayMark(WD, { changes: [{ id: 'a', type: 'cancel', reason: 'отключили свет' }, { id: 'b', type: 'teacher', teacherId: 'T2' }] }, eve); assert.equal(r.changed, 2); assert.deepEqual(r.unmarked, []);
  const pub = (await s._published(WD)).lessons, d = (await s.getWeek(WD)).draft; assert.equal(pub.find((l) => l.id === 'c').day, 1); assert.equal(d.find((l) => l.id === 'c').day, 4); assert.ok(d.find((l) => l.id === 'a').cancelled); assert.deepEqual(pub.find((l) => l.id === 'b').teacherIds, ['T2']);
  await s.dayMark(WD, { changes: [{ id: 'a', type: 'ok' }] }, eve); assert.ok(!(await s._published(WD)).lessons.find((l) => l.id === 'a').cancelled); assert.equal((await s.dayOverview(WD)).marked, true);
});
test('замены по очереди; преподавателя не зовут ради одной пары; новый учебный год', async () => {
  const s = await school(); const c0 = await s._subsFor((await s.getWeek(WD)).draft.find((l) => l.id === 'b'), (await s.getWeek(WD)).draft, await s.dir(), await s.settings(), [], []); const by = (xs, t) => xs.find((x) => x.teacherId === t).score;
  const c1 = await s._subsFor((await s.getWeek(WD)).draft.find((l) => l.id === 'b'), (await s.getWeek(WD)).draft, await s.dir(), await s.settings(), [], [], new Map([['T2', 3]])); assert.equal(by(c0, 'T2') - by(c1, 'T2'), 12); assert.match(c1.find((x) => x.teacherId === 'T2').reasons.join(), /за месяц: 3/);
  const { generate } = await import('../lib/solver.js'), G = ['a', 'b', 'c', 'd'].map((id) => ({ id, code: id, slots: S1, ends: E1 })), T = Array.from({ length: 6 }, (_, i) => ({ id: 't' + i, short: 't' + i }));
  const load = G.flatMap((g, i) => T.map((t, k) => ({ id: g.id + k, groupId: g.id, subject: 'S' + k, teacherIds: [t.id], need: { count: 2 + ((i + k) % 2), unit: 'pair' } })));
  const single = (on) => { let n = 0; for (let seed = 1; seed < 6; seed++) { const r = generate({ lessons: [], load, dir: { groups: G, teachers: T, rooms: [] }, settings: { minPairsPerDay: 3, maxPairsPerDay: 4, teacherCompact: on }, options: { mode: 'rebuild', iterations: 6000, seed } }); assert.equal(r.unplaced.length, 0); for (const t of T) for (let d = 0; d < 6; d++) if (r.lessons.filter((l) => l.day === d && l.teacherIds[0] === t.id).length === 1) n++; } return n; };
  assert.ok(single(true) < single(false));
  await assert.rejects(s.yearStart({}, Date.parse('2027-03-01')), /с июня по сентябрь/); await s.saveDirectory({ groups: [{ id: 'G1', courseManual: 'c1' }, { id: 'G2', courseManual: 'c2' }] }); const aug = Date.parse('2027-08-20');
  assert.deepEqual((await s.yearPreview(aug)).groups.map((g) => g.leaves), [false, true]); await s.yearStart({ leave: ['G2'] }, aug); const d = await s.dir(); assert.deepEqual(d.groups.map((g) => [!!g.inactive, g.courseManual]), [[false, 'c2'], [true, 'c2']]); assert.equal((await s.loadRows()).length, 0); assert.ok(await s._published(WD), 'прошлые недели остались');
});

// ---------- пробная запись в Kundoluk: только новый жүгүртмө, сверка, без публикации ----------
function fakeKd({ refuse = null, lose = null, die = 0 } = {}) {
  const log = [], mains = [{ objectId: 'm-old', name: 'Старый' }, { objectId: 'm-2', name: 'Проба' }], cells = [];
  const call = async (p, body, method = 'POST') => {
    log.push([method, p.split('?')[0], body]);
    if (/gradeschedulepublishdata/.test(p)) return { jugurtmoList: { $values: [...mains] } };
    if (/getsubgroupsandstaff/.test(p)) return { jugurtmoLookUpStaff: /subjectId=S9/.test(p) ? [] : [{ objectId: 'T1', staffSubjectId: 'TS-1' }] };
    if (/newjugurtmomain/.test(p)) { mains.push({ objectId: 'm-new' + (mains.length > 2 ? mains.length : ''), name: body.Name }); return true; }
    if (/savejugurtmoitem/.test(p)) { if (die && cells.length >= die) { die = 0; throw Object.assign(new Error('Мост не подключён'), { bridge: true }); } if (body.lesson === refuse) return false; if (body.lesson !== lose) cells.push(body); return true; }
    if (/getjugurtmoitemsbyjugurtmomainid/.test(p)) return Object.fromEntries(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => ['jugurtmos' + d, cells.filter((c) => c.weekday === i + 1 && c.jugurtmoMainId === decodeURIComponent(p.split('=')[1]))]));
    throw new Error('лишний запрос ' + p);
  };
  return { call, log, cells };
}
const KI = (pair, x = {}) => ({ lessonId: 'l' + pair, day: 0, pair, start: S1[pair - 1], end: E1[pair - 1], subjectId: 'S1', staffId: 'T1', staffSubjectId: 'TS-1', room: '101', gradeSubjectGroupId: null, bellId: 'своё', ...x });
test('Kundoluk: пробная запись создаёт новый жүгүртмө, сверяет уроки, ничего не публикует', async () => {
  const { writeGroup, writeAll, bellFor, sortCaptures } = await import('../public/kundoluk-push.js'); const kd = fakeKd(), go = (items, k = kd) => writeGroup({ gradeId: 'G', name: 'Проба', items, bellId: 'B', rooms: new Map([['101', 'R1']]) }, { call: k.call });
  kd.cells.push({ jugurtmoMainId: 'm-2', weekday: 3, bell: '08:00-09:20', subjectId: 'чужой', staffId: 'X' }); // «Проба» завуча с другими уроками
  const r = await go([KI(1), KI(2), KI(3, { day: 5 })]); kd.cells.shift(); assert.deepEqual([r.name, r.id, r.ok, r.errors.length], ['Проба (2)', 'm-new', 3, 0]);
  assert.deepEqual(kd.cells.map((c) => [c.jugurtmoMainId, c.weekday, c.lesson, c.bell, c.staffSubjectId, c.roomId]), [['m-new', 1, 1, `${S1[0]}-${E1[0]}`, 'TS-1', 'R1'], ['m-new', 1, 2, `${S1[1]}-${E1[1]}`, 'TS-1', 'R1'], ['m-new', 6, 3, `${S1[2]}-${E1[2]}`, 'TS-1', 'R1']]);
  assert.ok(!kd.log.some(([, p]) => /publishuni|updateunischeduleweek|insertnewunischeduleweek|updatejugurtmomain|delete/i.test(p)), 'недели и чужие жүгүртмө не трогаем');
  const saves = () => kd.log.filter(([, p]) => /savejugurtmoitem/.test(p)).length, n0 = saves(), again = await go([KI(1), KI(2), KI(3, { day: 5 })]); assert.deepEqual([again.skipped, again.name, saves()], [true, 'Проба (2)', n0], 'то же самое второй раз не пишем');
  const upd = await go([KI(1), KI(2)]); assert.equal(upd.name, 'Проба (3)', 'расписание изменилось — новый жүгүртмө');
  const cut = fakeKd({ die: 2 }), G2 = [{ groupId: 'a', code: 'А', gradeId: 'G', bellId: 'B', items: [KI(1), KI(2), KI(3)] }, { groupId: 'b', code: 'Б', gradeId: 'G', bellId: 'B', items: [KI(1)] }]; cut.cells.length = 0;
  const w1 = await writeAll(G2.slice(0, 1).concat(G2[1]), { name: 'К', rooms: new Map(), call: cut.call }); assert.match(w1.broken, /Мост/); assert.equal(w1.items.length, 1, 'без связи дальше не идём');
  const w2 = await writeAll(G2.slice(0, 1), { name: 'К', rooms: new Map(), call: cut.call }); assert.deepEqual([w2.items[0].name, w2.items[0].ok, w2.broken, cut.cells.length], ['К', 3, null, 3], 'дописал в тот же жүгүртмө, без повторов');
  let left = 1; const st = await writeAll(G2.slice(0, 1), { name: 'Ж', rooms: new Map(), call: fakeKd().call, stop: () => left-- < 0 }); assert.equal(st.stopped, true);
  const bad = await go([KI(1), KI(2), KI(3, { subjectId: 'S9' })], fakeKd({ lose: 2 })); assert.equal(bad.ok, 1); assert.deepEqual(bad.errors.map((e) => e.lessonId).sort(), ['l2', 'l3']);
  const none = fakeKd(); await assert.rejects(go([KI(1, { subjectId: 'S9' })], none), /ничего не записано/); assert.ok(!none.log.some(([, p]) => /newjugurtmomain/.test(p)), 'пустой жүгүртмө не создаём');
  assert.equal(bellFor([KI(1)], [{ id: 'B2', hours: [{ bell: '13:00-14:20' }] }, { id: 'B1', hours: [{ bell: `${S1[0]}-${E1[0]}` }] }]), 'B1');
  const c = sortCaptures([{ method: 'POST', path: '/api/unischedule/updatejugurtmomain' }, { method: 'POST', path: '/api/unischedule/updateunischeduleweek?x' }, { method: 'POST', path: '/api/unischedule/чтото' }]); assert.deepEqual([c.known.length, c.fresh.length], [2, 1]);
});
test('Kundoluk: отменённые не пишем, вместо заменяющего — постоянный преподаватель', async () => {
  const s = await school(); await s.saveDirectory({ groups: [{ id: 'G1', kundolukId: 'kg1' }, { id: 'G2', kundolukId: 'kg2' }], teachers: [{ id: 'T1', kundolukId: 'kt1' }, { id: 'T2', kundolukId: 'kt2' }] });
  await s.store.set('load', { rows: ['G1', 'G2'].flatMap((g) => ['T1', 'T2'].map((t) => ({ id: g + t, groupId: g, subject: 'Физика', subjectFull: 'Физика', kind: 'lesson', teacherIds: [t], hoursYear: 60, source: 'kundoluk', kd: { subjectId: 'S', staffSubjectId: 'ss' + t } }))) });
  await s.cancelLesson(WD, 'a', 'нет света'); await s.setSubstitute(WD, 'b', 'T2'); const p = await s.kundolukPlan(WD, 'draft');
  assert.deepEqual([p.ready, p.cancelled, p.replaced], [3, 1, 1]); assert.equal(p.items.find((i) => i.lessonId === 'b').staffId, 'kt1'); assert.ok(!p.items.some((i) => i.lessonId === 'a'));
});

// ---------- публикация недели, просмотр и замена одного урока в Kundoluk ----------
function fakeSite({ weeks, conflicts = {}, refuse = {}, lessons = [], staff = [] }) {
  const mains = {}, cells = {}, log = [], records = []; let n = 0; const Q = (p) => new URLSearchParams(p.split('?')[1] || '');
  const call = async (p, body, method = 'POST') => {
    const k = p.split('?')[0].split('/').pop(), g = Q(p).get('gradeId'); log.push([k, body, p]);
    if (k === 'gradeschedulepublishdata') return { schoolId: 'sch', jugurtmoList: [...(mains[g] || [])], weeks: { $values: weeks[g].map((w) => ({ ...w })) } };
    if (k === 'getsubgroupsandstaff') return { jugurtmoLookUpStaff: [{ objectId: 'T1', staffSubjectId: 'TS-1' }] };
    if (k === 'newjugurtmomain') { const id = 'm' + ++n; (mains[body.GradeId] ||= []).push({ objectId: id, name: body.Name }); cells[id] = []; return true; }
    if (k === 'savejugurtmoitem') { if (refuse[body.gradeId] === body.lesson) return false; cells[body.jugurtmoMainId].push(body); return true; }
    if (k === 'getjugurtmoitemsbyjugurtmomainid') return Object.fromEntries(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => ['jugurtmos' + d, (cells[Q(p).get('jugurtmoMainId')] || []).filter((c) => c.weekday === i + 1)]));
    const nameOf = (id) => (Object.values(mains).flat().find((m) => m.objectId === id) || {}).name || 'старый';
    if (k === 'insertnewunischeduleweek') { const w = weeks[body.GradeId].find((x) => x.uniEduProgWeekId === body.UniEduProgWeekId); Object.assign(w, { objectId: 'w' + ++n, jugurtmoId: body.JugurtmoId, jugurtmoName: nameOf(body.JugurtmoId) }); return { success: true }; }
    const w = Object.values(weeks).flat().find((x) => x.objectId && x.objectId === (Q(p).get('objectId') || Q(p).get('weekId')));
    if (k === 'updateunischeduleweek') { Object.assign(w, { jugurtmoId: Q(p).get('jugurtmoMainId'), jugurtmoName: nameOf(Q(p).get('jugurtmoMainId')) }); return { success: true }; }
    if (k === 'analyzeunischedulepublishconflicts') { const c = (conflicts[g] || (() => []))(weeks); return { success: true, hasConflicts: c.length > 0, conflicts: c.map((why) => ({ why, conflictType: 'STAFF' })) }; }
    if (k === 'publishunischeduleweek') { Object.assign(w, { isPublished: true, publishName: nameOf(w.jugurtmoId), publishDate: '2026-12-26T03:00:00' }); return { success: true, scheduleItemsCreated: (cells[w.jugurtmoId] || []).length, scheduleItemsDeleted: 0 }; }
    if (k === 'getlessonsforstaffsubject') return { lessons: lessons.filter((x) => x.ss === body.staffSubjectId && x.lessonDay.startsWith(body.fromDate)) };
    if (k === 'getavailablereplacementstaff') return staff;
    if (k === 'getunistaffreplacedatagridlistpaged') return { data: { $values: records } };
    if (k === 'cancelunistaffreplace') { records.find((x) => x.objectId === Q(p).get('objectId')).isActive = false; return { isSuccess: true, affectedScheduleItems: 1 }; }
    if (k === 'newunistaffreplace') { for (const x of lessons) if (body.scheduleItemIds.includes(x.scheduleItemId)) x.alreadyReplaced = true; return { isSuccess: true, affectedScheduleItems: body.scheduleItemIds.length }; }
    if (k === 'queryunischedulespecificgrades') return [{ gradeId: body.GradeId, scheduleDetails: { schedulesTue: [{ lesson: 2, bell: '09:30-10:50', subjectName: 'Б' }, { lesson: 1, bell: '8:00-9:20', subjectName: 'А' }, { lesson: 1, bell: '8:00-9:20', subjectName: 'А' }] } }];
    throw new Error('лишний запрос ' + p);
  };
  return { call, log, weeks, records, did: (k) => log.filter((x) => x[0] === k).length };
}
const KW = (weekId, x = {}) => ({ objectId: null, jugurtmoId: null, uniEduProgWeekId: 'p' + weekId, isPublished: false, firstType: 1, secondType: 2, weekNo: 20, startDate: weekId, ...x });
const OLD = (weekId, x = {}) => KW(weekId, { objectId: 'old' + weekId, jugurtmoId: 'm-old', jugurtmoName: '1-смена', isPublished: true, publishName: '1-смена', publishDate: '2026-12-26', ...x });
test('Kundoluk: публикация недели всех групп — своё расписание, накладки, пропуск каникул и начавшихся', async () => {
  const { runWeek, gradeWeeks, readWeek, weekState } = await import('../public/kundoluk-push.js'); const W = '2027-01-11', G = (id, items = [KI(1), KI(2)]) => ({ groupId: id, code: id, gradeId: id, bellId: 'B', items });
  const site = fakeSite({ weeks: { a: [KW(W)], b: [OLD(W)], c: [KW(W, { firstType: 7, secondType: 0 })], d: [KW(W)], e: [KW(W)], f: [KW('2027-01-18')] }, refuse: { e: 2 }, conflicts: { a: (ws) => (ws.b[0].publishName === '1-смена' ? ['<b>Каб. 101</b> занят'] : []), d: () => ['Преподаватель занят'] } });
  const o = { name: 'К', rooms: new Map(), weekId: W, today: '2026-12-26', publish: true, call: site.call }, r = await runWeek(['a', 'b', 'c', 'd', 'e', 'f'].map((x) => G(x)), o), st = () => Object.fromEntries(r.items.map((x) => [x.code, x.pub.state]));
  assert.deepEqual(st(), { a: 'published', b: 'published', c: 'holiday', d: 'conflict', e: 'incomplete', f: 'none' }, '«а» мешало старое расписание «b» — опубликовано со второго раза');
  assert.deepEqual(r.items.find((x) => x.code === 'd').pub.conflicts, ['преподаватель: Преподаватель занят']); assert.equal(site.weeks.b[0].publishName, 'К'); assert.equal(site.weeks.d[0].isPublished, false); assert.equal(site.weeks.e[0].isPublished, false, 'неполное не публикуем');
  const p0 = site.did('publishunischeduleweek'), s0 = site.did('savejugurtmoitem'), again = await runWeek([G('a'), G('b')], o); assert.deepEqual(again.items.map((x) => x.pub.state), ['same', 'same']); assert.deepEqual([site.did('publishunischeduleweek'), site.did('savejugurtmoitem')], [p0, s0], 'готовое не трогаем');
  assert.equal((await runWeek([G('d')], { ...o, force: true })).items[0].pub.state, 'published', 'завуч решил опубликовать с накладкой');
  const live = fakeSite({ weeks: { a: [OLD(W)] } }), z = await runWeek([G('a')], { ...o, today: '2027-01-12', call: live.call }); assert.equal(z.items[0].pub.state, 'started'); assert.deepEqual([live.did('publishunischeduleweek'), live.did('newjugurtmomain')], [0, 0], 'начавшуюся неделю не перезаписываем');
  assert.deepEqual([weekState({ weekId: W }, '2027-01-18'), weekState({ weekId: W }, '2027-01-17'), weekState(null, W)], ['past', 'ok', 'none']);
  const ws = await gradeWeeks('b', { call: site.call }); assert.deepEqual([ws[0].name, ws[0].type, ws[0].published], ['К', 'теоретическое обучение / производственное обучение', true]);
  const days = await readWeek('a', W, { call: site.call }); assert.deepEqual(days[1].map((x) => [x.bell, x.subject]), [['08:00-09:20', 'А'], ['09:30-10:50', 'Б']]);
});
test('Kundoluk: замена меняет один урок и не отправляется дважды; план знает, кто вместо кого', async () => {
  const { sendSub } = await import('../public/kundoluk-push.js'), L = (id, g, x = {}) => ({ scheduleItemId: id, ss: 'TS-1', lessonDay: '2027-01-12T00:00:00', bell: '08:00-09:20', gradeName: g, alreadyReplaced: false, ...x });
  const site = fakeSite({ weeks: {}, lessons: [L('i1', 'ДО-1 2.2'), L('i2', 'ДО-2 2.2'), L('i3', 'ДО-1 2.2', { bell: '09:30-10:50' })], staff: [{ staffSubjectId: 'TS-2', isFullyAvailable: true }, { staffSubjectId: 'TS-3', isFullyAvailable: false }] });
  const s = { date: '2027-01-12', bell: '08:00-09:20', gradeName: 'ДО-1 2.2', staffSubjectId: 'TS-1', toStaffSubjectId: 'TS-2', swap: false }, go = (x = {}, today = '2027-01-11') => sendSub({ ...s, ...x }, { today, call: site.call });
  assert.equal((await go({ toStaffSubjectId: 'TS-3' })).state, 'busy'); assert.equal((await go({ toStaffSubjectId: null })).state, 'manual'); assert.equal((await go({}, '2027-01-13')).state, 'past'); assert.equal((await go({ bell: '11:00-12:20' })).state, 'none');
  assert.equal(site.did('newunistaffreplace'), 0); assert.equal((await go()).state, 'sent'); assert.deepEqual(site.log.at(-1)[1], { staffSubjectId: 'TS-1', replaceStaffSubjectId: 'TS-2', isSubjectReplace: false, scheduleItemIds: ['i1'] }); const again = await go(); assert.equal(again.state, 'other', 'кто там стоит, не видно — не считаем своей'); assert.equal(site.did('newunistaffreplace'), 1);
  const rec = { objectId: 'r1', isActive: true, lessonDay: '2027-01-12T00:00:00', bell: '8:00-9:20', gradeName: 'ДО-1 2.2', replaceStaffName: 'Второй Бакыт Бакытович' }; site.records.push({ ...rec, objectId: 'r0', isActive: false }, rec);
  assert.equal((await go({ toFull: 'Второй Бакыт' })).state, 'already'); assert.match((await go({ toFull: 'Третий Марат' })).error, /уже стоит замена: Второй Бакыт/);
  const { cancelSub } = await import('../public/kundoluk-push.js'), off = (x = {}, today = '2027-01-11') => cancelSub({ date: s.date, bell: s.bell, gradeName: s.gradeName, ...x }, { today, call: site.call }); assert.equal((await off({}, '2027-01-13')).state, 'past'); assert.equal((await off()).state, 'cancelled'); assert.match(site.log.at(-1)[2], /objectId=r1$/); assert.equal((await off()).state, 'none');
  const sv = await school(); await sv.saveDirectory({ groups: [{ id: 'G1', kundolukId: 'kg1', kundolukName: 'ДО-1 2.2 2025' }], teachers: [{ id: 'T1', kundolukId: 'kt1' }, { id: 'T2', kundolukId: 'kt2' }, { id: 'T3', kundolukId: 'kt3' }] });
  await sv.store.set('load', { rows: ['T1', 'T2'].map((t) => ({ id: 'r' + t, groupId: t === 'T1' ? 'G1' : 'G2', subject: 'Физика', subjectFull: 'Физика', kind: 'lesson', teacherIds: [t], hoursYear: 60, source: 'kundoluk', kd: { subjectId: 'S', staffSubjectId: 'ss' + t } })) });
  await sv.setSubstitute(WD, 'b', 'T2'); let p = await sv.kundolukPlan(WD, 'draft'); assert.deepEqual([p.subs[0].staffSubjectId, p.subs[0].toStaffSubjectId, p.subs[0].bell, p.subs[0].date, p.subs[0].sent], ['ssT1', 'ssT2', `${S1[2]}-${E1[2]}`, WD, null]); assert.equal(p.items.find((i) => i.lessonId === 'b').staffId, 'kt1', 'само расписание не меняется');
  const { signOf } = await import('../public/kundoluk-push.js'), g1 = (x) => x.items.filter((i) => i.gradeId === 'kg1'), s1 = signOf(g1(p)); await sv.publish(WD, { force: true }); await sv.markKundolukPushed(WD, 2, { ok: 1, errors: 0, signs: { G1: s1 } }); p = await sv.kundolukPlan(WD, 'draft'); assert.equal(p.signs.G1, signOf(g1(p)), 'из-за замены группу перепубликовать не нужно');
  await sv.moveLesson(WD, 'a', { day: 4, start: S1[0] }); p = await sv.kundolukPlan(WD, 'draft'); assert.notEqual(p.signs.G1, signOf(g1(p)), 'перенос урока виден');
  await sv.markKundolukSubs(WD, { b: { to: 'T2', g: 'G1', text: 'замена' } }); await sv.markKundolukPushed(WD, 2, { ok: 1, errors: 0, fresh: ['G2'] }); assert.ok((await sv.kundolukPlan(WD, 'draft')).subs[0].sent, 'чужая группа'); await sv.markKundolukPushed(WD, 2, { ok: 1, errors: 0, fresh: ['G1'] }); assert.equal((await sv.kundolukPlan(WD, 'draft')).subs[0].sent, null, 'группу опубликовали заново — замену нужно отправить снова');
  await sv.markKundolukSubs(WD, { b: { to: 'T2', text: 'замена' } }); assert.ok((await sv.kundolukPlan(WD, 'draft')).subs[0].sent); await sv.setSubstitute(WD, 'b', 'T3'); p = await sv.kundolukPlan(WD, 'draft'); assert.deepEqual([p.subs[0].sent, p.subs[0].toStaffSubjectId, p.stale.length], [null, null, 1], 'замену сменили — старую нужно отменить');
});
