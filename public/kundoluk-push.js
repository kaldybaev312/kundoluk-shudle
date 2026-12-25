// Запись расписания в Kundoluk через мост.
//
// Как это делает сам сайт (прочитано в его коде 26.12.2026, страница /mon/uas/unijugurtmolist):
//   1) unischedule/newjugurtmomain {Name, GradeId, BellId}            — новый жүгүртмө группы;
//   2) unischedule/getsubgroupsandstaff?subjectId&gradeId             — кто ведёт предмет (staffSubjectId) и подгруппы;
//   3) jugurtmo/savejugurtmoitem {…}                                  — урок в клетку: weekday 1…7 (Пн = 1), lesson, bell «08:00-09:20»;
//   4) unischedule/getjugurtmoitemsbyjugurtmomainid?jugurtmoMainId    — прочитать, что получилось;
//   5) insertnewunischeduleweek {…} или updateunischeduleweek?objectId&jugurtmoMainId — поставить жүгүртмө на неделю;
//   6) analyzeunischedulepublishconflicts?weekId&gradeId           — накладки; 7) publishunischeduleweek?weekId&gradeId — опубликовать.
// Повторная публикация удаляет уроки недели и создаёт заново, поэтому начавшуюся опубликованную неделю программа не трогает:
// там меняется только один урок — «Замена преподавателей» (newunistaffreplace).
// Публикуется только СВОЙ жүгүртмө («Kundoluk+ 11.01–16.01») и только если все уроки записаны и сверены.
import { KD } from './kundoluk.js';
import { nameKey } from '../lib/pl3.js';

export const KNOWN = [[/savejugurtmoitem/i, 'сохранение урока'], [/deletejugurtmoitem/i, 'удаление урока'], [/newjugurtmomain/i, 'создание жүгүртмө'], [/newunistaffreplace/i, 'замена преподавателя'], [/cancelunistaffreplace/i, 'отмена замены'], [/updatejugurtmomain/i, 'название и звонки жүгүртмө'], [/updateunischeduleweek/i, 'выбор жүгүртмө для недели'],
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
  return { id: main.objectId, name: title, total: items.length, ok, found: got.length, wrote: n, stopped, noRoom: ready.filter(({ body }) => !body.roomId).length, errors };
}

