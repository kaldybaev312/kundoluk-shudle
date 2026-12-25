// Запись расписания в Kundoluk через мост.
//
// Как это делает сам сайт (прочитано в его коде 26.12.2026, страница /mon/uas/unijugurtmolist):
//   1) unischedule/newjugurtmomain {Name, GradeId, BellId}            — новый жүгүртмө группы;
//   2) unischedule/getsubgroupsandstaff?subjectId&gradeId             — кто ведёт предмет (staffSubjectId) и подгруппы;
//   3) jugurtmo/savejugurtmoitem {…}                                  — урок в клетку: weekday 1…7 (Пн = 1), lesson, bell «08:00-09:20»;
//   4) unischedule/getjugurtmoitemsbyjugurtmomainid?jugurtmoMainId    — прочитать, что получилось;
//   5) выбрать жүгүртмө для недели и опубликовать — это завуч делает на сайте сам.
// Программа выполняет шаги 1–4 и только в НОВОМ жүгүртмө: существующие не меняет, неделю не трогает и не публикует.
import { KD } from './kundoluk.js';

export const KNOWN = [[/savejugurtmoitem/i, 'сохранение урока'], [/deletejugurtmoitem/i, 'удаление урока'], [/newjugurtmomain/i, 'создание жүгүртмө'], [/updatejugurtmomain/i, 'название и звонки жүгүртмө'], [/updateunischeduleweek/i, 'выбор жүгүртмө для недели'],
  [/insertnewunischeduleweek/i, 'создание недели'], [/filljugurtmoday/i, 'заполнение дня (кнопкой)'], [/analyzeunischedulepublishconflicts/i, 'проверка накладок'], [/publishunischeduleweek/i, 'публикация недели'], [/gradeschedulepublishdata/i, 'список недель группы']];
// Разобрать пойманное: что известно, а что новое
export function sortCaptures(xs) {
  const known = KNOWN.map(([re, name]) => ({ name, n: xs.filter((c) => re.test(c.path)).length })).filter((k) => k.n);
  const fresh = xs.filter((c) => String(c.method).toUpperCase() !== 'GET' && !KNOWN.some(([re]) => re.test(c.path)));
  return { known, fresh };
}
// Запись всего расписания сразу включим, когда завуч проверит пробную запись одной группы на сайте Kundoluk
export const PUSH = null;
export const pushReady = () => !!PUSH;
export async function pushSchedule() { throw new Error('Запись всего расписания в Kundoluk ещё не включена: сначала проверьте пробную запись одной группы (Справочники → Kundoluk).'); }

const DAY_KEYS = ['jugurtmosMon', 'jugurtmosTue', 'jugurtmosWed', 'jugurtmosThu', 'jugurtmosFri', 'jugurtmosSat', 'jugurtmosSun'];
const list = (x) => (x && x.$values ? x.$values : Array.isArray(x) ? x : []);
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const q = encodeURIComponent;
const hm = (t) => { const m = /(\d{1,2}):(\d{2})/.exec(t || ''); return m ? `${m[1].padStart(2, '0')}:${m[2]}` : ''; };
const span = (b) => String(b || '').split('-').map(hm).join('-');
const ZERO = '00000000-0000-0000-0000-000000000000';

// Звонки Kundoluk для жүгүртмө: свои звонки программы сайт не знает — берём те, где первая пара начинается так же
export function bellFor(items, bells = []) {
  const own = items.find((i) => bells.some((b) => same(b.id, i.bellId))); if (own) return own.bellId;
  const first = items.filter((i) => !i.wholeDay).map((i) => hm(i.start)).sort()[0], hit = bells.find((b) => hm(((b.hours || [])[0] || {}).bell) === first) || bells[0];
  return hit ? hit.id : null;
}

/**
 * Пробная запись одной группы: новый жүгүртмө «name», уроки, сверка с тем, что прочитано обратно.
 * items — уроки этой группы из /kundoluk-plan; rooms — Map(кабинет → id Kundoluk); call(path, body, method) → actionResult.
 */
