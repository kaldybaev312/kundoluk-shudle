// Запись расписания в Kundoluk через мост.
//
// Как это делает сам сайт (прочитано в его коде 26.12.2026, страница /mon/uas/unijugurtmolist):
//   1) unischedule/newjugurtmomain {Name, GradeId, BellId}            — новый жүгүртмө группы;
//   2) unischedule/getsubgroupsandstaff?subjectId&gradeId             — кто ведёт предмет (staffSubjectId) и подгруппы;
//   3) jugurtmo/savejugurtmoitem {…}                                  — урок в клетку: weekday 1…7 (Пн = 1), lesson, bell «08:00-09:20»;
//   4) unischedule/getjugurtmoitemsbyjugurtmomainid?jugurtmoMainId    — прочитать, что получилось;
//   5) выбрать жүгүртмө для недели и опубликовать — это завуч делает на сайте сам.
// Программа выполняет шаги 1–4 и только в СВОЁМ жүгүртмө («Kundoluk+ 11.01–16.01»): чужие не меняет, неделю не трогает и не публикует.
import { KD } from './kundoluk.js';

export const KNOWN = [[/savejugurtmoitem/i, 'сохранение урока'], [/deletejugurtmoitem/i, 'удаление урока'], [/newjugurtmomain/i, 'создание жүгүртмө'], [/updatejugurtmomain/i, 'название и звонки жүгүртмө'], [/updateunischeduleweek/i, 'выбор жүгүртмө для недели'],
  [/insertnewunischeduleweek/i, 'создание недели'], [/filljugurtmoday/i, 'заполнение дня (кнопкой)'], [/analyzeunischedulepublishconflicts/i, 'проверка накладок'], [/publishunischeduleweek/i, 'публикация недели'], [/gradeschedulepublishdata/i, 'список недель группы']];
// Разобрать пойманное: что известно, а что новое
export function sortCaptures(xs) {
  const known = KNOWN.map(([re, name]) => ({ name, n: xs.filter((c) => re.test(c.path)).length })).filter((k) => k.n);
  const fresh = xs.filter((c) => String(c.method).toUpperCase() !== 'GET' && !KNOWN.some(([re]) => re.test(c.path)));
  return { known, fresh };
}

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

const cellOf = (b, x) => x.d === b.weekday && span(x.bell) === b.bell && same(x.subjectId, b.subjectId) && (!x.staffId || same(x.staffId, b.staffId)) && (!b.subjectGroupId || !x.subjectGroupId || same(x.subjectGroupId, b.subjectGroupId));
const roomOk = (b, x) => !b.roomId || x.roomId === undefined || same(x.roomId, b.roomId);
// по нескольку запросов сразу, но не больше n: сайт не перегружаем
async function pool(xs, n, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => { while (i < xs.length) await fn(xs[i++]); })); }

/**
 * Записать одну группу: жүгүртмө «name», уроки, сверка с тем, что прочитано обратно.
 * Уже записано то же самое — ничего не делает; прошлый раз прервался — дописывает в свой же жүгүртмө;
 * расписание изменилось — новый жүгүртмө «name (2)». Чужие жүгүртмө не меняет, неделю не трогает, не публикует.
 * items — уроки группы из /kundoluk-plan; rooms — Map(кабинет → id Kundoluk); call(path, body, method) → actionResult.
 */