// Отпечаток расписания группы: по нему видно, что после публикации что-то изменилось
export function signOf(items) {
  let h = 5381; for (const c of items.map((i) => [i.day, hm(i.start), hm(i.end), i.subjectId, i.staffId, i.gradeSubjectGroupId || '', i.room || ''].join('|')).sort().join('\n')) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  return `${items.length}-${h.toString(36)}`;
}
// ---------- недели группы в Kundoluk ----------
const TYPES = ['', 'теоретическое обучение', 'производственное обучение', 'производственная практика', 'текущий контроль', 'подготовка к ИГА', 'ИГА', 'каникулы'];
const plusDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const weekType = (w) => [...new Set([TYPES[+w.firstType || 0], TYPES[+w.secondType || 0]].filter(Boolean))].join(' / ') || 'нет занятий';
/** Все недели группы: какой жүгүртмө стоит, что и когда опубликовано */
export async function gradeWeeks(gradeId, { call = (p, b, m) => KD.api(p, b, m) } = {}) {
  const r = (await call(`/unischedule/gradeschedulepublishdata?gradeId=${q(gradeId)}`, null, 'GET')) || {};
  return list(r.weeks).filter((w) => w.startDate).map((w) => ({ no: +w.weekNo || 0, weekId: String(w.startDate).slice(0, 10), id: w.objectId || null, progId: w.uniEduProgWeekId || null, schoolId: w.schoolId || r.schoolId || null, mainId: w.jugurtmoId || null, main: w.jugurtmoName || '',
    published: !!w.isPublished, name: w.isPublished ? w.publishName || w.jugurtmoName || '' : '', at: w.isPublished ? w.publishDate : null, type: weekType(w), holiday: +w.firstType === 7 || (+w.firstType === 0 && +w.secondType === 7) })).sort((a, b) => a.weekId.localeCompare(b.weekId));
}
/** Что опубликовано на неделе: уроки по дням */
export async function readWeek(gradeId, weekId, { call = (p, b, m) => KD.api(p, b, m) } = {}) {
  const r = await call('/unischedule/queryunischedulespecificgrades', { GradeId: gradeId, SelectedDay: weekId }), xs = Array.isArray(r) ? r : list(r).length ? list(r) : [r], d = ((xs.find((x) => x && same(x.gradeId, gradeId)) || xs[0]) || {}).scheduleDetails || {};
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((k) => { const seen = new Set(); return list(d['schedules' + k]).filter((x) => { const key = [x.lesson, x.bell, x.subjectName, x.staffName, x.roomName, x.groupName].join('|'); return !seen.has(key) && seen.add(key); })
    .map((x) => ({ n: +x.lesson || 0, bell: span(x.bell), subject: x.subjectName || '', staff: x.staffName || '', room: x.roomName || '', sub: x.groupName || '' })).sort((a, b) => a.bell.localeCompare(b.bell)); });
}
// можно ли публиковать эту неделю: ok | none | holiday | past | started
export function weekState(w, today) {
  if (!w) return 'none'; if (w.holiday) return 'holiday';
  if (plusDays(w.weekId, 6) < today) return 'past';
  return w.published && w.weekId <= today ? 'started' : 'ok';
}
const plain = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
const okRes = (r) => !!r && r.success !== false;
// коды ошибок и виды накладок — как их называет сайт
const PUB_ERR = { WEEK_NOT_FOUND: 'недели нет в базе Kundoluk', GRADE_NOT_FOUND: 'группа в Kundoluk не найдена или неактивна', WEEK_ITEM_NOT_FOUND: 'недели нет в графике учебного процесса', JUGURTMO_NOT_FOUND: 'жүгүртмө не найден', JUGURTMO_EMPTY: 'жүгүртмө пустой', USER_NO_ORGANIZATION: 'у вашего входа не указано учебное заведение', UNAUTHORIZED_SCHOOL: 'у вашего входа нет прав публиковать расписание', WEEK_IN_PAST: 'неделя уже прошла' };
const CLASH = { STAFF: 'преподаватель', ROOM: 'кабинет', GRADE_DUPLICATE: 'дубль урока', GROUP: 'подгруппа' };

/** Опубликовать неделю группы. force — несмотря на накладки, которые показал Kundoluk */
export async function publishGroup({ gradeId, weekId, mainId, today, changed = true, force = false }, { call = (p, b, m) => KD.api(p, b, m) } = {}) {
  const get = async () => (await gradeWeeks(gradeId, { call })).find((w) => w.weekId === weekId);
  let w = await get(); const st = weekState(w, today); if (st !== 'ok') return { state: st };
  if (w.published && same(w.mainId, mainId) && !changed) return { state: 'same', at: w.at };
  if (!same(w.mainId, mainId) || !w.id) {
    const r = w.id ? await call(`/unischedule/updateunischeduleweek?objectId=${q(w.id)}&jugurtmoMainId=${q(mainId)}`, {}) : await call('/unischedule/insertnewunischeduleweek', { UniEduProgWeekId: w.progId, GradeId: gradeId, SchoolId: w.schoolId, JugurtmoId: mainId, WeekNo: w.no, StartDate: w.weekId });
    if (!okRes(r)) return { state: 'error', error: 'не удалось поставить жүгүртмө на неделю' + (r && r.message ? ': ' + plain(r.message) : '') };
    w = await get(); if (!w || !w.id || !same(w.mainId, mainId)) return { state: 'error', error: 'жүгүртмө не поставился на неделю' };
  }
  const c = (await call(`/unischedule/analyzeunischedulepublishconflicts?weekId=${q(w.id)}&gradeId=${q(gradeId)}`, null, 'GET')) || {}, cs = list(c.conflicts);
  if ((c.hasConflicts || cs.length) && !force) return { state: 'conflict', conflicts: cs.map((x) => `${CLASH[x.conflictType] ? CLASH[x.conflictType] + ': ' : ''}${plain(x.why || x.which) || 'накладка'}`) };
  const p = await call(`/unischedule/publishunischeduleweek?weekId=${q(w.id)}&gradeId=${q(gradeId)}`, {});
  if (!okRes(p)) return { state: 'error', error: PUB_ERR[(p || {}).errorCode] || plain((p || {}).errorMessage) || 'Kundoluk не опубликовал неделю' };
  w = await get(); if (!w || !w.published || !same(w.mainId, mainId)) return { state: 'error', error: 'Kundoluk ответил «опубликовано», но на неделе стоит другое расписание' };
  return { state: 'published', created: +p.scheduleItemsCreated || 0, deleted: +p.scheduleItemsDeleted || 0, at: w.at };
}