export async function writeGroup({ gradeId, name, items, bellId, rooms = new Map() }, { call = (p, b, m) => KD.api(p, b, m), onProgress = () => {} } = {}) {
  if (!gradeId || !items.length) throw new Error('У группы нет уроков для записи');
  if (!bellId) throw new Error('Не найдены звонки Kundoluk: загрузите справочники из Kundoluk');
  const mains = async () => list(((await call(`/unischedule/gradeschedulepublishdata?gradeId=${q(gradeId)}`, null, 'GET')) || {}).jugurtmoList);
  // сначала всё проверяем: кто ведёт предмет — чтобы не создать наполовину пустой жүгүртмө
  const staff = new Map(), errors = [], ready = [];
  for (const it of items) {
    if (!staff.has(it.subjectId)) staff.set(it.subjectId, await call(`/unischedule/getsubgroupsandstaff?subjectId=${q(it.subjectId)}&gradeId=${q(gradeId)}`, null, 'GET') || {});
    const who = list(staff.get(it.subjectId).jugurtmoLookUpStaff), hit = who.find((s) => same(s.objectId, it.staffId) && same(s.staffSubjectId, it.staffSubjectId)) || who.find((s) => same(s.objectId, it.staffId));
    if (!hit) errors.push({ lessonId: it.lessonId, error: 'в Kundoluk этот преподаватель не ведёт этот предмет' }); else ready.push({ it, staffSubjectId: hit.staffSubjectId });
  }
  if (!ready.length) throw new Error('Kundoluk не нашёл преподавателей этих предметов — ничего не записано');
  const before = new Set((await mains()).map((m) => String(m.objectId).toLowerCase())), names = new Set((await mains()).map((m) => m.name));
  let title = name; for (let i = 2; names.has(title); i++) title = `${name} (${i})`;
  await call('/unischedule/newjugurtmomain', { Name: title, GradeId: gradeId, BellId: bellId });
  const main = (await mains()).find((m) => m.name === title && !before.has(String(m.objectId).toLowerCase()));
  if (!main) throw new Error(`Kundoluk не создал жүгүртмө «${title}» — уроки не записывались`);
  let n = 0; const sent = [];
  for (const { it, staffSubjectId } of ready) {
    const body = { objectId: null, schoolId: null, gradeId, gradeItemId: null, jugurtmoMainId: main.objectId, gradeItemName: null, weekday: it.day + 1, lesson: it.pair || 1, bell: `${hm(it.start)}-${hm(it.end)}`,
      staffSubjectId, staffId: it.staffId, realStaffId: it.staffId, subjectId: it.subjectId, subjectGroupId: it.gradeSubjectGroupId && it.gradeSubjectGroupId !== ZERO ? it.gradeSubjectGroupId : null,
      roomId: rooms.get(it.room) || null, isContentSubject: false, summary: null, staffSubjectIdString: null };
    try { if (await call('/jugurtmo/savejugurtmoitem', body)) sent.push({ it, body }); else errors.push({ lessonId: it.lessonId, error: 'Kundoluk ответил отказом' }); } catch (e) { if (e.auth || e.bridge) throw e; errors.push({ lessonId: it.lessonId, error: e.message }); }
    onProgress(++n, ready.length);
  }
  // сверка: каждый записанный урок должен найтись в жүгүртмө — тот же день, время, предмет и преподаватель
  const back = await call(`/unischedule/getjugurtmoitemsbyjugurtmomainid?jugurtmoMainId=${q(main.objectId)}`, null, 'GET') || {}, got = DAY_KEYS.flatMap((k, i) => list(back[k]).map((x) => ({ ...x, d: i + 1 })));
  const lost = sent.filter(({ body: b }) => !got.some((x) => x.d === b.weekday && span(x.bell) === b.bell && same(x.subjectId, b.subjectId) && (!x.staffId || same(x.staffId, b.staffId))));
  for (const { it } of lost) errors.push({ lessonId: it.lessonId, error: 'записан, но в жүгүртмө не найден' });
  return { id: main.objectId, name: title, total: items.length, ok: sent.length - lost.length, found: got.length, errors };
}