export async function writeGroup({ gradeId, name, items, bellId, rooms = new Map() }, { call = (p, b, m) => KD.api(p, b, m), onProgress = () => {}, stop = () => false } = {}) {
  if (!gradeId || !items.length) throw new Error('У группы нет уроков для записи');
  if (!bellId) throw new Error('Не найдены звонки Kundoluk: загрузите справочники из Kundoluk');
  const mains = async () => list(((await call(`/unischedule/gradeschedulepublishdata?gradeId=${q(gradeId)}`, null, 'GET')) || {}).jugurtmoList);
  const read = async (id) => { const back = await call(`/unischedule/getjugurtmoitemsbyjugurtmomainid?jugurtmoMainId=${q(id)}`, null, 'GET') || {}; return DAY_KEYS.flatMap((k, i) => list(back[k]).map((x) => ({ ...x, d: i + 1 }))); };
  // сначала всё проверяем: кто ведёт предмет — чтобы не создать наполовину пустой жүгүртмө
  const staff = new Map(), errors = [], ready = [];
  await pool([...new Set(items.map((i) => i.subjectId))], 3, async (id) => { staff.set(id, await call(`/unischedule/getsubgroupsandstaff?subjectId=${q(id)}&gradeId=${q(gradeId)}`, null, 'GET') || {}); });
  for (const it of items) {
    const who = list(staff.get(it.subjectId).jugurtmoLookUpStaff), hit = who.find((x) => same(x.objectId, it.staffId) && same(x.staffSubjectId, it.staffSubjectId)) || who.find((x) => same(x.objectId, it.staffId));
    if (!hit) { errors.push({ lessonId: it.lessonId, error: 'в Kundoluk этот преподаватель не ведёт этот предмет' }); continue; }
    ready.push({ it, body: { objectId: null, schoolId: null, gradeId, gradeItemId: null, jugurtmoMainId: null, gradeItemName: null, weekday: it.day + 1, lesson: it.pair || 1, bell: `${hm(it.start)}-${hm(it.end)}`,
      staffSubjectId: hit.staffSubjectId, staffId: it.staffId, realStaffId: it.staffId, subjectId: it.subjectId, subjectGroupId: it.gradeSubjectGroupId && it.gradeSubjectGroupId !== ZERO ? it.gradeSubjectGroupId : null,
      roomId: rooms.get(it.room) || null, isContentSubject: false, summary: null, staffSubjectIdString: null } });
  }
  if (!ready.length) throw new Error('Kundoluk не нашёл преподавателей этих предметов — ничего не записано');
  const all = await mains(), names = new Set(all.map((m) => m.name)); let main = null, todo = ready, title = name;
  const last = all.filter((m) => m.name === name || (String(m.name).startsWith(name + ' (') && /\(\d+\)$/.test(m.name))).sort((x, y) => (+(/\((\d+)\)$/.exec(x.name) || [])[1] || 1) - (+(/\((\d+)\)$/.exec(y.name) || [])[1] || 1)).pop();
  if (last) {
    const got = await read(last.objectId), left = ready.filter(({ body }) => !got.some((x) => cellOf(body, x) && roomOk(body, x))), extra = got.filter((x) => !ready.some(({ body }) => cellOf(body, x) && roomOk(body, x)));
    if (!extra.length) { main = last; title = last.name; todo = left; }
  }
  if (main && !todo.length) return { id: main.objectId, name: title, total: items.length, ok: ready.length, found: ready.length, skipped: true, noRoom: ready.filter(({ body }) => !body.roomId).length, errors };
  if (!main) {
    const before = new Set(all.map((m) => String(m.objectId).toLowerCase()));
    for (let i = 2; names.has(title); i++) title = `${name} (${i})`;
    await call('/unischedule/newjugurtmomain', { Name: title, GradeId: gradeId, BellId: bellId });
    main = (await mains()).find((m) => m.name === title && !before.has(String(m.objectId).toLowerCase()));
    if (!main) throw new Error(`Kundoluk не создал жүгүртмө «${title}» — уроки не записывались`);
  }
  let n = 0, stopped = false; const refused = new Set();
  await pool(todo, 1, async ({ it, body }) => { // уроки — строго по одному: так проверено на настоящем сайте
    if (stopped || stop()) { stopped = true; return; }
    try { if (!(await call('/jugurtmo/savejugurtmoitem', { ...body, jugurtmoMainId: main.objectId }))) { refused.add(it.lessonId); errors.push({ lessonId: it.lessonId, error: 'Kundoluk ответил отказом' }); } } catch (e) { if (e.auth || e.bridge) { stopped = true; throw e; } refused.add(it.lessonId); errors.push({ lessonId: it.lessonId, error: e.message }); }
    onProgress(++n, todo.length);
  });
  // сверка: каждый урок должен найтись в жүгүртмө — тот же день, время, предмет, преподаватель и кабинет
  const got = await read(main.objectId); let ok = 0;
  for (const { it, body } of ready) {
    const x = got.find((y) => cellOf(body, y) && roomOk(body, y)) || got.find((y) => cellOf(body, y));
    if (!x) { if (!refused.has(it.lessonId) && !stopped) errors.push({ lessonId: it.lessonId, error: 'записан, но в жүгүртмө не найден' }); } else { ok++; if (!roomOk(body, x)) errors.push({ lessonId: it.lessonId, error: 'записан, но кабинет не сохранился' }); }
  }
  return { id: main.objectId, name: title, total: items.length, ok, found: got.length, stopped, noRoom: ready.filter(({ body }) => !body.roomId).length, errors };
}

/** Все группы подряд. groups: [{ groupId, code, gradeId, items, bellId }]. Ошибка одной группы не останавливает остальные, потеря связи — останавливает */
export async function writeAll(groups, { name, rooms, call, stop = () => false, onStep = () => {} }) {
  const out = [];
  for (const g of groups) {
    if (stop()) break;
    onStep({ code: g.code, i: out.length, n: groups.length, k: 0, of: g.items.length });
    try { out.push({ groupId: g.groupId, code: g.code, ...(await writeGroup({ ...g, name, rooms }, { ...(call ? { call } : {}), stop, onProgress: (k, of) => onStep({ code: g.code, i: out.length, n: groups.length, k, of }) })) }); } catch (e) {
      out.push({ groupId: g.groupId, code: g.code, total: g.items.length, ok: 0, errors: [{ error: e.message }], failed: true });
      if (e.auth || e.bridge) return { items: out, broken: e.message };
    }
  }
  return { items: out, broken: null, stopped: out.length < groups.length || out.some((x) => x.stopped) };
}