/**
 * Неделя сразу для всех групп. groups: [{ groupId, code, gradeId, items, bellId }]; publish — ещё и опубликовать.
 * Ошибка одной группы не останавливает остальные, потеря связи — останавливает. Повторный запуск пропускает готовое.
 */
export async function runWeek(groups, { name, rooms, weekId = null, today = null, publish = false, force = false, call = (p, b, m) => KD.api(p, b, m), stop = () => false, onStep = () => {} }) {
  const out = [], step = (g, k, what) => onStep({ code: g.code, i: out.length, n: groups.length, k, of: g.items.length, what });
  for (const g of groups) {
    if (stop()) break;
    step(g, 0, 'write'); const row = { groupId: g.groupId, code: g.code, total: g.items.length, ok: 0, errors: [] };
    try {
      if (publish) { const st = weekState((await gradeWeeks(g.gradeId, { call })).find((w) => w.weekId === weekId), today); if (st !== 'ok') { out.push({ ...row, pub: { state: st } }); continue; } }
      Object.assign(row, await writeGroup({ ...g, name, rooms }, { call, stop, onProgress: (k) => step(g, k, 'write') }));
      if (publish && !row.stopped) { step(g, g.items.length, 'publish'); row.pub = row.ok === row.total || force ? await publishGroup({ gradeId: g.gradeId, weekId, mainId: row.id, today, changed: !row.skipped, force }, { call }) : { state: 'incomplete' }; }
      out.push(row);
    } catch (e) {
      out.push({ ...row, errors: [{ error: e.message }], failed: true });
      if (e.auth || e.bridge) return { items: out, broken: e.message };
    }
  }
  // накладки могли быть со старым расписанием групп, которые опубликовались позже, — пробуем ещё раз
  if (publish) for (const r of out.filter((x) => x.pub && x.pub.state === 'conflict')) { if (stop()) break; const g = groups.find((x) => x.groupId === r.groupId); try { r.pub = await publishGroup({ gradeId: g.gradeId, weekId, mainId: r.id, today }, { call }); } catch (e) { if (e.auth || e.bridge) return { items: out, broken: e.message }; r.errors.push({ error: e.message }); } }
  return { items: out, broken: null, stopped: out.length < groups.length || out.some((x) => x.stopped) };
}
export const writeAll = (groups, o) => runWeek(groups, { ...o, publish: false });

// действующая замена этого урока в списке Kundoluk
async function findSub(s, { call }) {
  const xs = list(((await call('/unischedule/getunistaffreplacedatagridlistpaged', { skip: 0, take: 300, requireTotalCount: true, sort: [{ selector: 'lessonDay', desc: true }] })) || {}).data);
  return xs.find((x) => x.isActive && String(x.lessonDay).slice(0, 10) === s.date && span(x.bell) === s.bell && String(x.gradeName || '').trim() === String(s.gradeName || '').trim()) || null;
}
/** Отменить отправленную замену: урок возвращается прежнему преподавателю */
export async function cancelSub(s, { today, call = (p, b, m) => KD.api(p, b, m) } = {}) {
  if (!s.date || !s.bell || !s.gradeName) return { state: 'manual', error: 'отмените на сайте в «Замена преподавателей»' };
  if (s.date < today) return { state: 'past', error: 'урок уже прошёл — Kundoluk не отменяет такие замены' };
  const x = await findSub(s, { call }); if (!x) return { state: 'none' }; // замены там уже нет
  const r = (await call(`/unischedule/cancelunistaffreplace?objectId=${q(x.objectId)}`, {})) || {};
  return r.isSuccess ? { state: 'cancelled' } : { state: 'error', error: plain(r.message) || 'Kundoluk не отменил замену' };
}

/**
 * Замена одного урока в опубликованной неделе: остальное расписание не меняется.
 * s — запись из plan.subs: { date, bell, gradeName, staffSubjectId, toStaffSubjectId, swap }
 */
export async function sendSub(s, { today, call = (p, b, m) => KD.api(p, b, m) } = {}) {
  if (s.date < today) return { state: 'past', error: 'день уже прошёл — Kundoluk такую замену не принимает' };
  if (!s.toStaffSubjectId) return { state: 'manual', error: 'заменяющий не ведёт этот предмет в Kundoluk — оформите на сайте в «Замена преподавателей»' };
  const r = (await call('/unischedule/getlessonsforstaffsubject', { staffSubjectId: s.staffSubjectId, fromDate: s.date, toDate: s.date })) || {};
  const at = list(r.lessons).filter((x) => String(x.lessonDay).slice(0, 10) === s.date && span(x.bell) === s.bell), mine = at.filter((x) => String(x.gradeName || '').trim() === String(s.gradeName || '').trim()), hit = mine.length ? mine : at.length === 1 && !at[0].gradeName ? at : [];
  if (!hit.length) return { state: 'none', error: 'в опубликованном расписании Kundoluk этого урока нет — сначала опубликуйте неделю' };
  if (hit.every((x) => x.alreadyReplaced)) { // замена уже стоит: та же — хорошо, другая — сами не меняем
    const now = await findSub(s, { call }), key = (x) => nameKey(x).split(' ').slice(0, 2).join(' ');
    return now && s.toFull && key(now.replaceStaffName) === key(s.toFull) ? { state: 'already' } : { state: 'other', error: `в Kundoluk на этом уроке уже стоит замена${now ? `: ${plain(now.replaceStaffName)}` : ''} — отмените её на сайте в «Замена преподавателей»` };
  }
  const ids = hit.filter((x) => !x.alreadyReplaced).map((x) => x.scheduleItemId), who = list(await call('/unischedule/getavailablereplacementstaff', { staffSubjectId: s.staffSubjectId, scheduleItemIds: ids, isSubjectReplace: !!s.swap, fromDate: s.date, toDate: s.date })).find((x) => same(x.staffSubjectId, s.toStaffSubjectId));
  if (!who) return { state: 'manual', error: 'Kundoluk не предлагает этого преподавателя на замену' };
  if (who.isFullyAvailable === false) return { state: 'busy', error: 'в Kundoluk у заменяющего в это время другое занятие' };
  const x = (await call('/unischedule/newunistaffreplace', { staffSubjectId: s.staffSubjectId, replaceStaffSubjectId: who.staffSubjectId, isSubjectReplace: !!s.swap, scheduleItemIds: ids })) || {};
  return x.isSuccess ? { state: 'sent', count: +x.affectedScheduleItems || ids.length } : { state: 'error', error: plain(x.message) || 'Kundoluk не принял замену' };
}
