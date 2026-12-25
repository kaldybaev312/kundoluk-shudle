// Бизнес-логика сервиса расписания. Не зависит от среды: получает store (файл/Mongo/localStorage).
import { uid, deepClone, addMin, toMin, weekIdOf, weekLabel, dayDate, groupCodeKey, levenshtein, clean, parseIso, isoDate, addDays as addDaysIso, localNow } from './util.js';

// звонки Kundoluk + свои (Справочники → Смены и звонки)
export const allBells = (settings) => [...(settings.kundolukBells || []), ...(settings.localBells || [])];
const DAYS_SHORT_RU = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const dmyR = (x) => (x ? `${x.slice(8, 10)}.${x.slice(5, 7)}` : '');
const randToken = () => { let s = ''; const a = 'abcdefghjkmnpqrstuvwxyz23456789'; const c = globalThis.crypto; const b = new Uint8Array(14); if (c && c.getRandomValues) c.getRandomValues(b); else for (let i = 0; i < 14; i++) b[i] = Math.floor(Math.random() * 256); for (const x of b) s += a[x % a.length]; return s; };
const toMinSafe = (t) => { try { return toMin(t); } catch { return 0; } };
import { parseTeacher, teacherSimilar, normSubject, kundolukGradeCode } from './names.js';
import { validate, conflictSummary } from './validate.js';
import { diffLessons } from './diff.js';
import { generate } from './solver.js';
import { bellSlots, guessBell, applyBell, slotEnd, groupSpan } from './bells.js';
import { computeNeeds, lessonHours, eduYearBounds } from './needs.js';
import { resolveSubject } from './kdmatch.js';
import { roomFor } from './rooms.js';
import { People } from './people.js';
import { dayHoursOf, practiceHoursOf, COURSE_NAMES, weekPlan, groupCourse, dayStatus, hasGraph, paintWeeks, isAway } from './calendar.js';
import { weekRoom, trimToRoom, topUpDays, pairRoom, simulateYear, progressOf, progressSum } from './plan.js';
import { canTeach } from './avail.js';
import { applyGroupRules, jugurtmoOf } from './rules.js';
import { restoreOriginal, lessonState } from './lesson.js';
import { autoPractice, startPractice, startOf } from './practice.js';
import { archiveFixes, applyFix } from './archfix.js';
import { Daily } from './daily.js';
import { pl3Payload, matchStaffDay } from './pl3.js';
import { parsePaperJson, parseArchiveRows, parseKdWeek, makeMatcher, toArchiveLessons, rematch, archiveStats, hoursByRow, teacherReport, dayOfIso } from './archive.js';

const DEFAULT_SETTINGS = {
  lessonMinutes: 80,
  hoursPerPair: 2,
  defaultMaxPerDay: 4,
  minPairsPerDay: 3,
  maxPairsPerDay: 4,
  maxSamePerDay: 2,
  strictDay: true,          // окно у группы и больше максимума пар в день — ошибка (не только предупреждение)
  dayShape: 'even',         // как делить пары по дням: even — ровно, больше учебных дней; dense — плотнее, меньше дней
  topUpDays: true,          // добирать неделю до полных дней: 5 пар не делятся на дни по 3–4 → одну берём вперёд
  teacherCompact: true,     // не вызывать преподавателя ради одной пары, если занятия можно собрать в меньшее число дней
  strictRooms: false,
  studyWeeks: 34,
  holidayWeeks: 2,         // недель каникул за год (зима + весна)
  daysPerWeek: 6,
  workDays: null,           // учебные дни недели для всех (Пн=0): [0,1,2,3,4]; null — все дни
  workDaysByCourse: {},     // по курсам: { c1:[…], c2:[…], m10:[…] }; у группы и в правилах — важнее
  maxPairsByDay: [],        // свой максимум пар в день недели: [0,0,0,0,0,3] — в субботу не больше 3
  specialDays: [],          // особые дни: [{ id, from, to, kind:'work'|'short', maxPairs, name, scope }] — рабочая суббота, сокращённый день
  trainingDefault: null,    // план П/О для всех: { days:[…], perWeek } — у группы важнее
  eduYear: {},              // свой учебный год по курсам: { c2: { start:'09-01', end:'06-15' } }; пусто — из Kundoluk
  trainingDayHours: 6,      // часов в дне П/О, если курс не определён
  dayHoursByCourse: { c1: 6, c2: 7, m10: 7 }, // часов в дне П/О: 1 курс, 2 курс, 10 месяцев
  practiceHoursByCourse: { c1: 7, c2: 8, m10: 8 }, // часов в дне П/П и в дуальном дне на предприятии
  dualSubjects: {},         // дуальное обучение: где читается предмет — { 'полное название': 'lyceum' | 'work' }; пусто — по общему списку
  holidays: [],             // каникулы: [{ from, to, name }]
  reserveWeeks: 2,          // план нагрузки заканчиваем на N недель раньше конца года — запас на пропуски
  maxMissHours: 4,
  taughtSource: 'plan',     // откуда прочитанные часы: plan — по учебным дням + опубликованные недели; kundoluk — из журнала Kundoluk; auto — большее
  groupRules: [],           // правила групп: смена, звонки, часы дня, жүгүртмө
  subjectRules: [],         // правила предметов: кабинет, нельзя в пары, дни
  autopilot: { enabled: false, weekday: 4, hour: 15, basis: 'prev', autoPublish: false },          // сколько часов предмета можно не провести (сорвано без замены) — дальше замена обязательна
  localBells: [],           // свои звонки: [{ id, name, hours:[{lesson, bell:'08:00-09:20'}] }]
  kdWeekTypes: { '1_2': 'study', '3_3': 'practice_all', '7_7': 'holiday', '0_0': 'off' }, // коды недель Kundoluk (график учебного процесса) → что это (study / practice_* / holiday / off)
  kundolukMaster: true,     // группы, преподаватели, предметы — только из Kundoluk
  schoolName: 'ПЛ № 3',
  approve: '"Утверждаю" Директор ПЛ № 3',
  director: 'Белялов Ш. А.______________',
  signature: 'Заместитель директора по УПМР',
};
const HISTORY_MAX = 20;
const PRIVATE_KEY = /^(access$|bak)/; // код входа и сами копии в резервную копию не попадают и из файла не берутся
const NO_SECTION = 'Kundoluk — нет в Excel'; // служебная пометка: раздел подставит dir() по курсу

// Настройки с числами: пустое поле — оставить прежнее значение; вне границ — понятная ошибка, а не «0 пар в день»
const NUM_SETTINGS = {
  lessonMinutes: [20, 240, 'Минут в паре'], hoursPerPair: [1, 4, 'Часов в паре'], defaultMaxPerDay: [1, 10, 'Пар в день у преподавателя'],
  minPairsPerDay: [1, 8, 'Пар в день: минимум'], maxPairsPerDay: [1, 8, 'Пар в день: максимум'], maxSamePerDay: [1, 8, 'Одинаковых предметов в день'],
  studyWeeks: [1, 53, 'Учебных недель'], holidayWeeks: [0, 20, 'Недель каникул'], trainingDayHours: [1, 12, 'Часов в дне П/О'],
  reserveWeeks: [0, 12, 'Запас недель'], maxMissHours: [0, 200, 'Лимит сорванных часов'],
};
function checkSettings(patch, cur) {
  const out = { ...patch };
  const bad = (text) => { const e = new Error(text); e.status = 400; throw e; };
  for (const [k, [lo, hi, name]] of Object.entries(NUM_SETTINGS)) {
    if (!(k in out)) continue;
    if (out[k] === '' || out[k] == null || Number.isNaN(+out[k])) { delete out[k]; continue; }
    out[k] = +out[k];
    if (out[k] < lo || out[k] > hi) bad(`«${name}»: можно от ${lo} до ${hi}, а указано ${out[k]}`);
  }
  if ('minPairsPerDay' in out || 'maxPairsPerDay' in out) {
    const mn = out.minPairsPerDay ?? cur.minPairsPerDay, mx = out.maxPairsPerDay ?? cur.maxPairsPerDay;
    if (mn > mx) bad(`Минимум пар в день (${mn}) больше максимума (${mx})`);
  }
  for (const [key, name] of [['dayHoursByCourse', 'П/О'], ['practiceHoursByCourse', 'П/П']]) if (out[key]) { const d = { ...cur[key] }; for (const [k, v] of Object.entries(out[key])) if (+v >= 1 && +v <= 12) d[k] = +v; else if (v !== '' && v != null) bad(`Часов в дне ${name}: можно от 1 до 12, а указано ${v}`); out[key] = d; }
  if (out.dualSubjects) out.dualSubjects = Object.fromEntries(Object.entries(out.dualSubjects).filter(([k, v]) => k && (v === 'lyceum' || v === 'work')));
  for (const k of ['holidays', 'specialDays']) if (out[k]) {
    out[k] = out[k].filter((h) => h && h.from).map((h) => ({ ...h, to: h.to || h.from }));
    for (const h of out[k]) if (h.to < h.from) bad(`«${h.name || 'Период'}»: конец (${dmyR(h.to)}) раньше начала (${dmyR(h.from)})`);
    out[k].sort((a, b) => a.from.localeCompare(b.from));
  }
  const days = (a) => { const x = [...new Set((a || []).map(Number))].filter((d) => d >= 0 && d <= 5).sort(); return x.length ? x : null; };
  if ('workDays' in out) out.workDays = days(out.workDays);
  if (out.workDaysByCourse) out.workDaysByCourse = Object.fromEntries(Object.entries(out.workDaysByCourse).map(([k, v]) => [k, days(v)]).filter(([, v]) => v));
  if (out.maxPairsByDay) out.maxPairsByDay = [0, 1, 2, 3, 4, 5].map((i) => Math.max(0, Math.min(8, +out.maxPairsByDay[i] || 0)));
  if (out.trainingDefault) { const t = out.trainingDefault; const x = { days: days(t.days) || [], perWeek: t.perWeek === '' || t.perWeek == null ? null : Math.max(0, Math.min(6, +t.perWeek)) }; out.trainingDefault = x.days.length || x.perWeek != null ? x : null; }
  if (out.eduYear) out.eduYear = Object.fromEntries(Object.entries(out.eduYear).map(([k, v]) => [k, { start: mdOf(v && v.start), end: mdOf(v && v.end) }]).filter(([, v]) => v.start || v.end));
  return out;
}
const mdOf = (v) => { const m = String(v || '').match(/(\d{2})-(\d{2})$/); return m ? `${m[1]}-${m[2]}` : null; };

const PP_KEYS = ['holidays', 'specialDays', 'workDays', 'workDaysByCourse', 'practiceHoursByCourse', 'eduYear', 'groupRules']; // от чего зависит конец П/П

// Закреплённые уроки недели остаются на месте; из новых убираем те, что попадают на то же время
// файловое хранилище отдаёт ключи архива как «archive:…», а в базе они «archive__…» — в копии пишем одинаково
const archKey = (k) => k.replace(/^archive:/, 'archive__');
const keepLocked = (draft, base) => {
  const locked = draft.filter((l) => l.locked);
  if (!locked.length) return base;
  const busy = (l) => locked.some((x) => x.groupId === l.groupId && x.day === l.day && (x.allDay || l.allDay || (x.start === l.start && (!x.subgroup || !l.subgroup || x.subgroup === l.subgroup))));
  return [...locked, ...base.filter((l) => !busy(l))];
};

export class ScheduleService {
  constructor(store, opts = {}) {
    // любая запись сбрасывает кэш расчёта «сколько на неделю»
    this._cache = new Map();
    const cache = this._cache;
    this.store = new Proxy(store, { get(t, p) { if (p === 'set') return async (k, v) => { cache.clear(); return t.set(k, v); }; const v = t[p]; return typeof v === 'function' ? v.bind(t) : v; } });
    this.locks = new Map(); this.historyMax = opts.historyMax || HISTORY_MAX; this.defaults = opts.defaults || {};
  }

  // ---------- журнал изменений ----------
  async _log(kind, text, weekId = null) {
    try {
      const j = (await this.store.get('journal')) || { items: [] };
      j.items.unshift({ at: new Date().toISOString(), kind, text: String(text).slice(0, 300), weekId });
      if (j.items.length > 400) j.items.length = 400;
      await this.store.set('journal', j);
    } catch { /* журнал не мешает работе */ }
  }
  async journal(limit = 200) { return ((await this.store.get('journal')) || { items: [] }).items.slice(0, limit); }

  // простая очередь на ключ — чтобы параллельные запросы не затирали друг друга
  async _with(key, fn) {
    const prev = this.locks.get(key) || Promise.resolve();
    let release; const p = new Promise((r) => (release = r));
    this.locks.set(key, prev.then(() => p));
    await prev;
    try { return await fn(); } finally { release(); }
  }

  // ---------- базовые сущности ----------
  async settings() { return { ...DEFAULT_SETTINGS, ...this.defaults, ...((await this.store.get('settings')) || {}) }; }
  // храним только то, что меняли, — новые значения по умолчанию из обновлений программы применяются сами
  async saveSettings(patch) { const ok = checkSettings(patch, await this.settings()); const stored = (await this.store.get('settings')) || {}; await this.store.set('settings', { ...stored, ...ok }); if (PP_KEYS.some((k) => k in ok)) await this.syncPractice(); return this.settings(); }
  async dir() {
    const d = { groups: [], teachers: [], rooms: [], groupAliases: {}, teacherAliases: {}, subjectAliases: {}, subjectMap: {}, removedKd: [], ...((await this.store.get('dir')) || {}) };
    // «нерабочие дни» преподавателя теперь часть явки
    // группы Kundoluk без раздела из Excel — по курсам: «1 курс», «2 курс», «10 месяцев»
    for (const g of d.groups) if (g.section === NO_SECTION || (!g.section && g.kundolukId)) { const c = groupCourse({ ...g, section: '' }); g.section = COURSE_NAMES[c]; g.sectionOrder = { c1: 1, c2: 2, m10: 3 }[c]; }
    for (const t of d.teachers) if ((t.offDays || []).length) { t.avail = [0, 1, 2, 3, 4, 5].map((i) => (t.offDays.includes(i) ? 'off' : (t.avail || [])[i] || null)); t.offDays = []; }
    return d;
  }
  async _saveDir(d) { await this.store.set('dir', d); }
  async loadRows() { return ((await this.store.get('load')) || { rows: [] }).rows; }
  async _week(weekId) {
    const w = await this.store.get('week:' + weekId);
    return w || { weekId, draft: [], history: [], versions: [], updatedAt: null };
  }
  async _saveWeek(w) { w.updatedAt = new Date().toISOString(); await this.store.set('week:' + w.weekId, w); }
  _snapshot(w, label) {
    w.history = w.history || [];
    w.history.push({ at: new Date().toISOString(), label, lessons: deepClone(w.draft) });
    if (w.history.length > this.historyMax) w.history.splice(0, w.history.length - this.historyMax);
  }
  async _published(weekId, w) {
    w = w || (await this._week(weekId));
    const last = (w.versions || [])[w.versions.length - 1];
    if (!last) return null;
    const v = await this.store.get(`ver:${weekId}:${last.version}`);
    return { ...last, lessons: v ? v.lessons : [] };
  }

  async weeks() {
    const ks = await this.store.keys('week:');
    return ks.map((k) => k.slice(5)).sort();
  }

  async bootstrap() {
    const [settings, dir, weeks] = await Promise.all([this.settings(), this.dir(), this.weeks()]);
    return { settings, dir, weeks, currentWeek: localNow().weekId };
  }

  async getWeek(weekId) {
    const [w, dir, settings] = await Promise.all([this._week(weekId), this._dirFor(weekId), this.settings()]);
    const pub = await this._published(weekId, w);
    const conflicts = validate(w.draft, dir, settings, weekId);
    const d = pub ? diffLessons(pub.lessons, w.draft) : diffLessons([], w.draft);
    return {
      weekId, label: weekLabel(weekId), draft: w.draft, updatedAt: w.updatedAt,
      conflicts, conflictSummary: conflictSummary(conflicts),
      published: pub ? { version: pub.version, publishedAt: pub.publishedAt, note: pub.note, count: pub.count } : null,
      versions: (w.versions || []).map(({ version, publishedAt, note, count, changes, kundoluk }) => ({ version, publishedAt, note, count, changes, kundoluk })),
      pendingChanges: { added: d.added.length, removed: d.removed.length, changed: d.changed.length, total: d.total },
      canUndo: (w.history || []).length > 0, undoLabel: (w.history || []).length ? w.history[w.history.length - 1].label : null,
    };
  }

  async getVersion(weekId, version) {
    const w = await this._week(weekId);
    const vs = w.versions || [];
    if (!vs.length) return null;
    const meta = version ? vs.find((v) => v.version === +version) : vs[vs.length - 1];
    if (!meta) return null;
    const cur = await this.store.get(`ver:${weekId}:${meta.version}`);
    const prevMeta = vs[vs.indexOf(meta) - 1];
    const prev = prevMeta ? await this.store.get(`ver:${weekId}:${prevMeta.version}`) : null;
    return { ...meta, lessons: cur ? cur.lessons : [], prevLessons: prev ? prev.lessons : null, prevVersion: prevMeta ? prevMeta.version : null };
  }

  // ---------- импорт ----------
  // Строгий режим (kundolukMaster): Excel только раскладывает уроки по группам/преподавателям/предметам Kundoluk.
  // Ничего локального не создаётся; соответствия (группа Excel → группа Kundoluk, «Спецтех.» → предмет нагрузки…) запоминаются.
  async _importCtx() {
    const [dir, settings, load] = [await this.dir(), await this.settings(), await this.loadRows()];
    // есть данные Kundoluk — Excel никогда не создаёт своих групп, даже если режим выключен
    const strict = !!settings.kundolukMaster || dir.groups.some((g) => g.kundolukId);
    if (strict && !dir.groups.some((g) => g.kundolukId)) {
      const e = new Error('Сначала загрузите данные из Kundoluk (кнопка «Kundoluk» вверху → «Загрузить»): группы, преподаватели и предметы берутся только оттуда.');
      e.code = 'NEED_KD'; throw e;
    }
    const rows = strict ? load.filter((r) => r.source === 'kundoluk') : load;
    const rowsByGroup = new Map();
    for (const r of rows) { if (!rowsByGroup.has(r.groupId)) rowsByGroup.set(r.groupId, []); rowsByGroup.get(r.groupId).push(r); }
    return { dir, settings, load, rows, rowsByGroup, strict };
  }

  // Карты соответствий для набора листов: группы, преподаватели, предметы (с учётом выбора пользователя)
  _resolveImport(ctx, sheets, maps = {}) {
    const { dir, rowsByGroup, strict } = ctx;
    const groupMap = maps.groupMap || {}, teacherMap = maps.teacherMap || {}, subjectMap = maps.subjectMap || {};
    const include = new Set(maps.include || sheets.map((_, i) => i));
    const gid = new Map(), groups = [];
    sheets.forEach((s, si) => {
      if (!s.ok) return;
      for (const g of s.groups) {
        if (gid.has(g.key)) { if (include.has(si)) g.duplicate = true; continue; }
        const m = this._matchGroup(dir, g, strict);
        let target = groupMap[g.key] || (m.match ? m.match.id : strict ? 'skip' : 'new');
        if (strict && target === 'new') target = 'skip';
        gid.set(g.key, target === 'skip' ? null : target);
        groups.push({ ...g, sheet: si, lessons: s.lessons.filter((l) => l.groupKey === g.key).length, ...m, target });
      }
    });
    const tmap = new Map();
    sheets.forEach((s, si) => {
      if (!include.has(si)) return;
      for (const t of s.teachers || []) {
        if (!tmap.has(t.key)) tmap.set(t.key, { ...t, variants: new Set(t.variants) });
        else { const e = tmap.get(t.key); e.count += t.count; t.variants.forEach((v) => e.variants.add(v)); }
      }
    });
    const teachers = [...tmap.values()].map((t) => {
      const variants = [...t.variants];
      const short = variants.sort((a, b) => b.length - a.length)[0];
      return { ...t, variants, short: parseTeacher(short).short, ...this._matchTeacher(dir, t, strict) };
    });
    for (const a of teachers) a.similarImport = strict ? [] : teachers.filter((b) => b !== a && teacherSimilar(a, b) && b.count >= a.count).map((b) => b.key);
    const tid = new Map();
    const resolveT = (key, depth = 0) => {
      if (tid.has(key)) return tid.get(key);
      const t = teachers.find((x) => x.key === key);
      let target = teacherMap[key] || (t && t.match ? t.match.id : strict ? 'none' : 'new');
      if (strict && target === 'new') target = 'none';
      if (tmap.has(target) && target !== key && depth < 5) target = resolveT(target, depth + 1) || 'none';
      tid.set(key, target === 'none' ? null : target);
      return tid.get(key);
    };
    for (const t of teachers) t.target = teacherMap[t.key] || (t.match ? t.match.id : strict ? 'none' : 'new');

    // предметы: (группа, предмет из Excel, преподаватель) → строка нагрузки Kundoluk
    const combos = new Map();
    const comboOf = (l, gId) => {
      const tIds = [...new Set((l.teachersRaw || []).map((r) => parseTeacher(r)).filter(Boolean).map((p) => resolveT(p.key)).filter((x) => x && x !== 'new'))];
      const subj = normSubject(l.subjectRaw || l.subject, dir.subjectAliases);
      const key = [gId, subj.key, tIds[0] || ''].join('|');
      return { key, subj, tIds };
    };
    if (strict) {
      sheets.forEach((s, si) => {
        if (!include.has(si) || !s.ok) return;
        for (const l of s.lessons) {
          const gId = gid.get(l.groupKey);
          if (!gId) continue;
          const c = comboOf(l, gId);
          if (!combos.has(c.key)) {
            const rows = rowsByGroup.get(gId) || [];
            const mem = dir.subjectMap[c.key];
            const memOk = mem === 'auto' || rows.some((r) => r.id === mem) ? mem : null;
            const chosen = subjectMap[c.key];
            const res = chosen ? { rowId: chosen === 'skip' ? null : chosen, how: 'user', candidates: [] } : resolveSubject({ subj: c.subj, teacherId: c.tIds[0] || null, rows, memory: memOk });
            const g = dir.groups.find((x) => x.id === gId) || {};
            const auto = res.rowId === 'auto' ? (res.candidates.length ? res.candidates : (dir.subjectMap[c.key + '|auto'] || [])) : null;
            combos.set(c.key, { key: c.key, groupId: gId, groupCode: g.code, subject: l.subjectRaw || l.subject, teacherId: c.tIds[0] || null, rowId: res.rowId, how: res.how, auto, candidates: res.candidates, count: 0 });
          }
          combos.get(c.key).count++;
        }
      });
    }
    return { gid, groups, teachers, resolveT, combos, comboOf };
  }

  async previewImport(sheets, maps = {}) {
    const ctx = await this._importCtx();
    const { dir, settings, rowsByGroup, strict } = ctx;
    const r = this._resolveImport(ctx, sheets, maps);
    const weekVotes = {};
    sheets.forEach((s) => { if (s.ok && s.weekId) weekVotes[s.weekId] = (weekVotes[s.weekId] || 0) + 1; });
    let weekId = null, best = 0;
    for (const [k, n] of Object.entries(weekVotes)) if (n > best) { best = n; weekId = k; }
    const tShort = (id) => (dir.teachers.find((t) => t.id === id) || {}).short || '—';
    const rowLabel = (row) => `${row.subject}${row.subgroup ? ' (подгр. ' + row.subgroup + ')' : ''} — ${(row.teacherIds || []).map(tShort).join(', ') || 'вакансия'} · ${row.hoursYear || 0} ч`;
    const subjects = [...r.combos.values()].map((c) => {
      const rows = rowsByGroup.get(c.groupId) || [];
      const order = [...new Set([...(c.candidates || []), ...rows.map((x) => x.id)])];
      return {
        ...c, teacher: c.teacherId ? tShort(c.teacherId) : '',
        options: order.map((id) => rows.find((x) => x.id === id)).filter(Boolean).map((x) => ({ id: x.id, label: rowLabel(x) })),
        autoLabels: c.auto ? c.auto.map((id) => rows.find((x) => x.id === id)).filter(Boolean).map((x) => x.subject) : null,
      };
    }).sort((a, b) => (a.rowId ? 1 : 0) - (b.rowId ? 1 : 0) || String(a.groupCode).localeCompare(String(b.groupCode)) || b.count - a.count);
    // звонки: что будет у каждой группы
    const bells = allBells(settings);
    for (const g of r.groups) {
      const tg = r.gid.get(g.key) && dir.groups.find((x) => x.id === r.gid.get(g.key));
      if (!tg) continue;
      const b = this._bellFor(tg, bells, g.slots);
      g.bell = b ? { id: b.bell.id, name: b.bell.name, how: b.how, slots: bellSlots(b.bell).map((x) => x.start + '–' + x.end) } : null;
    }
    const lessonsTotal = sheets.reduce((n, s) => n + (s.ok ? s.lessons.length : 0), 0);
    return {
      strict, weekId, weekLabel: weekId ? weekLabel(weekId) : null,
      sheets: sheets.map((s, i) => ({ index: i, file: s.file, sheet: s.sheet, ok: s.ok, error: s.error, title: s.title, section: s.section, weekId: s.weekId, groups: (s.groups || []).length, lessons: (s.lessons || []).length, warnings: s.warnings || [] })),
      groups: r.groups, teachers: r.teachers, subjects,
      kdGroups: strict ? dir.groups.filter((g) => g.kundolukId).map((g) => ({ id: g.id, code: g.code })).sort((a, b) => a.code.localeCompare(b.code)) : null,
      kdTeachers: strict ? dir.teachers.filter((t) => t.kundolukId).map((t) => ({ id: t.id, short: t.short, full: t.full })).sort((a, b) => a.short.localeCompare(b.short)) : null,
      stats: { lessons: lessonsTotal, subjectsOpen: subjects.filter((x) => !x.rowId).reduce((n, x) => n + x.count, 0) },
    };
  }

  _matchGroup(dir, g, strict) {
    const pool = strict ? dir.groups.filter((x) => x.kundolukId) : dir.groups;
    const aliasId = dir.groupAliases[g.key];
    let hit = aliasId && pool.find((x) => x.id === aliasId);
    if (hit) return { match: { id: hit.id, code: hit.code, how: 'alias' } };
    hit = pool.find((x) => x.key === g.key);
    if (hit) return { match: { id: hit.id, code: hit.code, how: 'exact' } };
    const digits = (s) => (s.match(/\d+/g) || []).join('/');
    const letters = (s) => s.replace(/[^A-ZА-Я]/g, '');
    const sugg = pool
      .filter((x) => digits(x.key) === digits(g.key))
      .map((x) => ({ id: x.id, code: x.code, d: levenshtein(letters(x.key), letters(g.key)) }))
      .filter((x) => x.d <= 2).sort((a, b) => a.d - b.d);
    // «САр-26» ↔ «СА-26»: единственный кандидат с разницей в 1 букву — берём сразу
    if (strict && sugg.length && sugg[0].d <= 1 && !(sugg[1] && sugg[1].d === sugg[0].d)) return { match: { id: sugg[0].id, code: sugg[0].code, how: 'fuzzy' }, suggestions: sugg.slice(0, 3) };
    return { match: null, suggestions: sugg.slice(0, 3) };
  }

  _matchTeacher(dir, t, strict) {
    const pool = strict ? dir.teachers.filter((x) => x.kundolukId) : dir.teachers;
    const aliasId = dir.teacherAliases[t.key];
    let hit = aliasId && pool.find((x) => x.id === aliasId);
    if (hit) return { match: { id: hit.id, short: hit.short, full: hit.full, how: 'alias' } };
    const same = pool.filter((x) => x.key === t.key);
    if (same.length === 1) return { match: { id: same[0].id, short: same[0].short, full: same[0].full, how: 'exact' } };
    const sim = pool.filter((x) => teacherSimilar(x, t));
    if (strict && sim.length === 1 && !same.length) return { match: { id: sim[0].id, short: sim[0].short, full: sim[0].full, how: 'fuzzy' } };
    const sugg = pool.filter((x) => sim.includes(x) || x.key.split('|')[0] === t.key.split('|')[0])
      .map((x) => ({ id: x.id, short: x.short, full: x.full }));
    return { match: null, suggestions: sugg.slice(0, 4), ambiguous: same.length > 1 };
  }

  // Звонки группы: вручную > из Kundoluk (bellId группы) > по времени из Excel > по смене
  _bellFor(g, bells, excelSlots) {
    if (!bells || !bells.length) return null;
    const byId = (id) => id && bells.find((b) => b.id === id);
    let b;
    if (g.bellManual && (b = byId(g.bellId))) return { bell: b, how: 'manual' };
    if ((b = byId(g.ruleBellId))) return { bell: b, how: 'rule' };
    if ((b = byId(g.kundolukBellId))) return { bell: b, how: 'kundoluk' };
    const shiftBells = bells.filter((x) => /смен/i.test(x.name));
    if (excelSlots && excelSlots.length && (b = guessBell(shiftBells.length ? shiftBells : bells, excelSlots))) return { bell: b, how: 'excel' };
    if ((b = byId(g.bellGuess))) return { bell: b, how: 'excel' };
    const sh = g.shiftManual || g.ruleShift || g.shift;
    if (sh && (b = bells.find((x) => new RegExp('^\\s*' + sh + '\\D{0,3}смен', 'i').test(x.name)))) return { bell: b, how: 'shift' };
    return null;
  }

  _applyBells(d, settings) {
    applyGroupRules(d.groups, settings.groupRules || []);
    const bells = allBells(settings);
    let n = 0;
    for (const g of d.groups) {
      const r = this._bellFor(g, bells);
      if (r && applyBell(g, r.bell, settings.lessonMinutes)) { g.bellHow = r.how; n++; }
    }
    return n;
  }

  // Время урока по звонкам группы: ближайшее начало пары (±25 мин) или по номеру пары
  _snapTime(g, l, lm) {
    if (l.allDay) return { start: null, end: null, pair: 0 };
    const slots = g.slots || [];
    let i = l.start ? slots.indexOf(l.start) : -1;
    if (i < 0 && l.start) {
      let best = -1, bd = 26;
      slots.forEach((t, k) => { const dd = Math.abs(toMinSafe(t) - toMinSafe(l.start)); if (dd < bd) { bd = dd; best = k; } });
      i = best;
    }
    if (i < 0 && !l.start && l.pair && slots[l.pair - 1]) i = l.pair - 1;
    if (i < 0) return { start: l.start, end: l.start ? slotEnd(g, l.start, lm) : null, pair: l.pair || 0 };
    return { start: slots[i], end: slotEnd(g, slots[i], lm), pair: i + 1 };
  }

  // payload: { weekId, sheets, include, groupMap, teacherMap, subjectMap, mode, updateLoad }
  async applyImport(payload) {
    const { weekId, sheets, mode = 'replaceGroups' } = payload;
    if (!weekId) throw new Error('Не указана неделя');
    const ctx = await this._importCtx();
    if (!ctx.strict) return this._applyImportLocal(payload);
    return this._with('week:' + weekId, async () => {
      const { dir, settings, rowsByGroup } = ctx;
      const lm = settings.lessonMinutes;
      const include = new Set(payload.include || sheets.map((_, i) => i));
      const r = this._resolveImport(ctx, sheets, payload);
      const skipped = { noGroup: 0, noSubject: 0, subjects: {} };
      // запомнить выбор: группы и преподаватели
      for (const g of r.groups) { const t = r.gid.get(g.key); if (t) { const tg = dir.groups.find((x) => x.id === t); if (tg && tg.key !== g.key) dir.groupAliases[g.key] = t; } }
      for (const t of r.teachers) { const id = r.resolveT(t.key); if (id) { const tt = dir.teachers.find((x) => x.id === id); if (tt && tt.key !== t.key) dir.teacherAliases[t.key] = id; } }
      // звонки по времени из Excel
      const bells = allBells(settings);
      for (const g of r.groups) {
        const tg = r.gid.get(g.key) && dir.groups.find((x) => x.id === r.gid.get(g.key));
        if (!tg) continue;
        if (!tg.shift && g.shift) tg.shift = g.shift;
        const sb = bells.filter((x) => /смен/i.test(x.name));
        const gb = guessBell(sb.length ? sb : bells, g.slots);
        if (gb) tg.bellGuess = gb.id;
        const b = this._bellFor(tg, bells, g.slots);
        if (b) { applyBell(tg, b.bell, lm); tg.bellHow = b.how; }
        else if (g.slots && g.slots.length && !tg.bellId) { tg.slots = g.slots; tg.ends = g.slots.map((t) => addMin(t, lm)); }
        if (g.homeRoom && !tg.homeRoom) tg.homeRoom = g.homeRoom;
        if (!tg.name && g.name) tg.name = g.name;
        const sh = sheets[g.sheet] || {};
        tg.section = sh.section || sh.file || tg.section; tg.sectionOrder = g.sheet; tg.order = g.order;
        tg.inactive = false;
      }
      // «Спецтех.» → предметы преподавателя: раскладываем по недельной потребности
      const needs = await this._needs(weekId, ctx.rows, settings);
      const autoUsed = new Map();
      const pickAuto = (cands) => {
        let best = null, bv = -Infinity;
        for (const id of cands) { const n = needs.get(id); const v = (n ? n.count : 0) - (autoUsed.get(id) || 0); if (v > bv) { bv = v; best = id; } }
        if (best) autoUsed.set(best, (autoUsed.get(best) || 0) + 1);
        return best;
      };
      const rowById = new Map(ctx.rows.map((x) => [x.id, x]));
      const lessons = [];
      sheets.forEach((s, si) => {
        if (!include.has(si) || !s.ok) return;
        for (const l of s.lessons) {
          const gId = r.gid.get(l.groupKey);
          if (!gId) { skipped.noGroup++; continue; }
          const g = dir.groups.find((x) => x.id === gId);
          const c = r.comboOf(l, gId);
          const combo = r.combos.get(c.key);
          let rowId = combo ? combo.rowId : null;
          if (rowId === 'auto') rowId = pickAuto(combo.auto || []);
          const row = rowId && rowById.get(rowId);
          if (!row) {
            if (l.kind === 'practice') { // практика без строки в нагрузке — день всё равно занят
              lessons.push({ id: uid('L'), groupId: gId, day: l.day, start: null, end: null, pair: 0, allDay: true, subject: 'П/П', subjectFull: 'Производственная практика', kind: 'practice', teacherIds: [], room: '', subgroup: 0, loadRowId: null, locked: false, source: 'excel', ref: l.ref });
              continue;
            }
            skipped.noSubject++; const k = `${g.code}: ${l.subjectRaw || l.subject}`; skipped.subjects[k] = (skipped.subjects[k] || 0) + 1; continue;
          }
          const allDay = row.kind === 'practice' || row.kind === 'training' ? true : !!l.allDay;
          const tm = this._snapTime(g, { ...l, allDay }, lm);
          const teacherIds = c.tIds.length ? c.tIds : [...(row.teacherIds || [])];
          lessons.push({
            id: uid('L'), groupId: gId, day: l.day, ...tm, allDay,
            subject: row.subject, subjectFull: row.subjectFull, kind: row.kind, teacherIds, room: l.room || '',
            subgroup: l.subgroup || row.subgroup || 0, loadRowId: row.id, locked: false, source: 'excel', ref: l.ref,
          });
          // вакансия в нагрузке, а в расписании преподаватель есть — запоминаем, кто ведёт
          if (!(row.teacherIds || []).length && c.tIds.length) { row.teacherIds = [c.tIds[0]]; row.teacherFrom = 'excel'; }
        }
        if (s.approve) settings.approve = s.approve;
        if (s.director) settings.director = s.director;
      });
      // П/О в Excel записано по парам дня — в один день один урок
      const seenDay = new Set();
      const out = lessons.filter((l) => { if (!l.allDay) return true; const k = l.groupId + '|' + l.day + '|' + l.kind; if (seenDay.has(k)) return false; seenDay.add(k); return true; });
      // запомнить соответствия предметов
      for (const c of r.combos.values()) if (c.rowId) { dir.subjectMap[c.key] = c.rowId; if (c.rowId === 'auto' && c.auto) dir.subjectMap[c.key + '|auto'] = c.auto; }
      const w = await this._week(weekId);
      this._snapshot(w, 'Импорт Excel');
      const importedGroups = new Set(out.map((l) => l.groupId));
      if (mode === 'replaceAll') w.draft = out;
      else if (mode === 'merge') {
        const occ = new Set(w.draft.map((l) => [l.groupId, l.day, l.allDay ? 'D' : l.start, l.subgroup].join('|')));
        w.draft = [...w.draft, ...out.filter((l) => !occ.has([l.groupId, l.day, l.allDay ? 'D' : l.start, l.subgroup].join('|')))];
      } else w.draft = [...w.draft.filter((l) => !importedGroups.has(l.groupId)), ...out];
      await this._saveDir(dir);
      await this.store.set('load', { rows: ctx.load });
      await this.saveSettings({ approve: settings.approve, director: settings.director });
      await this._saveWeek(w);
      const skippedList = Object.entries(skipped.subjects).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} (${n})`);
      this._log('import', `Импорт Excel: ${out.length} уроков, ${importedGroups.size} групп${skipped.noSubject + skipped.noGroup ? `, не загружено ${skipped.noSubject + skipped.noGroup}` : ''}`, weekId);
      return { weekId, lessons: out.length, groups: importedGroups.size, created: { groups: 0, teachers: 0 }, skipped: { noGroup: skipped.noGroup, noSubject: skipped.noSubject, list: skippedList.slice(0, 30) }, loadUpdated: 0 };
    });
  }

  // Без Kundoluk (демо / автономно): создаём группы и преподавателей из Excel
  async _applyImportLocal(payload) {
    const { weekId, sheets, mode = 'replaceGroups' } = payload;
    return this._with('week:' + weekId, async () => {
      const dir = await this.dir();
      const settings = await this.settings();
      const include = new Set(payload.include || sheets.map((_, i) => i));
      const groupMap = payload.groupMap || {}, teacherMap = payload.teacherMap || {};
      const created = { groups: 0, teachers: 0 };
      const gid = new Map();
      sheets.forEach((s, si) => {
        if (!include.has(si) || !s.ok) return;
        for (const g of s.groups) {
          if (gid.has(g.key)) continue;
          let target = groupMap[g.key];
          if (target === 'skip') { gid.set(g.key, null); continue; }
          if (!target) { const m = this._matchGroup(dir, g, false); target = m.match ? m.match.id : 'new'; }
          let grp = target !== 'new' && dir.groups.find((x) => x.id === target);
          if (!grp) {
            grp = { id: uid('G'), code: g.code, key: g.key, name: g.name, shift: g.shift, slots: g.slots, homeRoom: g.homeRoom, section: s.section || s.file || s.sheet, sectionOrder: si, order: g.order, offDays: [] };
            dir.groups.push(grp); created.groups++;
          } else {
            if (!grp.bellId && g.slots && g.slots.length >= (grp.slots || []).length) grp.slots = g.slots;
            if (g.homeRoom && !grp.homeRoom) grp.homeRoom = g.homeRoom;
            if (!grp.name && g.name) grp.name = g.name;
            grp.shift = g.shift ?? grp.shift;
            grp.section = s.section || grp.section || s.file;
            grp.sectionOrder = si; grp.order = g.order;
          }
          if (grp.key !== g.key) dir.groupAliases[g.key] = grp.id;
          gid.set(g.key, grp.id);
        }
      });
      const allT = new Map();
      sheets.forEach((s, si) => { if (include.has(si)) for (const t of s.teachers || []) if (!allT.has(t.key)) allT.set(t.key, t); });
      const tid = new Map();
      const resolveT = (key, depth = 0) => {
        if (tid.has(key)) return tid.get(key);
        let target = teacherMap[key];
        if (!target) { const m = this._matchTeacher(dir, allT.get(key) || parseTeacher(key.split('|')[0]), false); target = m.match ? m.match.id : 'new'; }
        if (target === 'none') { tid.set(key, null); return null; }
        if (allT.has(target) && depth < 5 && target !== key) { const id = resolveT(target, depth + 1); tid.set(key, id); if (id) dir.teacherAliases[key] = id; return id; }
        let t = target !== 'new' && dir.teachers.find((x) => x.id === target);
        if (!t) {
          const src = allT.get(key);
          const best = src ? src.variants.slice().sort((a, b) => b.length - a.length)[0] : key;
          const p = parseTeacher(best);
          t = { id: uid('T'), key: p.key, short: p.short, full: '', maxPerDay: null, offDays: [], room: '' };
          dir.teachers.push(t); created.teachers++;
        }
        if (t.key !== key) dir.teacherAliases[key] = t.id;
        tid.set(key, t.id);
        return t.id;
      };
      const lessons = [];
      sheets.forEach((s, si) => {
        if (!include.has(si) || !s.ok) return;
        for (const l of s.lessons) {
          const groupId = gid.get(l.groupKey);
          if (!groupId) continue;
          const g = dir.groups.find((x) => x.id === groupId);
          const teacherIds = [...new Set(l.teachersRaw.map((r) => parseTeacher(r)).filter(Boolean).map((p) => resolveT(p.key)).filter(Boolean))];
          const tm = this._snapTime(g, l, settings.lessonMinutes);
          lessons.push({
            id: uid('L'), groupId, day: l.day, ...tm,
            subject: l.subject, subjectFull: l.subjectFull, kind: l.kind, teacherIds, room: l.room || '',
            subgroup: l.subgroup || 0, allDay: !!l.allDay, locked: false, source: 'excel', ref: l.ref,
          });
        }
        if (s.approve) settings.approve = s.approve;
        if (s.director) settings.director = s.director;
      });
      const roomCnt = new Map();
      for (const l of lessons) for (const t of l.teacherIds) if (l.room) { const k = t + '|' + l.room; roomCnt.set(k, (roomCnt.get(k) || 0) + 1); }
      for (const t of dir.teachers) {
        if (t.room) continue;
        let best = '', bn = 2;
        for (const [k, n] of roomCnt) { const [id, r] = k.split('|'); if (id === t.id && n > bn && !/с\/з/i.test(r)) { bn = n; best = r; } }
        if (best) t.room = best;
      }
      const roomNames = new Set(dir.rooms.map((r) => r.name));
      for (const l of lessons) if (l.room && !roomNames.has(l.room)) { roomNames.add(l.room); dir.rooms.push({ id: uid('R'), name: l.room, capacity: null, description: '', auto: true }); }
      const w = await this._week(weekId);
      this._snapshot(w, 'Импорт Excel');
      const importedGroups = new Set(lessons.map((l) => l.groupId));
      if (mode === 'replaceAll') w.draft = lessons;
      else if (mode === 'merge') {
        const occ = new Set(w.draft.map((l) => [l.groupId, l.day, l.allDay ? 'D' : l.start, l.subgroup].join('|')));
        w.draft = [...w.draft, ...lessons.filter((l) => !occ.has([l.groupId, l.day, l.allDay ? 'D' : l.start, l.subgroup].join('|')))];
      } else w.draft = [...w.draft.filter((l) => !importedGroups.has(l.groupId)), ...lessons];
      await this._saveDir(dir);
      await this.saveSettings({ approve: settings.approve, director: settings.director });
      await this._saveWeek(w);
      let loadUpdated = 0;
      if (payload.updateLoad) loadUpdated = await this._deriveLoadInto(lessons, [...importedGroups], dir);
      return { weekId, lessons: lessons.length, groups: importedGroups.size, created, loadUpdated };
    });
  }

  // ---------- правка черновика ----------
  async _mutate(weekId, label, fn) {
    return this._with('week:' + weekId, async () => {
      const w = await this._week(weekId);
      this._snapshot(w, label);
      const res = await fn(w);
      await this._saveWeek(w);
      if (!/^Автопилот/.test(label)) this._log('week', label, weekId);
      return res;
    });
  }

  async _normalizeLesson(l, dir, settings) {
    const g = dir.groups.find((x) => x.id === l.groupId);
    if (!g) throw new Error('Группа не найдена');
    const load = await this.loadRows();
    let row = l.loadRowId ? load.find((r) => r.id === l.loadRowId) : null;
    if (!row && settings.kundolukMaster && g.kundolukId) {
      const key = normSubject(l.subject, dir.subjectAliases).key;
      const rows = load.filter((r) => r.groupId === g.id && r.source === 'kundoluk');
      row = rows.find((r) => normSubject(r.subject).key === key && (l.teacherIds || []).every((t) => (r.teacherIds || []).includes(t))) || rows.find((r) => normSubject(r.subject).key === key);
      if (!row) throw new Error(`«${l.subject}» нет в нагрузке Kundoluk группы ${g.code} — выберите предмет из списка`);
    }
    const subj = row ? { short: row.subject, full: row.subjectFull, kind: row.kind } : (normSubject(l.subject, dir.subjectAliases) || { short: '', full: '', kind: 'lesson' });
    const allDay = subj.kind === 'practice' || subj.kind === 'training' || !!l.allDay;
    const start = allDay ? null : l.start;
    if (!allDay && !start) throw new Error('Не указано время');
    const teacherIds = (l.teacherIds || []).filter(Boolean);
    return {
      id: l.id || uid('L'), groupId: l.groupId, day: +l.day, start, end: allDay ? null : slotEnd(g, start, settings.lessonMinutes),
      pair: allDay ? 0 : ((g.slots || []).indexOf(start) + 1 || l.pair || 0),
      subject: subj.short, subjectFull: row ? row.subjectFull : (l.subjectFull && subj.short === l.subject ? l.subjectFull : subj.full), kind: subj.kind,
      teacherIds: teacherIds.length || !row ? teacherIds : [...(row.teacherIds || [])], subgroup: +l.subgroup || (row ? row.subgroup || 0 : 0),
      // новый урок без кабинета получает его сам; у старого пустое поле — значит, кабинет убрали намеренно
      room: clean(l.room) || (l.id ? '' : roomFor({ row, subject: subj.short, subjectFull: subj.full, kind: subj.kind, subgroup: +l.subgroup || (row ? row.subgroup || 0 : 0) }, g, dir.teachers.find((t) => t.id === (teacherIds[0] || ((row || {}).teacherIds || [])[0])), settings)),
      loadRowId: row ? row.id : null, allDay, locked: !!l.locked, source: l.source || 'manual', note: l.note || '',
    };
  }

  async upsertLesson(weekId, lesson) {
    const dir = await this.dir(), settings = await this.settings();
    const l = await this._normalizeLesson(lesson, dir, settings);
    if (l.source === 'excel' || l.source === 'auto') l.source = 'manual';
    return this._mutate(weekId, lesson.id ? `Изменение: ${l.subject}` : `Добавление: ${l.subject}`, (w) => {
      const i = w.draft.findIndex((x) => x.id === l.id);
      if (i >= 0) { // «не проведён» и «замена» остаются, пока их не сняли сами
        const was = w.draft[i];
        if (was.cancelled) l.cancelled = was.cancelled;
        if (was.substituteFor && was.subject === l.subject && String(was.teacherIds) === String(l.teacherIds)) l.substituteFor = was.substituteFor;
        if (was.substituteSubject && was.subject === l.subject) l.substituteSubject = was.substituteSubject;
        w.draft[i] = l;
      } else w.draft.push(l);
      return l;
    });
  }

  async deleteLessons(weekId, ids) {
    const set = new Set(ids);
    return this._mutate(weekId, `Удаление (${ids.length})`, (w) => { const n = w.draft.length; w.draft = w.draft.filter((l) => !set.has(l.id)); return { removed: n - w.draft.length }; });
  }

  async lockLessons(weekId, ids, locked) {
    const set = new Set(ids);
    return this._mutate(weekId, locked ? 'Закрепление' : 'Открепление', (w) => { for (const l of w.draft) if (set.has(l.id)) l.locked = !!locked; return { ok: true }; });
  }

  // перенос: если место занято — меняем местами
  async moveLesson(weekId, id, to) {
    const dir = await this.dir(), settings = await this.settings();
    return this._mutate(weekId, 'Перенос урока', (w) => {
      const l = w.draft.find((x) => x.id === id);
      if (!l) throw new Error('Урок не найден');
      const g = dir.groups.find((x) => x.id === (to.groupId || l.groupId));
      const from = { groupId: l.groupId, day: l.day, start: l.start, end: l.end, pair: l.pair };
      if (l.allDay) { // день П/О или практики — меняем местами с днём
        const others = w.draft.filter((x) => x.id !== id && x.groupId === l.groupId && x.day === +to.day);
        if (others.some((x) => x.locked)) throw new Error('В этот день у группы есть закреплённые уроки — сначала открепите их');
        for (const x of others) x.day = from.day;
        l.day = +to.day;
        return { swapped: others.length > 0 };
      }
      const target = w.draft.find((x) => x.id !== id && !x.allDay && x.groupId === (to.groupId || l.groupId) && x.day === +to.day && x.start === to.start && (x.subgroup || 0) === (l.subgroup || 0));
      if (target && target.locked) throw new Error(`Это место занято закреплённым уроком «${target.subject}» — сначала открепите его`);
      if (w.draft.some((x) => x.id !== id && x.allDay && x.groupId === (to.groupId || l.groupId) && x.day === +to.day)) throw new Error('В этот день у группы П/О или П/П на весь день — пару сюда поставить нельзя');
      l.groupId = to.groupId || l.groupId; l.day = +to.day; l.start = to.start; l.end = slotEnd(g, to.start, settings.lessonMinutes);
      l.pair = (g && g.slots ? g.slots.indexOf(to.start) + 1 : 0) || l.pair;
      if (target) { Object.assign(target, from); const g0 = dir.groups.find((x) => x.id === from.groupId); target.end = slotEnd(g0, from.start, settings.lessonMinutes); }
      return { swapped: !!target };
    });
  }

  async clearDraft(weekId, groupIds) {
    const set = groupIds && groupIds.length ? new Set(groupIds) : null;
    return this._mutate(weekId, 'Очистка черновика', (w) => { w.draft = set ? w.draft.filter((l) => !set.has(l.groupId) || l.locked) : w.draft.filter((l) => l.locked); return { ok: true }; });
  }

  async resetToPublished(weekId) {
    const pub = await this._published(weekId);
    if (!pub) throw new Error('Нет опубликованной версии');
    return this._mutate(weekId, 'Сброс к опубликованной', (w) => { w.draft = deepClone(pub.lessons); return { ok: true }; });
  }

  async copyWeek(fromWeek, toWeek, source = 'published') {
    let lessons;
    if (source === 'published') { const p = await this._published(fromWeek); lessons = p ? p.lessons : null; }
    if (!lessons) lessons = (await this._week(fromWeek)).draft;
    // копируем «как по плану» (без отмен и замен); П/П и каникулы — по графику той недели, куда копируем
    const [dir, settings] = [await this.dir(), await this.settings()];
    const withGraph = new Set(dir.groups.filter(hasGraph).map((g) => g.id));
    const base = lessons.filter((l) => !(l.allDay && l.kind === 'practice' && (withGraph.has(l.groupId) || l.source === 'graph'))).map((l) => ({ ...restoreOriginal(deepClone(l)), id: uid('L'), source: 'copy' }));
    return this._mutate(toWeek, `Копия недели ${fromWeek}`, (w) => {
      const r = this._applyGraph(keepLocked(w.draft, base), dir, settings, toWeek);
      w.draft = r.lessons;
      return { count: w.draft.length, kept: w.draft.filter((l) => l.locked).length };
    });
  }

  async undo(weekId) {
    return this._with('week:' + weekId, async () => {
      const w = await this._week(weekId);
      const h = (w.history || []).pop();
      if (!h) throw new Error('Нечего отменять');
      w.draft = h.lessons;
      await this._saveWeek(w);
      return { label: h.label };
    });
  }

  // ---------- публикация ----------
  async publishPreview(weekId) {
    const [w, dir, settings] = await Promise.all([this._week(weekId), this.dir(), this.settings()]);
    const pub = await this._published(weekId, w);
    const d = diffLessons(pub ? pub.lessons : [], w.draft);
    const conflicts = validate(w.draft, dir, settings, weekId);
    return { diff: d, conflicts: conflictSummary(conflicts), errors: conflicts.filter((c) => c.severity === 'error').slice(0, 30), prevVersion: pub ? pub.version : null };
  }

  async publish(weekId, { note = '', force = false, by = '' } = {}) {
    const dir = await this._dirFor(weekId), settings = await this.settings();
    return this._with('week:' + weekId, async () => {
      const w = await this._week(weekId);
      const errs = validate(w.draft, dir, settings, weekId).filter((c) => c.severity === 'error');
      if (errs.length && !force) { const e = new Error(`Есть ${errs.length} конфликт(ов). Исправьте или опубликуйте принудительно.`); e.code = 'CONFLICTS'; throw e; }
      const pub = await this._published(weekId, w);
      const d = diffLessons(pub ? pub.lessons : [], w.draft);
      if (pub && !d.total) throw new Error('Изменений нет — публиковать нечего');
      const version = ((w.versions || []).slice(-1)[0] || { version: 0 }).version + 1;
      await this.store.set(`ver:${weekId}:${version}`, { lessons: deepClone(w.draft) });
      w.versions = w.versions || [];
      w.versions.push({ version, publishedAt: new Date().toISOString(), note, by, count: w.draft.length, changes: { added: d.added.length, removed: d.removed.length, changed: d.changed.length } });
      await this._saveWeek(w);
      this._log('publish', `Опубликовано v${version}${note ? ' — ' + note : ''}: ${d.total} изменений`, weekId);
      return { version, changes: d.total };
    });
  }

  // ---------- архив: как реально прошли занятия ----------
  async _archIndex() { return { weeks: {}, ...((await this.store.get('archive')) || {}) }; }
  async _archWeek(weekId) { return ((await this.store.get('archive__' + weekId)) || { weekId, lessons: [] }); }
  async _archAllWeeks() { const ix = await this._archIndex(); const out = []; for (const wid of Object.keys(ix.weeks).sort()) out.push(await this._archWeek(wid)); return out; }
  async _archSave(weekId, lessons, ix, src) {
    lessons.sort((a, b) => a.date.localeCompare(b.date) || String(a.group).localeCompare(String(b.group)) || (a.pair || 0) - (b.pair || 0));
    ix = ix || (await this._archIndex());
    if (!lessons.length) { delete ix.weeks[weekId]; await this.store.del?.('archive__' + weekId); }
    else {
      await this.store.set('archive__' + weekId, { weekId, lessons });
      const prev = ix.weeks[weekId] || {};
      ix.weeks[weekId] = { ...archiveStats(lessons), src: [...new Set(lessons.map((l) => l.src))], updatedAt: new Date().toISOString(), importedAt: prev.importedAt || new Date().toISOString(), edited: prev.edited || false };
    }
    return ix;
  }
  // прочитанные часы из архива для недели weekId
  async _archTaught(weekId, settings) {
    if (settings.archiveAsTaught === false) return null;
    const ix = await this._archIndex(), y0 = isoDate(new Date(eduYearBounds(weekId).start.getTime() - 7 * 86400000)); // прошлый учебный год в счёт этого не идёт
    const ws = Object.keys(ix.weeks).filter((w) => w > y0).sort();
    if (!ws.length) return null;
    const lastWeek = ws[ws.length - 1];
    const next = addDaysIso(lastWeek, 7);
    const asOf = weekId < next ? weekId : next;
    const weeks = [];
    for (const w of ws) if (w < asOf) weeks.push(await this._archWeek(w));
    const groups = new Set();
    for (const w of ws) for (const gid of ix.weeks[w].groups || []) groups.add(gid);
    if (!groups.size) for (const w of weeks) for (const l of w.lessons) if (l.groupId) groups.add(l.groupId);
    const gm = new Map((await this.dir()).groups.map((g) => [g.id, g]));
    const hoursOf = (l) => (l.kind === 'practice' && gm.has(l.groupId) ? practiceHoursOf(gm.get(l.groupId), settings, l.date) : +l.hours || 0);
    return { hours: hoursByRow(weeks, asOf, hoursOf), asOf, lastWeek, groups };
  }
  async _archMatcher() { return makeMatcher(await this.dir(), await this._activeLoad(await this.settings())); }

  // Загрузка: format = paper (JSON), rows (лист Excel), kundoluk (ответ Kundoluk за неделю)
  // mode: replace — заменить эти недели целиком; missing — только недели, которых ещё нет в архиве
  async archiveImport({ format, data, weekId, mode = 'replace' } = {}) {
    let raw;
    if (format === 'paper') raw = parsePaperJson(data);
    else if (format === 'rows') raw = parseArchiveRows(data);
    else if (format === 'kundoluk') raw = parseKdWeek(data, weekId);
    else { const e = new Error('Неизвестный формат'); e.status = 400; throw e; }
    const src = format === 'kundoluk' ? 'kundoluk' : 'paper';
    const m = await this._archMatcher();
    const lessons = toArchiveLessons(raw, m, src);
    const byWeek = new Map();
    for (const l of lessons) { const w = weekIdOf(parseIso(l.date)); if (!byWeek.has(w)) byWeek.set(w, []); byWeek.get(w).push(l); }
    if (format === 'kundoluk' && weekId && !byWeek.has(weekId)) byWeek.set(weekId, []);
    let ix = await this._archIndex();
    const done = [], skipped = [];
    for (const [w, ls] of [...byWeek].sort()) {
      if (mode === 'missing' && ix.weeks[w]) { skipped.push(w); continue; }
      if (!ls.length && format === 'kundoluk') { skipped.push(w); continue; }
      for (const l of ls) l.groupsIdx = undefined;
      ix = await this._archSave(w, ls, ix, src);
      ix.weeks[w].groups = [...new Set(ls.map((l) => l.groupId).filter(Boolean))];
      done.push({ weekId: w, lessons: ls.length });
    }
    if (raw.length && format === 'paper') ix.period = [raw.reduce((a, l) => (l.date < a ? l.date : a), raw[0].date), raw.reduce((a, l) => (l.date > a ? l.date : a), raw[0].date)];
    await this.store.set('archive', ix);
    const st = archiveStats(done.length ? lessons.filter((l) => done.some((d) => weekIdOf(parseIso(l.date)) === d.weekId)) : []);
    this._log('archive', `Архив: ${format === 'kundoluk' ? 'из Kundoluk' : 'из файла'} — недель ${done.length}, занятий ${st.lessons}, часов ${st.hours}${skipped.length ? `, пропущено недель ${skipped.length}` : ''}`);
    return { weeks: done, skipped, ...st, unmatched: await this.archiveUnmatched() };
  }

  // после загрузки групп/преподавателей/нагрузки из Kundoluk — пересвязать архив (он мог быть загружен раньше)
  async archiveAutoRematch() {
    const ix = await this._archIndex();
    const ws = Object.values(ix.weeks);
    if (!ws.length) return null;
    const d = await this.dir();
    const sig = [d.groups.length, d.teachers.length, (await this.loadRows()).length, Object.keys(d.teacherAliases || {}).length].join('|');
    const bad = ws.some((w) => w.noGroup || w.noTeacher || w.noRow);
    if (!bad || ix.matchSig === sig || !d.groups.length) return null;
    const r = await this._with('archive', () => this._archRematchAll());
    const ix2 = await this._archIndex(); ix2.matchSig = sig; await this.store.set('archive', ix2);
    if (r.changed) this._log('archive', `Архив пересвязан со справочником: изменено ${r.changed}`);
    return r;
  }
  async archiveList() {
    await this.archiveAutoRematch();
    const ix = await this._archIndex();
    const weeks = Object.entries(ix.weeks).sort(([a], [b]) => a.localeCompare(b)).map(([weekId, x]) => ({ weekId, ...x }));
    const tot = weeks.reduce((a, w) => ({ lessons: a.lessons + w.lessons, hours: a.hours + w.hours, teacherHours: a.teacherHours + (w.teacherHours ?? w.hours), noGroup: a.noGroup + w.noGroup, noTeacher: a.noTeacher + w.noTeacher, noRow: a.noRow + w.noRow }), { lessons: 0, hours: 0, teacherHours: 0, noGroup: 0, noTeacher: 0, noRow: 0 });
    return { weeks, total: tot, period: ix.period || (weeks.length ? [weeks[0].weekId, addDaysIso(weeks[weeks.length - 1].weekId, 5)] : null), asTaught: (await this.settings()).archiveAsTaught !== false };
  }
  async archiveWeek(weekId) { return this._archWeek(weekId); }

  // что не сопоставилось: имена преподавателей, группы, предметы (по группе) — со счётчиками
  async archiveUnmatched() {
    const t = new Map(), g = new Map(), sj = new Map();
    const d = await this.dir();
    const gm = new Map(d.groups.map((x) => [x.id, x]));
    for (const w of await this._archAllWeeks()) for (const l of w.lessons) {
      if (!l.groupId) g.set(l.group, (g.get(l.group) || 0) + 1);
      if (!l.teacherIds.length && l.teacher && l.kind !== 'practice') { const x = t.get(l.teacher) || { name: l.teacher, count: 0, hours: 0 }; x.count++; x.hours += l.hours; t.set(l.teacher, x); }
      if (l.groupId && !l.loadRowId) { const k = l.groupId + '|' + (l.subjectFull || l.subject); const x = sj.get(k) || { groupId: l.groupId, group: (gm.get(l.groupId) || {}).code || l.group, subject: l.subjectFull || l.subject, count: 0, hours: 0 }; x.count++; x.hours += l.hours; sj.set(k, x); }
    }
    return { teachers: [...t.values()].sort((a, b) => b.hours - a.hours), groups: [...g].map(([name, count]) => ({ name, count })), subjects: [...sj.values()].sort((a, b) => a.group.localeCompare(b.group) || b.hours - a.hours) };
  }

  // правка недели архива: upsert — занятия (новые или изменённые), remove — id
  async archiveEdit(weekId, { upsert = [], remove = [] } = {}) {
    return this._with('archive', async () => {
      const w = await this._archWeek(weekId);
      const d = await this.dir();
      const load = await this._activeLoad(await this.settings());
      const rm = new Set(remove);
      // удаляем и «половинки» совместных занятий
      for (const l of w.lessons) if (rm.has(l.jointOf)) rm.add(l.id);
      let lessons = w.lessons.filter((l) => !rm.has(l.id));
      for (const u of upsert) {
        const date = String(u.date || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || weekIdOf(parseIso(date)) !== weekId) { const e = new Error('Дата занятия должна быть в этой неделе'); e.status = 400; throw e; }
        const g = d.groups.find((x) => x.id === u.groupId);
        const r = u.loadRowId ? load.find((x) => x.id === u.loadRowId) : null;
        const t = (u.teacherIds || []).map((id) => d.teachers.find((x) => x.id === id)).filter(Boolean);
        const prev = lessons.find((l) => l.id === u.id);
        const base = prev || { id: uid('A'), src: 'manual', note: '' };
        const nl = { ...base, date, day: dayOfIso(date), pair: +u.pair || 0, groupId: g ? g.id : null, group: g ? g.code : u.group || base.group || '',
          subject: r ? r.subject : clean(u.subject) || base.subject, subjectFull: r ? r.subjectFull || r.subject : clean(u.subject) || base.subjectFull, kind: r ? r.kind : u.kind || base.kind || 'lesson',
          loadRowId: r ? r.id : null, teacherIds: t.map((x) => x.id), teacher: t.length ? t.map((x) => x.short).join(', ') : clean(u.teacher) || base.teacher || '', hours: +u.hours || 2,
          room: clean(u.room || ''), cancelled: !!u.cancelled, manualTeacher: true, manualRow: !!r, edited: true };
        if (prev) lessons = lessons.map((l) => (l.id === prev.id ? nl : l)); else lessons.push(nl);
        // совместное занятие второй группы — переносится вместе с основным
        for (const j of lessons) if (j.jointOf === nl.id) Object.assign(j, { date: nl.date, day: nl.day, pair: nl.pair, hours: nl.hours, teacherIds: nl.teacherIds, teacher: nl.teacher, cancelled: nl.cancelled, edited: true });
      }
      const ix = await this._archSave(weekId, lessons);
      if (ix.weeks[weekId]) { ix.weeks[weekId].edited = true; ix.weeks[weekId].groups = [...new Set(lessons.map((l) => l.groupId).filter(Boolean))]; }
      await this.store.set('archive', ix);
      this._log('archive', `Архив ${weekLabel(weekId)}: изменено ${upsert.length}, удалено ${remove.length}`, weekId);
      return { weekId, lessons };
    });
  }

  // «это тот же преподаватель / группа / предмет» → запомнить и пересопоставить весь архив
  async archiveMap({ kind, from, to, groupId } = {}) {
    return this._with('archive', async () => {
      await this._with('dir', async () => {
        const d = await this.dir();
        if (kind === 'teacher') { d.teacherAliases = { ...(d.teacherAliases || {}), [from]: to }; }
        else if (kind === 'group') { d.groupAliases = { ...(d.groupAliases || {}), [from]: to }; }
        else if (kind === 'subject') { d.archiveSubjectMap = { ...(d.archiveSubjectMap || {}), [groupId + '|' + clean(from).toLowerCase()]: to }; }
        else { const e = new Error('kind: teacher | group | subject'); e.status = 400; throw e; }
        await this._saveDir(d);
      });
      const r = await this._archRematchAll();
      this._log('archive', `Архив: соответствие «${from}» сохранено, пересопоставлено ${r.changed}`);
      return r;
    });
  }
  async _archRematchAll() {
    const m = await this._archMatcher();
    let ix = await this._archIndex(), changed = 0;
    for (const wid of Object.keys(ix.weeks).sort()) {
      const w = await this._archWeek(wid);
      const c = rematch(w.lessons, m);
      if (c) { changed += c; ix = await this._archSave(wid, w.lessons, ix); ix.weeks[wid].groups = [...new Set(w.lessons.map((l) => l.groupId).filter(Boolean))]; }
    }
    await this.store.set('archive', ix);
    return { changed, unmatched: await this.archiveUnmatched() };
  }
  async archiveRematch() { return this._with('archive', () => this._archRematchAll()); }

  // массово: преподаватель A → B (в периоде, по группе/предмету)
  async archiveReplaceTeacher({ from, to, groupId, loadRowId, dateFrom, dateTo } = {}) {
    return this._with('archive', async () => {
      const d = await this.dir();
      const tt = d.teachers.find((x) => x.id === to);
      if (!tt) { const e = new Error('Выберите, кем заменить'); e.status = 400; throw e; }
      let ix = await this._archIndex(), n = 0;
      for (const wid of Object.keys(ix.weeks).sort()) {
        const w = await this._archWeek(wid); let c = 0;
        for (const l of w.lessons) {
          const isFrom = from.startsWith('raw:') ? (!l.teacherIds.length && l.teacher === from.slice(4)) : l.teacherIds.includes(from);
          if (!isFrom || (groupId && l.groupId !== groupId) || (loadRowId && l.loadRowId !== loadRowId) || (dateFrom && l.date < dateFrom) || (dateTo && l.date > dateTo)) continue;
          l.teacherIds = l.teacherIds.filter((x) => x !== from).concat(tt.id).filter((x, i, a) => a.indexOf(x) === i); l.teacher = tt.short; l.manualTeacher = true; l.edited = true; c++;
        }
        if (c) { n += c; ix = await this._archSave(wid, w.lessons, ix); ix.weeks[wid].edited = true; }
      }
      await this.store.set('archive', ix);
      this._log('archive', `Архив: преподаватель заменён на ${tt.short} в ${n} занятиях`);
      return { changed: n };
    });
  }

  async archiveDeleteWeeks(weekIds = []) {
    return this._with('archive', async () => {
      let ix = await this._archIndex();
      for (const w of weekIds) ix = await this._archSave(w, [], ix);
      await this.store.set('archive', ix);
      this._log('archive', `Архив: удалено недель ${weekIds.length}`);
      return { deleted: weekIds.length };
    });
  }

  // ---------- анкеты по архиву: заполнить за преподавателей то, что видно из бумажного расписания ----------
  // apply — сразу применить явку и «пар в день» (как будто ответил завуч); исправления нагрузки — на проверку.
  // Анкеты, которые преподаватель уже отправил сам, не трогаем (overwrite — трогаем).
  async archiveFillSurveys({ apply = true, overwrite = false } = {}) {
    const weeks = await this._archAllWeeks();
    if (!weeks.length) { const e = new Error('Архив пуст — сначала загрузите бумажное расписание'); e.status = 400; throw e; }
    await this.surveyLinks(); // токены всем
    const d = await this.dir(), settings = await this.settings();
    const load = await this._activeLoad(settings);
    const tm = new Map(d.teachers.map((t) => [t.id, t])), gm = new Map(d.groups.map((g) => [g.id, g]));
    const ix = await this._archIndex();
    const period = ix.period || [weeks[0].weekId, addDaysIso(weeks[weeks.length - 1].weekId, 5)];
    const nW = weeks.length;
    // факты по преподавателю
    const F = new Map();
    const f0 = (id) => { if (!F.has(id)) F.set(id, { lessons: 0, hours: 0, day: [0, 0, 0, 0, 0, 0], perDate: new Map(), rows: new Map(), extra: new Map() }); return F.get(id); };
    const rowTeachers = new Map();
    for (const w of weeks) for (const l of w.lessons) {
      if (l.cancelled) continue;
      for (const tid of l.teacherIds) {
        const f = f0(tid);
        if (!l.jointOf) { f.lessons++; f.hours += +l.hours || 0; f.day[l.day]++; f.perDate.set(l.date, (f.perDate.get(l.date) || new Set()).add(l.pair + '|' + (l.hours >= 6 ? 'D' : ''))); }
        if (l.loadRowId) { f.rows.set(l.loadRowId, (f.rows.get(l.loadRowId) || 0) + (+l.hours || 0)); if (!rowTeachers.has(l.loadRowId)) rowTeachers.set(l.loadRowId, new Map()); rowTeachers.get(l.loadRowId).set(tid, (rowTeachers.get(l.loadRowId).get(tid) || 0) + (+l.hours || 0)); }
        else if (l.groupId && l.kind !== 'practice') { const k = l.groupId + '|' + (l.subjectFull || l.subject); f.extra.set(k, (f.extra.get(k) || 0) + (+l.hours || 0)); }
      }
    }
    const sv = await this._surveys();
    let filled = 0, applied = 0, skipped = 0, reviews = 0;
    for (const t of d.teachers.filter((x) => x.surveyToken)) {
      const f = F.get(t.id);
      const mineRows = load.filter((r) => (r.teacherIds || []).includes(t.id));
      if (!f && !mineRows.length) continue;
      const prev = sv.byTeacher[t.id] || {};
      if (prev.submittedAt && !overwrite) { skipped++; continue; }
      // явка: дни, в которые не вёл ни разу (нужно ≥ 8 занятий и ≥ 4 недели, иначе не судим)
      const hasAvail = (t.avail || []).some(Boolean);
      const avail = hasAvail ? (t.avail || []).slice(0, 6) : [0, 1, 2, 3, 4, 5].map((i) => (f && nW >= 4 && f.lessons >= 8 && !f.day[i] ? 'off' : null));
      const maxPairs = f ? Math.max(0, ...[...f.perDate.values()].map((x) => [...x].filter((y) => !y.endsWith('D')).length)) : 0;
      const rows = mineRows.map((r) => {
        const h = f ? f.rows.get(r.id) || 0 : 0;
        const others = [...(rowTeachers.get(r.id) || new Map())].filter(([x]) => x !== t.id).sort((a, b) => b[1] - a[1]);
        const notMine = !h && others.length && others[0][1] >= 6;
        return { rowId: r.id, wrong: notMine ? 'not-mine' : 'ok', taught: '', hours: '', note: notMine ? `по бумажному расписанию вёл(а) ${(tm.get(others[0][0]) || {}).short} (${others[0][1]} ч)` : '', subgroups: !!r.subgroup };
      });
      const missing = [], vacancies = [];
      if (f) {
        for (const [rid, h] of f.rows) {
          const r = load.find((x) => x.id === rid); if (!r || (r.teacherIds || []).includes(t.id) || r.kind === 'practice') continue;
          if (!(r.teacherIds || []).length) vacancies.push(r.id);
          else if (h >= 6) missing.push({ groupId: r.groupId, subject: r.subject, hours: '', note: `по бумаге вёл(а) ${h} ч, а в нагрузке — ${(r.teacherIds || []).map((x) => (tm.get(x) || {}).short).join(', ')}`, fromArchive: true });
        }
        for (const [k, h] of f.extra) { const [gid, subj] = [k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)]; if (h >= 4) missing.push({ groupId: gid, subject: subj, hours: '', note: `по бумаге ${h} ч за ${dmyR(period[0])}–${dmyR(period[1])}, строки нагрузки нет`, fromArchive: true }); }
      }
      const offTxt = avail.map((a, i) => (a === 'off' ? DAYS_SHORT_RU[i] : null)).filter(Boolean);
      const note = f ? `Заполнено по бумажному расписанию ${dmyR(period[0])}–${dmyR(period[1])}: ${f.lessons} занятий, ${f.hours} ч${offTxt.length ? `; ни разу не вели в ${offTxt.join(', ')}` : ''}${maxPairs ? `; максимум ${maxPairs} пар в день` : ''}.` : 'По бумажному расписанию занятий не найдено.';
      const answers = { avail, maxPerDay: maxPairs && !t.maxPerDay ? Math.max(maxPairs, settings.defaultMaxPerDay || 4) : t.maxPerDay || null, rows, poDays: [], missing, vacancies, room: t.room || '', canSubjects: t.canSubjects || [], comment: '' };
      if (apply) {
        const r = await this.surveySubmit(t.surveyToken, answers, { fromArchive: true });
        reviews += r.review; applied++;
      }
      const sv2 = await this._surveys();
      sv2.byTeacher[t.id] = { ...(sv2.byTeacher[t.id] || {}), answers, prefilledAt: new Date().toISOString(), prefillNote: note, prefillApplied: !!apply };
      await this.store.set('surveys', sv2);
      filled++;
    }
    this._log('survey', `Анкеты заполнены по архиву: ${filled}${apply ? `, применено ${applied}, на проверку ${reviews}` : ''}${skipped ? `, не трогали (ответили сами) ${skipped}` : ''}`);
    return { filled, applied, skipped, reviews };
  }

  // ---------- неделя архива → черновик (как основа для дальнейшей работы) ----------
  async archiveToDraft(archWeekId, targetWeekId, { groupIds = null, mode = 'replace' } = {}) {
    const aw = await this._archWeek(archWeekId);
    if (!aw.lessons.length) { const e = new Error('Неделя архива пуста'); e.status = 400; throw e; }
    const d = await this.dir(), settings = await this.settings();
    const gm = new Map(d.groups.map((g) => [g.id, g]));
    const out = [], skipped = [];
    const allDayDone = new Set();
    for (const l of aw.lessons) {
      // вторая группа совместного занятия добавляется вместе с основным (ниже)
      if (l.jointOf || l.cancelled || !l.groupId || (groupIds && !groupIds.includes(l.groupId))) continue;
      const g = gm.get(l.groupId); if (!g) continue;
      if (l.hours >= 6) {
        const k = l.groupId + '|' + l.day; if (allDayDone.has(k)) continue; allDayDone.add(k);
        out.push({ id: uid('L'), groupId: l.groupId, day: l.day, start: null, end: null, pair: 0, allDay: true, subject: l.subject, subjectFull: l.subjectFull, kind: l.kind === 'lesson' ? 'training' : l.kind, teacherIds: l.kind === 'practice' ? [] : l.teacherIds, room: l.room || '', subgroup: 0, loadRowId: l.loadRowId, locked: false, source: 'archive' });
        continue;
      }
      const slots = g.slots || [];
      const start = l.start && slots.includes(l.start) ? l.start : slots[(l.pair || 1) - 1];
      if (!start) { skipped.push(`${g.code} ${DAYS_SHORT_RU[l.day]} ${l.pair} пара`); continue; }
      out.push({ id: uid('L'), groupId: l.groupId, day: l.day, start, end: slotEnd(g, start, settings.lessonMinutes || 80), pair: slots.indexOf(start) + 1, subject: l.subject, subjectFull: l.subjectFull, kind: l.kind, teacherIds: l.teacherIds, room: l.room || '', subgroup: l.subgroup || 0, loadRowId: l.loadRowId, locked: false, source: 'archive' });
      // совместное: вторая группа — тот же урок
      const j = aw.lessons.find((x) => x.jointOf === l.id);
      if (j && j.groupId && gm.get(j.groupId) && (!groupIds || groupIds.includes(j.groupId))) { const g2 = gm.get(j.groupId); const st2 = (g2.slots || [])[(l.pair || 1) - 1] || start; out.push({ ...out[out.length - 1], id: uid('L'), groupId: j.groupId, start: st2, end: slotEnd(g2, st2, settings.lessonMinutes || 80), loadRowId: j.loadRowId, subject: j.subject }); }
    }
    await this._mutate(targetWeekId, `Из архива: ${weekLabel(archWeekId)}`, (w) => {
      if (mode === 'replace') w.draft = w.draft.filter((x) => x.locked || (groupIds && !groupIds.includes(x.groupId)));
      w.draft.push(...out);
      return {};
    });
    return { lessons: out.length, skipped };
  }

  // ---------- архив по группе: все недели, предметы против нагрузки, проблемы ----------
  async archiveGroup(groupId) {
    const d = await this.dir(), settings = await this.settings();
    const rawName = String(groupId).startsWith('raw:') ? String(groupId).slice(4) : null;
    const g = rawName ? { id: groupId, code: rawName, name: 'нет в справочнике — загрузите группы из Kundoluk', slots: [], ends: [] } : d.groups.find((x) => x.id === groupId);
    if (!g) { const e = new Error('Группа не найдена'); e.status = 404; throw e; }
    const tm = new Map(d.teachers.map((t) => [t.id, t]));
    const load = rawName ? [] : (await this._activeLoad(settings)).filter((r) => r.groupId === groupId);
    const weeks = await this._archAllWeeks();
    const lessons = [];
    const mine = (l) => (rawName ? !l.groupId && l.group === rawName : l.groupId === groupId);
    for (const w of weeks) for (const l of w.lessons) if (mine(l)) lessons.push({ ...l, weekId: w.weekId });
    // по предметам: нагрузка ↔ архив
    const byRow = new Map(), extra = new Map();
    for (const l of lessons) {
      if (l.cancelled) continue;
      if (l.loadRowId) { const x = byRow.get(l.loadRowId) || { hours: 0, lessons: 0, teachers: new Map(), first: l.date, last: l.date }; x.hours += +l.hours || 0; x.lessons++; for (const t of l.teacherIds) x.teachers.set(t, (x.teachers.get(t) || 0) + (+l.hours || 0)); if (!l.teacherIds.length && l.teacher) x.teachers.set('raw:' + l.teacher, (x.teachers.get('raw:' + l.teacher) || 0) + (+l.hours || 0)); if (l.date < x.first) x.first = l.date; if (l.date > x.last) x.last = l.date; byRow.set(l.loadRowId, x); }
      else { const k = l.subjectFull || l.subject; const x = extra.get(k) || { subject: k, hours: 0, lessons: 0, teachers: new Set() }; x.hours += +l.hours || 0; x.lessons++; x.teachers.add(l.teacherIds.length ? (tm.get(l.teacherIds[0]) || {}).short : l.teacher); extra.set(k, x); }
    }
    const tn = (k) => (k.startsWith('raw:') ? '⚠ ' + k.slice(4) : (tm.get(k) || {}).short || '?');
    const subjects = load.map((r) => {
      const x = byRow.get(r.id);
      const tIds = r.teacherIds || [];
      const actual = x ? [...x.teachers].sort((a, b) => b[1] - a[1]) : [];
      return { rowId: r.id, subject: r.subject, subjectFull: r.subjectFull || r.subject, kind: r.kind, subgroup: r.subgroup || 0, hoursYear: r.hoursYear || 0, hours: x ? x.hours : 0, lessons: x ? x.lessons : 0,
        loadTeachers: tIds.map((t) => (tm.get(t) || {}).short).filter(Boolean), actualTeachers: actual.map(([k, h]) => ({ name: tn(k), hours: h })),
        teacherMismatch: actual.length > 0 && !actual.some(([k]) => tIds.includes(k)), first: x ? x.first : null, last: x ? x.last : null };
    }).sort((a, b) => (a.kind === 'lesson' ? 0 : 1) - (b.kind === 'lesson' ? 0 : 1) || a.subject.localeCompare(b.subject, 'ru'));
    // проблемы группы: окна в порядке пар, два занятия одновременно, преподаватель в двух группах в ту же пару
    const problems = [];
    const byDate = new Map();
    for (const l of lessons) { if (l.hours >= 6) continue; if (!byDate.has(l.date)) byDate.set(l.date, []); byDate.get(l.date).push(l); }
    const gm = new Map(d.groups.map((x) => [x.id, x]));
    const lm = settings.lessonMinutes || 80;
    const ov = [];
    for (const w of weeks) for (const o of this._archOverlaps(w.lessons, gm, lm)) if (o.ls.some(mine)) ov.push(o);
    for (const o of ov) {
      const mineL = o.ls.find(mine), other = o.ls.filter((l) => !mine(l));
      if (!mineL || !other.length) continue;
      const same = other.every((x) => (x.subjectFull || x.subject).toLowerCase() === (mineL.subjectFull || mineL.subject).toLowerCase()) && other.every((x) => x.pair === mineL.pair);
      problems.push({ date: mineL.date, kind: same ? 'stream' : 'teacher', text: same ? `${mineL.pair}-я пара: ${mineL.subjectPaper || mineL.subject} вместе с ${other.map((x) => (gm.get(x.groupId) || {}).code || x.group).join(', ')} (${(tm.get(o.teacherId) || {}).short}) — похоже на поток` : `${mineL.pair}-я пара (${((gm.get(groupId) || {}).slots || [])[mineL.pair - 1] || ''}): ${(tm.get(o.teacherId) || {}).short} в это же время ведёт ${other.map((x) => `${x.subjectPaper || x.subject} у ${(gm.get(x.groupId) || {}).code || x.group} (${x.pair}-я пара)`).join(', ')} — накладка` });
    }
    for (const [date, ls] of [...byDate].sort()) {
      const pairs = [...new Set(ls.map((l) => l.pair))].sort((a, b) => a - b);
      const holes = pairs.length ? pairs[pairs.length - 1] - pairs[0] + 1 - pairs.length : 0;
      if (holes) problems.push({ date, kind: 'window', text: `окно: пары ${pairs.join(', ')}` });
      if (pairs.length && pairs[0] > 1) problems.push({ date, kind: 'late', text: `начинается с ${pairs[0]}-й пары` });
      const cnt = new Map(); for (const l of ls) if (!l.subgroup) cnt.set(l.pair, (cnt.get(l.pair) || 0) + 1);
      for (const [p, n] of cnt) if (n > 1) problems.push({ date, kind: 'double', text: `${p}-я пара: ${n} занятия одновременно` });
      if (ls.some((l) => !l.teacherIds.length)) problems.push({ date, kind: 'noTeacher', text: `преподаватель не найден: ${[...new Set(ls.filter((l) => !l.teacherIds.length).map((l) => l.teacher || '—'))].join(', ')}` });
    }
    problems.sort((x, y) => x.date.localeCompare(y.date));
    const weekHours = weeks.map((w) => ({ weekId: w.weekId, hours: lessons.filter((l) => l.weekId === w.weekId && !l.cancelled).reduce((a, l) => a + (+l.hours || 0), 0), pp: lessons.some((l) => l.weekId === w.weekId && l.kind === 'practice') }));
    return { group: { id: g.id, code: g.code, name: g.name || g.program || '', section: g.section || '', slots: g.slots || [], ends: g.ends || [], bellName: g.bellName || '' },
      lessons, subjects, extra: [...extra.values()].map((x) => ({ ...x, teachers: [...x.teachers].filter(Boolean) })), problems, weekHours,
      totals: { hours: lessons.filter((l) => !l.cancelled).reduce((a, l) => a + (+l.hours || 0), 0), lessons: lessons.length } };
  }
  // время занятия архива по звонкам его группы (у 1 и 2 смены «1-я пара» — разное время)
  _archSpan(l, g, lm) {
    if (l.start) { const st = toMin(l.start); return [st, l.end ? toMin(l.end) : st + lm]; }
    const t = g && (g.slots || [])[(l.pair || 1) - 1];
    if (!t) return [10000 + (l.pair || 0) * 100, 10000 + (l.pair || 0) * 100 + 90];
    return [toMin(t), toMin(slotEnd(g, t, lm))];
  }
  // группы одновременных занятий одного преподавателя в один день (по реальному времени)
  _archOverlaps(lessons, gm, lm) {
    const by = new Map();
    for (const l of lessons) if (!l.jointOf && l.hours < 6 && !l.cancelled) for (const t of l.teacherIds) { const k = t + '|' + l.date; if (!by.has(k)) by.set(k, []); by.get(k).push(l); }
    const out = [];
    for (const [k, ls] of by) {
      if (ls.length < 2) continue;
      const sp = ls.map((l) => ({ l, s: this._archSpan(l, gm.get(l.groupId), lm) })).sort((a, b) => a.s[0] - b.s[0]);
      let cur = [sp[0]], end = sp[0].s[1];
      const flush = () => { if (cur.length > 1 && new Set(cur.map((x) => x.l.groupId || 'raw:' + x.l.group)).size > 1) out.push({ teacherId: k.split('|')[0], ls: cur.map((x) => x.l) }); };
      for (const x of sp.slice(1)) { if (x.s[0] < end) { cur.push(x); end = Math.max(end, x.s[1]); } else { flush(); cur = [x]; end = x.s[1]; } }
      flush();
    }
    return out;
  }
  // список групп архива со сводкой
  async archiveGroups() {
    const d = await this.dir();
    const ix = await this._archIndex();
    const stat = new Map();
    const rawStat = new Map();
    for (const wid of Object.keys(ix.weeks)) { const w = await this._archWeek(wid); for (const l of w.lessons) { if (!l.groupId) { const x = rawStat.get(l.group) || { hours: 0, lessons: 0, bad: 0 }; if (!l.cancelled) x.hours += +l.hours || 0; x.lessons++; x.bad++; rawStat.set(l.group, x); continue; } const x = stat.get(l.groupId) || { hours: 0, lessons: 0, bad: 0 }; if (!l.cancelled) x.hours += +l.hours || 0; x.lessons++; if (!l.teacherIds.length || !l.loadRowId) x.bad++; stat.set(l.groupId, x); } }
    const known = d.groups.filter((g) => stat.has(g.id)).map((g) => ({ id: g.id, code: g.code, section: g.section || 'Прочие группы', sectionOrder: g.sectionOrder ?? 99, ...stat.get(g.id) }));
    const raw = [...rawStat].map(([name, x]) => ({ id: 'raw:' + name, code: name, section: 'Нет в справочнике (группы не загружены из Kundoluk)', sectionOrder: 999, raw: true, ...x }));
    return [...known, ...raw].sort((a, b) => a.sectionOrder - b.sectionOrder || a.code.localeCompare(b.code, 'ru', { numeric: true }));
  }
  // накладки во всём архиве: один преподаватель в одну пару в разных группах (не совместное)
  async archiveClashes() {
    const d = await this.dir(), lm = (await this.settings()).lessonMinutes || 80;
    const gm = new Map(d.groups.map((x) => [x.id, x])), tm = new Map(d.teachers.map((t) => [t.id, t]));
    const out = [];
    for (const w of await this._archAllWeeks()) {
      for (const o of this._archOverlaps(w.lessons, gm, lm)) {
        const ls = o.ls;
        const subj = [...new Set(ls.map((l) => (l.subjectFull || l.subject).toLowerCase()))];
        const sameTime = new Set(ls.map((l) => this._archSpan(l, gm.get(l.groupId), lm)[0])).size === 1;
        out.push({ weekId: w.weekId, date: ls[0].date, pair: ls[0].pair, pairs: ls.map((l) => l.pair), times: ls.map((l) => { const g = gm.get(l.groupId); return (g && (g.slots || [])[(l.pair || 1) - 1]) || ''; }), teacherId: o.teacherId, teacher: (tm.get(o.teacherId) || {}).short,
          groups: ls.map((l) => (gm.get(l.groupId) || {}).code || l.group), groupIds: ls.map((l) => l.groupId), ids: ls.map((l) => l.id), subjects: [...new Set(ls.map((l) => l.subjectPaper || l.subject))], kind: subj.length === 1 && sameTime ? 'stream' : 'clash' });
      }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.pair - b.pair);
  }

  // «это одно совместное занятие нескольких групп» (поток): часы преподавателю — один раз, накладкой не считается
  // items: [{weekId, ids}] или all: 'stream' — все случаи «один преподаватель, один предмет, одна пара»
  async archiveMarkJoint({ items = [], all = null } = {}) {
    if (all === 'stream') items = (await this.archiveClashes()).filter((x) => x.kind === 'stream').map((x) => ({ weekId: x.weekId, ids: x.ids }));
    return this._with('archive', async () => {
      const byW = new Map(); for (const it of items) { if (!byW.has(it.weekId)) byW.set(it.weekId, []); byW.get(it.weekId).push(it.ids); }
      let ix = await this._archIndex(), n = 0;
      for (const [wid, sets] of byW) {
        const w = await this._archWeek(wid);
        for (const ids of sets) {
          const ls = ids.map((id) => w.lessons.find((l) => l.id === id)).filter(Boolean).filter((l) => !l.jointOf);
          if (ls.length < 2) continue;
          const main = ls[0];
          for (const l of ls.slice(1)) { l.jointOf = main.id; l.jointWith = main.group; n++; }
        }
        ix = await this._archSave(wid, w.lessons, ix);
      }
      await this.store.set('archive', ix);
      if (n) this._log('archive', `Архив: отмечено совместных занятий ${n}`);
      return { changed: n };
    });
  }

  // ---------- что можно настроить по архиву ----------
  async archiveSuggest() {
    const d = await this.dir(), settings = await this.settings();
    const weeks = await this._archAllWeeks();
    if (!weeks.length) return { items: [] };
    const nW = weeks.length;
    const items = archiveFixes(weeks, await this._activeLoad(settings), { gm: new Map(d.groups.map((g) => [g.id, g])), tm: new Map(d.teachers.map((t) => [t.id, t])) }); // 0) ошибки предметов
    // в графике «без занятий», а по архиву в эту неделю группа училась
    const was = await this._archPractice(), paint = d.groups.map((g) => ({ groupId: g.id, weekIds: [...(was.get(g.id) || [])].filter(([w, ds]) => !ds.size && (g.practice || []).some((p) => p.kind === 'off' && p.from <= w && p.to >= addDaysIso(w, 5))).map(([w]) => w).sort() })).filter((x) => x.weekIds.length);
    if (paint.length) { const ws = [...new Set(paint.flatMap((x) => x.weekIds))].sort(); items.push({ id: 'off|' + ws.join(), kind: 'graph', paint, text: `В графике года «без занятий», а по архиву в эти недели учились: ${ws.map(weekLabel).join(', ')} — групп ${paint.length} → убрать «без занятий» с этих недель` }); }
    // 1) явка: в какие дни преподаватель ни разу не вёл (при ≥ 4 неделях архива)
    const days = new Map();
    for (const w of weeks) for (const l of w.lessons) for (const t of l.teacherIds) { if (!days.has(t)) days.set(t, [0, 0, 0, 0, 0, 0]); days.get(t)[l.day]++; }
    if (nW >= 4) for (const t of d.teachers) {
      const c = days.get(t.id); if (!c) continue;
      const total = c.reduce((a, b) => a + b, 0); if (total < 8) continue;
      const off = c.map((n, i) => (n === 0 ? i : -1)).filter((i) => i >= 0 && i < 6 && !((t.avail || [])[i] === 'off'));
      if (off.length && off.length < 5) items.push({ id: 'av|' + t.id, kind: 'avail', teacherId: t.id, days: off, text: `${t.short}: за ${nW} нед. ни разу не вёл в ${off.map((i) => DAYS_SHORT_RU[i]).join(', ')} → отметить «не приходит»` });
    }
    // 2) вакансии в нагрузке: строка без преподавателя, а в архиве её вёл один человек
    const load = await this._activeLoad(settings);
    const byRow = new Map();
    for (const w of weeks) for (const l of w.lessons) if (l.loadRowId) for (const t of l.teacherIds) { const k = l.loadRowId; if (!byRow.has(k)) byRow.set(k, new Map()); byRow.get(k).set(t, (byRow.get(k).get(t) || 0) + l.hours); }
    const gm = new Map(d.groups.map((g) => [g.id, g])), tm = new Map(d.teachers.map((t) => [t.id, t]));
    for (const r of load) {
      const m = byRow.get(r.id); if (!m) continue;
      const top = [...m].sort((a, b) => b[1] - a[1])[0];
      if (!(r.teacherIds || []).length) items.push({ id: 'vac|' + r.id, kind: 'vacancy', rowId: r.id, teacherId: top[0], text: `${(gm.get(r.groupId) || {}).code} ${r.subject}: в нагрузке вакансия, по архиву вёл ${(tm.get(top[0]) || {}).short} (${top[1]} ч) → назначить` });
      else if (!(r.teacherIds || []).includes(top[0]) && top[1] >= 8) items.push({ id: 'oth|' + r.id, kind: 'info', rowId: r.id, text: `${(gm.get(r.groupId) || {}).code} ${r.subject}: в нагрузке ${(r.teacherIds || []).map((x) => (tm.get(x) || {}).short).join(', ')}, а по архиву вёл ${(tm.get(top[0]) || {}).short} (${top[1]} ч) — проверьте в Kundoluk` });
    }
    // 3) дни П/П по датам (6 ч «практика») → период графика группы
    const pp = new Map();
    for (const w of weeks) for (const l of w.lessons) if (l.groupId && l.kind === 'practice') { if (!pp.has(l.groupId)) pp.set(l.groupId, new Set()); pp.get(l.groupId).add(l.date); }
    for (const [gid, set] of pp) {
      const ds = [...set].sort(); const g = gm.get(gid); if (!g) continue;
      const periods = [];
      for (const x of ds) { const last = periods[periods.length - 1]; if (last && (parseIso(x) - parseIso(last.to)) / 86400000 <= 3) { last.to = x; last.days.add(dayOfIso(x)); } else periods.push({ from: x, to: x, days: new Set([dayOfIso(x)]) }); }
      for (const p of periods) {
        if (p.from === p.to) continue;
        const has = (g.practice || []).some((q) => q.from <= p.to && q.to >= p.from);
        if (!has) items.push({ id: `pp|${gid}|${p.from}`, kind: 'practice', groupId: gid, from: p.from, to: p.to, days: [...p.days].sort(), text: `${g.code}: П/П ${p.from.slice(8)}.${p.from.slice(5, 7)}–${p.to.slice(8)}.${p.to.slice(5, 7)} (${[...p.days].sort().map((i) => DAYS_SHORT_RU[i]).join(', ')}) → в график` });
      }
    }
    return { items, weeks: nW };
  }
  async archiveApplySuggest(ids = []) {
    const { items } = await this.archiveSuggest();
    const pick = items.filter((x) => ids.includes(x.id) && x.kind !== 'info');
    let n = 0;
    await this._with('dir', async () => {
      const d = await this.dir();
      for (const x of pick) {
        if (x.kind === 'avail') { const t = d.teachers.find((y) => y.id === x.teacherId); if (t) { t.avail = [0, 1, 2, 3, 4, 5].map((i) => (x.days.includes(i) ? 'off' : (t.avail || [])[i] || null)); n++; } }
        if (x.kind === 'practice') { const g = d.groups.find((y) => y.id === x.groupId); if (g) { g.practice = [...(g.practice || []), { from: x.from, to: x.to, days: x.days, restOff: false, kind: 'practice', source: 'archive' }]; n++; } }
      }
      await this._saveDir(d);
    });
    for (const x of pick) if (x.paint) { await this.paintGraph({ items: x.paint, kind: 'study' }); n++; }
    const fix = new Map(); for (const x of pick) if (x.lessonIds) for (const id of x.lessonIds) fix.set(id, x.rowId);
    if (fix.size) {
      const rm = new Map((await this.loadRows()).map((r) => [r.id, r]));
      await this._with('archive', async () => {
        let ix = await this._archIndex();
        for (const wk of Object.keys(ix.weeks)) { const w = await this._archWeek(wk); let k = 0; const ls = w.lessons.map((l) => { const r = rm.get(fix.get(l.id)); if (!r) return l; const q = { ...l }; applyFix(q, r); k++; return q; }); if (k) { ix = await this._archSave(wk, ls, ix); ix.weeks[wk].groups = [...new Set(ls.map((l) => l.groupId).filter(Boolean))]; } }
        await this.store.set('archive', ix);
      });
      n += pick.filter((x) => x.lessonIds).length;
    }
    const vac = pick.filter((x) => x.kind === 'vacancy');
    if (vac.length) {
      const all = await this.loadRows();
      for (const x of vac) { const r = all.find((y) => y.id === x.rowId); if (r) { r.teacherIds = [x.teacherId]; r.teacherFromArchive = true; n++; } }
      await this.store.set('load', { rows: all });
    }
    this._log('archive', `Из архива применено настроек: ${n}`);
    return { applied: n };
  }

  // ---------- отчёт преподавателя: что, когда и где вёл ----------
  // Источник: архив (как прошло), а для недель вне архива — опубликованные версии (замены и отмены учтены).
  async teacherLessons(teacherId, { from, to } = {}) {
    const d = await this.dir(), settings = await this.settings();
    const gm = new Map(d.groups.map((g) => [g.id, g])), tm = new Map(d.teachers.map((t) => [t.id, t]));
    const raw = teacherId && teacherId.startsWith('raw:') ? teacherId.slice(4) : null;
    const ix = await this._archIndex();
    const out = [];
    const inRange = (dt) => (!from || dt >= from) && (!to || dt <= to);
    for (const wid of Object.keys(ix.weeks).sort()) {
      if ((to && wid > to) || (from && addDaysIso(wid, 6) < from)) continue;
      const w = await this._archWeek(wid);
      for (const l of w.lessons) {
        if (!inRange(l.date)) continue;
        if (raw ? !(l.teacher === raw && !l.teacherIds.length) : !l.teacherIds.includes(teacherId)) continue;
        if (l.jointOf) continue; // совместное занятие — один раз (у первой группы)
        const joint = l.jointWith ? null : w.lessons.find((x) => x.jointOf === l.id);
        out.push({ date: l.date, day: l.day, pair: l.pair, start: l.start || null, end: l.end || null, group: (gm.get(l.groupId) || {}).code || l.group, joint: joint ? (gm.get(joint.groupId) || {}).code || joint.group : '', subject: l.subjectFull || l.subject, hours: +l.hours || 0, room: l.room || '', cancelled: !!l.cancelled, note: l.note || '', src: 'archive', week: wid });
      }
    }
    if (!raw) for (const wid of await this.weeks()) {
      if (ix.weeks[wid]) continue;
      if ((to && wid > to) || (from && addDaysIso(wid, 6) < from)) continue;
      const pub = await this._published(wid);
      if (!pub) continue;
      const seen = new Set();
      for (const l of pub.lessons) {
        if (l.kind === 'practice' && l.allDay) continue;
        const mine = (l.teacherIds || []).includes(teacherId), absent = (l.substituteFor || []).includes(teacherId) && !mine;
        if (!mine && !absent) continue;
        const date = addDaysIso(wid, l.day);
        if (!inRange(date)) continue;
        const g = gm.get(l.groupId) || {};
        const k = date + '|' + (l.start || 'D') + '|' + l.subject + '|' + l.room;
        if (seen.has(k)) continue; seen.add(k);
        const sp = l.allDay ? groupSpan(g) : null;
        out.push({ date, day: l.day, pair: l.pair || ((g.slots || []).indexOf(l.start) + 1) || 0, start: sp ? sp.start : l.start, end: sp ? sp.end : l.end, group: g.code || '?', joint: '', subject: l.subjectFull || l.subject, hours: lessonHours(l, settings, g, date), room: l.room || '', cancelled: !!l.cancelled || absent,
          note: absent ? `заменял(а) ${(l.teacherIds || []).map((x) => (tm.get(x) || {}).short).join(', ')}` : (l.substituteFor || []).length ? `замена вместо ${(l.substituteFor || []).map((x) => (tm.get(x) || {}).short).join(', ')}` : '', src: 'published', week: wid });
      }
    }
    const t = raw ? { short: raw, full: raw } : tm.get(teacherId) || { short: '?', full: '' };
    return { teacher: { id: teacherId, short: t.short, full: t.full || t.short }, from: from || null, to: to || null, ...teacherReport(out) };
  }
  // Отчёт по группам: в каждом месяце — сколько каких уроков было.
  // Архив — как прошло; недели вне архива — по опубликованным, но только прошедшие дни (будущее ещё не «было»).
  async groupsMonthly({ from, to, groupId, today } = {}) {
    const d = await this.dir(), settings = await this.settings();
    today = today || new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10);
    const gm = new Map(d.groups.map((g) => [g.id, g])), tm = new Map(d.teachers.map((t) => [t.id, t]));
    const rowsById = new Map((await this._activeLoad(settings)).map((r) => [r.id, r]));
    const ix = await this._archIndex();
    const G = new Map(), months = new Set();
    const add = (l, date, hours) => {
      if ((from && date < from) || (to && date > to)) return;
      const gid = l.groupId || 'raw:' + l.group;
      if (groupId && gid !== groupId) return;
      const g = gm.get(l.groupId);
      if (!G.has(gid)) G.set(gid, { id: gid, code: g ? g.code : l.group || '?', name: g ? g.name || g.program || '' : '', section: g ? g.section || 'Прочие группы' : 'Нет в справочнике', sectionOrder: g ? g.sectionOrder ?? 99 : 999, subj: new Map() });
      const r = l.loadRowId ? rowsById.get(l.loadRowId) : null;
      const name = clean((r && (r.subjectFull || r.subject)) || l.subjectFull || l.subject) || '—';
      const sg = l.subgroup || 0, kind = (r && r.kind) || l.kind || 'lesson';
      const m = G.get(gid).subj, k = name.toLowerCase() + '|' + sg;
      if (!m.has(k)) m.set(k, { subject: name, subgroup: sg, kind, months: {}, lessons: 0, hours: 0, cancelled: 0, teachers: new Map() });
      const x = m.get(k), mo = date.slice(0, 7);
      months.add(mo);
      const c = x.months[mo] || (x.months[mo] = { lessons: 0, hours: 0, cancelled: 0 });
      if (l.cancelled) { c.cancelled++; x.cancelled++; return; }
      c.lessons++; c.hours += hours; x.lessons++; x.hours += hours;
      const ts = (l.teacherIds || []).length ? l.teacherIds.map((t) => (tm.get(t) || {}).short || '?') : l.teacher ? [l.teacher] : [];
      for (const t of ts) x.teachers.set(t, (x.teachers.get(t) || 0) + hours);
    };
    const out = (wid) => (to && wid > to) || (from && addDaysIso(wid, 6) < from);
    for (const wid of Object.keys(ix.weeks)) if (!out(wid)) for (const l of (await this._archWeek(wid)).lessons) add(l, l.date, +l.hours || 0);
    for (const wid of await this.weeks()) {
      if (ix.weeks[wid] || out(wid) || wid > today) continue;
      const pub = await this._published(wid);
      if (pub) for (const l of pub.lessons) {
        const date = addDaysIso(wid, l.day);
        if (date <= today) add(l, date, lessonHours(l, settings, gm.get(l.groupId) || {}, date));
      }
    }
    const ms = [...months].sort();
    const KO = { lesson: 0, training: 1, practice: 2 };
    const groups = [...G.values()].map(({ subj, ...g }) => {
      const subjects = [...subj.values()].map((x) => ({ ...x, teachers: [...x.teachers].sort((a, b) => b[1] - a[1]).map(([name, hours]) => ({ name, hours })) }))
        .sort((a, b) => (KO[a.kind] || 0) - (KO[b.kind] || 0) || a.subject.localeCompare(b.subject, 'ru') || a.subgroup - b.subgroup);
      const total = {}; let lessons = 0, hours = 0;
      for (const m of ms) { total[m] = { lessons: 0, hours: 0 }; for (const x of subjects) if (x.months[m]) { total[m].lessons += x.months[m].lessons; total[m].hours += x.months[m].hours; } lessons += total[m].lessons; hours += total[m].hours; }
      return { ...g, subjects, total, lessons, hours };
    }).sort((a, b) => a.sectionOrder - b.sectionOrder || a.code.localeCompare(b.code, 'ru', { numeric: true }));
    return { from: from || null, to: to || null, months: ms, groups };
  }
  // все преподаватели с часами за период (для списка и Excel)
  async teachersSummary({ from, to } = {}) {
    const d = await this.dir();
    const out = [];
    const raws = new Set();
    for (const w of await this._archAllWeeks()) for (const l of w.lessons) if (!l.teacherIds.length && l.teacher && l.kind !== 'practice') raws.add(l.teacher);
    for (const t of [...d.teachers.map((x) => x.id), ...[...raws].map((x) => 'raw:' + x)]) {
      const r = await this.teacherLessons(t, { from, to });
      if (r.lessons) out.push({ teacherId: t, short: r.teacher.short, full: r.teacher.full, lessons: r.lessons, hours: r.hours, groups: [...new Set(r.rows.map((x) => x.group))].length, unmatched: t.startsWith('raw:') });
    }
    return out.sort((a, b) => a.short.localeCompare(b.short, 'ru'));
  }

  // ---------- pl3service ----------
  async pl3Payload(weekId) {
    const pub = await this._published(weekId);
    if (!pub) { const e = new Error('Неделя не опубликована — в pl3service отправляется только опубликованное расписание'); e.status = 400; throw e; }
    return pl3Payload(weekId, pub.lessons, await this.dir(), await this.settings());
  }
  async pl3Log(entry) {
    const st = (await this.store.get('pl3')) || {};
    if (entry) { st.last = { at: new Date().toISOString(), ...entry }; await this.store.set('pl3', st); this._log('pl3', entry.error ? `pl3service: ошибка — ${entry.error}` : `pl3service: отправлено ${entry.lessons} уроков (${entry.weekId})`, entry.weekId || null); }
    return st;
  }
  async pl3StaffDay(data, date) {
    const dir = await this.dir();
    const m = matchStaffDay(data, dir);
    const weekId = weekIdOf(new Date(date + 'T12:00:00'));
    const day = (new Date(date + 'T12:00:00').getDay() + 6) % 7;
    const w = await this._week(weekId);
    const pub = await this._published(weekId);
    const ls = (w.draft.length ? w.draft : pub ? pub.lessons : []).filter((l) => l.day === day && !l.cancelled && !(l.allDay && l.kind === 'practice'));
    for (const x of m.staff) x.lessonsToday = x.teacherId ? ls.filter((l) => (l.teacherIds || []).includes(x.teacherId)).length : 0;
    return { ...m, weekId, day };
  }

  // ---------- «Что требует внимания» ----------
  // Всё, что мешает правильному расписанию, одним списком — с действием, которое это исправляет.
  async attention(weekId) {
    const [w, dir, settings] = [await this._week(weekId), await this.dir(), await this.settings()];
    const items = [];
    const add = (sev, area, text, action = null, extra = {}) => items.push({ sev, area, text, action, ...extra });
    const gm = new Map(dir.groups.map((g) => [g.id, g]));
    const active = dir.groups.filter((g) => !g.inactive);
    const kd = dir.groups.some((g) => g.kundolukId);
    const asks = (await this._requests()).items.filter((x) => x.status === 'new' && x.date >= localNow().date);
    if (asks.length) add('err', 'Заявки на замену', `Ждут ответа: ${asks.length} — ${asks.slice(0, 4).map((x) => `${(dir.teachers.find((t) => t.id === x.teacherId) || {}).short || '?'}, ${x.date.slice(8)}.${x.date.slice(5, 7)}`).join('; ')}${asks.length > 4 ? '…' : ''}`, { act: 'rq-open' });
    const un = await this.unmarkedDays(); if (un.length) add('info', 'Как прошёл день', `Не отмечено дней: ${un.length} (${un.slice(0, 5).map((x) => `${x.slice(8)}.${x.slice(5, 7)}`).join(', ')}${un.length > 5 ? '…' : ''}). Пока день не отмечен, все его занятия считаются проведёнными`, { act: 'day-open' });
    const pa = active.filter((g) => g.ppAuto && g.ppAuto.res && (g.ppAuto.res.late || g.ppAuto.res.left >= g.ppAuto.res.ph)); if (pa.length) add('warn', 'График П/П', `П/П не помещается или осталась вторая часть: ${pa.map((g) => g.code).slice(0, 8).join(', ')}`, { act: 'pl-goto', tab: 'po' });
    // настройка
    if (kd && dir.groups.some((g) => !g.kundolukId)) add('warn', 'Настройка', `Групп не из Kundoluk: ${dir.groups.filter((g) => !g.kundolukId).length} — из-за них расписание может раздваиваться`, { act: 'goto-dir', dir: 'kundoluk' });
    const noBell = active.filter((g) => !g.bellId && (settings.kundolukBells || []).length);
    const few = active.filter((g) => (g.slots || []).length && g.slots.length < (+g.maxPairs || +g.ruleMaxPairs || settings.maxPairsPerDay || 4));
    if (few.length) add('info', 'Настройка', `Звонков меньше, чем разрешено пар в день, — групп: ${few.length} (${[...new Set(few.map((g) => g.bellName).filter(Boolean))].slice(0, 3).join(', ')}). Лишнюю пару поставить некуда`, { act: 'goto-grp', tab: 'shifts' });
    if (noBell.length) add('warn', 'Настройка', `Нет звонков у групп: ${noBell.map((g) => g.code).slice(0, 6).join(', ')}${noBell.length > 6 ? '…' : ''}`, { act: 'goto-dir', dir: 'groups' });
    if (!(settings.holidays || []).length && !active.some((g) => (g.practice || []).length)) add('info', 'Настройка', 'Не заданы каникулы и график П/П — недели до конца года считаются приблизительно', { act: 'goto-set', tab: 'week' });
    // нагрузка этой недели
    let rep = null;
    try { rep = await this.loadReport(weekId); } catch { /* нет нагрузки */ }
    if (rep && rep.rows.length) {
      let under = rep.rows.filter((r) => r.need && r.need.unit !== 'none' && r.scheduled < r.weekPairs);
      // группы, где недостающее просто не помещается в неделю: «Составить» тут не поможет
      const noRoom = [];
      for (const gid of new Set(under.map((r) => r.groupId))) {
        const g = gm.get(gid); if (!g) continue;
        const mine = rep.rows.filter((r) => r.groupId === gid && r.need && r.need.unit !== 'none');
        const by = trimToRoom(mine.map((r) => ({ id: r.id, groupId: gid, subject: r.subject, subgroup: r.subgroup || 0, need: { ...r.need, count: r.weekPairs } })), weekRoom(g, weekId, settings)).reduce((n, x) => n + x.by, 0);
        const miss = under.filter((r) => r.groupId === gid).reduce((n, r) => n + r.weekPairs - r.scheduled, 0);
        if (by && miss <= by) { noRoom.push({ code: g.code, n: miss }); under = under.filter((r) => r.groupId !== gid); }
      }
      if (noRoom.length) add('info', 'Нагрузка недели', `Не помещается в неделю: ${noRoom.slice(0, 5).map((x) => `${x.code} — ${x.n}`).join(', ')}${noRoom.length > 5 ? '…' : ''} (мест у группы нет, часы перейдут на следующие недели)`, { act: 'pl-goto', tab: 'sim' });
      const over = rep.rows.filter((r) => r.need && r.need.unit !== 'none' && r.scheduled > r.weekPairs);
      if (under.length) add('warn', 'Нагрузка недели', `Недоставлено занятий: ${under.reduce((n, r) => n + r.weekPairs - r.scheduled, 0)} (${under.slice(0, 4).map((r) => `${(gm.get(r.groupId) || {}).code} ${r.subject}`).join(', ')}${under.length > 4 ? '…' : ''})`, { act: 'gen-open' }, { count: under.length });
      if (over.length) add('info', 'Нагрузка недели', `Сверх плана на неделю занятий: ${over.reduce((n, r) => n + r.scheduled - r.weekPairs, 0)} — догоняют отставание или лишние`, { act: 'goto-load', tab: 'rows' });
      const vac = rep.rows.filter((r) => !(r.teacherIds || []).length && r.weekPairs > 0);
      if (vac.length) add('warn', 'Нагрузка недели', `Предметы без преподавателя (вакансия): ${vac.length} — ${vac.slice(0, 3).map((r) => `${(gm.get(r.groupId) || {}).code} ${r.subject}`).join(', ')}${vac.length > 3 ? '…' : ''}`, { act: 'goto-load', tab: 'rows' });
      const lag = rep.rows.filter((r) => r.need && (r.need.lag || 0) > 8);
      if (lag.length) add('warn', 'До конца года', `Отстают больше 8 ч: ${lag.length} предметов`, { act: 'goto-load', tab: 'progress' });
      const miss = rep.rows.filter((r) => r.need && (r.need.missed || 0) > (settings.maxMissHours ?? 4));
      if (miss.length) add('warn', 'До конца года', `Сорвано больше лимита: ${miss.length} предметов`, { act: 'goto-load', tab: 'progress' });
      // одна-две группы — подробно; если их много, одной строкой: подробности в «Плане на год»
      const many = (xs, f, text) => { const bad = xs.filter((x) => x.needPairs > x.capPairs); add(bad.length ? 'err' : 'warn', 'До конца года', `${text(bad.length || xs.length, bad.length > 0)}: ${(bad.length ? bad : xs).slice(0, 8).map(f).join(', ')}${(bad.length || xs.length) > 8 ? '…' : ''}`, { act: 'pl-goto', tab: 'sim' }); };
      if (rep.risk.groups.length > 4) many(rep.risk.groups, (g) => g.code, (n, bad) => `${bad ? 'Не успевают' : 'Успевают впритык'}, групп: ${n}`);
      else for (const g of rep.risk.groups) add(g.needPairs > g.capPairs ? 'err' : 'warn', 'До конца года', `${g.code}: нужно ${g.needPairs} пар, свободно ~${g.capPairs} — ${g.needPairs > g.capPairs ? 'не успевает' : 'впритык'}`, { act: 'pl-goto', tab: 'sim' });
      if (rep.risk.teachers.length > 4) many(rep.risk.teachers, (t) => t.short, (n, bad) => `${bad ? 'Не хватает дней' : 'Почти без запаса'}, преподавателей: ${n}`);
      else for (const t of rep.risk.teachers) add(t.needPairs > t.capPairs ? 'err' : 'warn', 'До конца года', `${t.short}: нужно ${t.needPairs} пар, может ~${t.capPairs} — ${t.needPairs > t.capPairs ? 'не хватает дней' : 'почти без запаса'}`, { act: 'pl-goto', tab: 'sim' });
    }
    // архив
    const ax = await this._archIndex();
    const aw = Object.values(ax.weeks);
    if (aw.length) {
      const nt = aw.reduce((n, x) => n + (x.noTeacher || 0), 0), nr = aw.reduce((n, x) => n + (x.noRow || 0), 0);
      if (nt || nr) add('info', 'Архив', `В архиве ${nt ? `без преподавателя ${nt}` : ''}${nt && nr ? ', ' : ''}${nr ? `не связано с нагрузкой ${nr} занятий — их часы не засчитываются в «прочитано»` : ''}`, { act: 'tab', tab: 'archive' });
    }
    if (aw.length) { const fx = archiveFixes(await this._archAllWeeks(), await this._activeLoad(settings), { gm, tm: new Map(dir.teachers.map((t) => [t.id, t])) }).filter((x) => x.lessonIds); if (fx.length) add('warn', 'Архив', `Можно исправить занятия, записанные не на тот предмет: ${fx.reduce((n, x) => n + x.lessonIds.length, 0)}. От них зависит, сколько часов осталось`, { act: 'ar-errors' }); }
    // анкеты
    const sv = await this._surveys();
    const newRev = Object.values(sv.byTeacher).reduce((n, x) => n + (x.review || []).filter((r) => r.status === 'new').length, 0);
    if (newRev) add('warn', 'Анкеты', `Исправлений нагрузки на проверку: ${newRev}`, { act: 'goto-dir', dir: 'teachers' });
    const tokens = dir.teachers.filter((t) => t.surveyToken).length;
    const answered = Object.values(sv.byTeacher).filter((x) => x.submittedAt).length;
    if (tokens && answered < tokens) add('info', 'Анкеты', `Ответили ${answered} из ${tokens} преподавателей`, { act: 'goto-dir', dir: 'teachers' });
    // уроки
    const noT = w.draft.filter((l) => l.kind !== 'practice' && !(l.teacherIds || []).length).length;
    if (noT) add('warn', 'Расписание', `Уроков без преподавателя: ${noT}`, { act: 'conflicts' });
    const order = { err: 0, warn: 1, info: 2 };
    items.sort((a, b) => order[a.sev] - order[b.sev]);
    const states = { cancelled: 0, substitute: 0, subjectSwap: 0 };
    for (const l of w.draft) { const st = lessonState(l); if (st in states) states[st]++; }
    return { items, states, requests: asks.length };
  }

  // Страница преподавателя: его опубликованное расписание на неделю (по той же личной ссылке, что анкета)
  async teacherSchedule(token, weekId) {
    const { d, t } = await this._surveyTeacher(token);
    weekId = weekId || localNow().weekId;
    const pub = await this._published(weekId), now = localNow();
    const asked = new Map((await this._requests()).items.filter((x) => x.teacherId === t.id && x.weekId === weekId && x.status !== 'withdrawn').flatMap((x) => x.lessons.map((q) => [q.id, x.status])));
    const gm = new Map(d.groups.map((g) => [g.id, g])), tm = new Map(d.teachers.map((x) => [x.id, x]));
    const mine = (pub ? pub.lessons : []).filter((l) => (l.teacherIds || []).includes(t.id) || (l.substituteFor || []).includes(t.id));
    const lessons = mine.map((l) => {
      const g = gm.get(l.groupId) || {};
      const sp = l.allDay ? groupSpan(g) : null;
      const st = lessonState(l);
      const iSub = st !== 'planned' && st !== 'cancelled' && (l.teacherIds || []).includes(t.id) && !(l.substituteFor || []).includes(t.id);
      const iAbsent = (l.substituteFor || []).includes(t.id) && !(l.teacherIds || []).includes(t.id);
      const date0 = dayDate(weekId, l.day), mineNow = (l.teacherIds || []).includes(t.id) && !l.cancelled && l.kind !== 'practice';
      return { id: l.id, request: asked.get(l.id) || null, canReport: mineNow && !['new', 'accepted'].includes(asked.get(l.id)) && (date0 > now.date || (date0 === now.date && this._startOf(l, g) > now.min)), day: l.day, date: date0, start: sp ? sp.start : l.start, end: sp ? sp.end : l.end, allDay: !!l.allDay, group: g.code, subject: l.subject, room: l.room || '', cancelled: !!l.cancelled,
        note: iSub ? `замена вместо ${(l.substituteFor || []).map((x) => (tm.get(x) || {}).short).join(', ')}` : iAbsent ? `вас заменяет ${(l.teacherIds || []).map((x) => (tm.get(x) || {}).short).join(', ')}` : l.cancelled ? 'не проводится' : '' };
    }).sort((a, b) => a.day - b.day || String(a.start).localeCompare(String(b.start)));
    return { weekId, weekLabel: weekLabel(weekId), published: !!pub, version: pub ? pub.version : null, teacher: t.short, lessons };
  }

  // Публичная выдача для сайта / журнала Kundoluk+
  async publicSchedule({ weekId, groupId, teacherId, groupCode, kundolukTeacherId, kundolukGradeId } = {}) {
    weekId = weekId || localNow().weekId;
    const [pub, dir] = [await this._published(weekId), await this.dir()];
    if (!pub) return { weekId, version: null, lessons: [] };
    const gmap = new Map(dir.groups.map((g) => [g.id, g])), tmap = new Map(dir.teachers.map((t) => [t.id, t]));
    if (groupCode) { const k = groupCodeKey(groupCode); const g = dir.groups.find((x) => x.key === k); groupId = g ? g.id : '-'; }
    if (kundolukGradeId) { const g = dir.groups.find((x) => x.kundolukId === kundolukGradeId); groupId = g ? g.id : '-'; }
    if (kundolukTeacherId) { const t = dir.teachers.find((x) => x.kundolukId === kundolukTeacherId); teacherId = t ? t.id : '-'; }
    const lessons = pub.lessons
      .filter((l) => (!groupId || l.groupId === groupId) && (!teacherId || (l.teacherIds || []).includes(teacherId)))
      .map((l) => {
        const g = gmap.get(l.groupId) || {};
        const sp = l.allDay ? groupSpan(g) : null;
        return {
          ...l, cancelled: l.cancelled ? true : undefined, note: undefined, // причина отсутствия — не для всех
          ...(sp ? { spanStart: sp.start, spanEnd: sp.end } : {}), date: dayDate(weekId, l.day), groupCode: g.code, kundolukGradeId: g.kundolukId || null,
          teachers: (l.teacherIds || []).map((id) => { const t = tmap.get(id) || {}; return { id, short: t.short, full: t.full, kundolukId: t.kundolukId || null }; }),
        };
      })
      .sort((a, b) => a.day - b.day || String(a.start).localeCompare(String(b.start)));
    return { weekId, label: weekLabel(weekId), version: pub.version, publishedAt: pub.publishedAt, lessons };
  }

  // ---------- нагрузка ----------
  async saveLoad(rows) {
    const out = rows.filter((r) => r.groupId && r.subject).map((r) => ({
      id: r.id || uid('A'), groupId: r.groupId, subject: r.source === 'kundoluk' ? r.subject : normSubject(r.subject).short, subjectFull: r.subjectFull || normSubject(r.subject).full,
      kind: r.source === 'kundoluk' && r.kind ? r.kind : normSubject(r.subject).kind, teacherIds: (r.teacherIds || []).filter(Boolean), pairsPerWeek: Math.max(0, +r.pairsPerWeek || 0),
      hoursYear: r.hoursYear != null && r.hoursYear !== '' ? +r.hoursYear : null, room: r.room || '', subgroup: +r.subgroup || 0, source: r.source || 'manual',
      kd: r.kd || null, rate: r.rate ?? null, remainingHour: r.remainingHour ?? null, taughtHour: r.taughtHour ?? null, yearStart: r.yearStart || null, yearEnd: r.yearEnd || null,
      manual: r.source === 'kundoluk' ? !!r.manual : undefined, teacherFrom: r.teacherFrom || undefined,
      hoursOverride: +r.hoursOverride || null,
      taughtManual: r.taughtManual != null && r.taughtManual !== '' ? +r.taughtManual : null, taughtAsOf: r.taughtManual != null && r.taughtManual !== '' ? r.taughtAsOf || null : null,
    }));
    await this.store.set('load', { rows: out });
    await this.syncPractice();
    return out;
  }

  async _deriveLoadInto(lessons, groupIds, dir) {
    const rows = await this.loadRows();
    const keep = rows.filter((r) => !groupIds.includes(r.groupId));
    const cnt = new Map();
    for (const l of lessons) {
      if ((l.allDay && l.kind === 'practice') || !groupIds.includes(l.groupId)) continue; // П/О — строка в днях
      const k = [l.groupId, l.subject, [...l.teacherIds].sort().join(','), l.subgroup || 0].join('|');
      if (!cnt.has(k)) cnt.set(k, { groupId: l.groupId, subject: l.subject, subjectFull: l.subjectFull, kind: l.kind, teacherIds: [...l.teacherIds].sort(), subgroup: l.subgroup || 0, pairsPerWeek: 0, rooms: {} });
      const e = cnt.get(k); e.pairsPerWeek++; if (l.room) e.rooms[l.room] = (e.rooms[l.room] || 0) + 1;
    }
    const derived = [...cnt.values()].map((e) => {
      const room = Object.entries(e.rooms).sort((a, b) => b[1] - a[1])[0];
      return { id: uid('A'), groupId: e.groupId, subject: e.subject, subjectFull: e.subjectFull, kind: e.kind, teacherIds: e.teacherIds, pairsPerWeek: e.pairsPerWeek, room: room ? room[0] : '', subgroup: e.subgroup, source: 'schedule' };
    });
    await this.store.set('load', { rows: [...keep, ...derived] });
    return derived.length;
  }

  async deriveLoad(weekId, groupIds) {
    const w = await this._week(weekId);
    const dir = await this.dir();
    const ids = groupIds && groupIds.length ? groupIds : [...new Set(w.draft.map((l) => l.groupId))];
    const n = await this._deriveLoadInto(w.draft, ids, dir);
    return { rows: n };
  }

  // строка нагрузки для урока: по loadRowId, иначе по группе+предмету(+преподавателю)
  _rowMatcher(rows) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    const byG = new Map();
    for (const r of rows) { if (!byG.has(r.groupId)) byG.set(r.groupId, []); byG.get(r.groupId).push(r); }
    return (l) => {
      if (l.dual) return null; // дуальный день: часы делятся между предметами по графику, не по строке
      if (l.loadRowId && byId.has(l.loadRowId)) return byId.get(l.loadRowId);
      const rs = byG.get(l.groupId) || [];
      return rs.find((r) => r.subject === l.subject && (r.subgroup || 0) === (l.subgroup || 0) && (r.teacherIds || []).every((t) => (l.teacherIds || []).includes(t)))
        || rs.find((r) => r.subject === l.subject) || null;
    };
  }

  // Прочитанные часы до этой недели (опубликованные недели; без публикации — черновик) → потребность на неделю
  async _needs(weekId, rows, settings, draft) {
    const fp = (xs, f) => { let h = 0; for (const x of xs) { const s0 = f(x); for (let i = 0; i < s0.length; i++) h = (h * 31 + s0.charCodeAt(i)) | 0; } return h; };
    const key = [weekId, settings.taughtSource || '', rows.length, fp(rows, (r) => r.id + (r.taughtManual ?? '') + r.hoursYear), draft ? fp(draft, (l) => l.groupId + l.day + (l.kind === 'practice' ? 'p' : '') + (l.cancelled ? 'c' : '')) : 'x'].join('|');
    if (this._cache.has(key)) return this._cache.get(key);
    const res = await this._needsCalc(weekId, rows, settings, draft);
    this._cache.set(key, res);
    return res;
  }

  async _needsCalc(weekId, rows, settings, draft, dirX = null) {
    const match = this._rowMatcher(rows);
    const groups = new Map((dirX || await this.dir()).groups.map((g) => [g.id, g]));
    // доля недели без практики по каждой группе (дни П/П в черновике этой недели)
    const weekShare = new Map();
    const days = settings.daysPerWeek || 6;
    const pd = new Map();
    for (const l of draft || (await this._week(weekId)).draft) if (l.allDay && l.kind === 'practice') { if (!pd.has(l.groupId)) pd.set(l.groupId, new Set()); pd.get(l.groupId).add(l.day); }
    for (const [g, set] of pd) weekShare.set(g, Math.max(0, (days - set.size) / days));
    const yStart = eduYearBounds(weekId).start;
    const hist = new Map(), histAfter = new Map(), missed = new Map(); let firstWeek = null;
    // архив (как реально прошло) — точка отсчёта прочитанных часов, если ручная отметка не новее
    const arch = await this._archTaught(weekId, settings);
    if (arch) rows = rows.map((r) => (!arch.groups.has(r.groupId) || (r.taughtManual != null && r.taughtAsOf && r.taughtAsOf > arch.lastWeek)) ? r : { ...r, taughtManual: arch.hours.get(r.id) || 0, taughtAsOf: arch.asOf, fromArchive: true });
    const asOf = new Map(rows.filter((r) => r.taughtManual != null && r.taughtAsOf).map((r) => [r.id, r.taughtAsOf]));
    for (const wid of await this.weeks()) {
      if (wid >= weekId || parseIso(wid) < new Date(yStart - 7 * 86400000)) continue;
      const w = await this._week(wid);
      const pub = await this._published(wid, w);
      const ls = pub ? pub.lessons : w.draft;
      if (!ls.length) continue;
      if (!firstWeek) firstWeek = wid;
      for (const l of ls) { const r = match(l); if (!r) continue; if (l.cancelled) { missed.set(r.id, (missed.get(r.id) || 0) + lessonHours(l, settings, groups.get(l.groupId))); continue; } const h = lessonHours(l, settings, groups.get(l.groupId), addDaysIso(wid, l.day)); hist.set(r.id, (hist.get(r.id) || 0) + h); if (asOf.has(r.id) && wid >= asOf.get(r.id)) histAfter.set(r.id, (histAfter.get(r.id) || 0) + h); }
    }
    for (const l of draft || []) if (l.cancelled) { const r = match(l); if (r) missed.set(r.id, (missed.get(r.id) || 0) + lessonHours(l, settings, groups.get(l.groupId))); }
    const out = computeNeeds(rows, weekId, { hist, histAfter, firstWeek, settings, weekShare, groups });
    for (const [id, n] of out) n.missed = missed.get(id) || 0;
    return out;
  }

  async _activeLoad(settings, dirX = null) {
    const load = (await this.loadRows()).map((r) => (r.hoursOverride ? { ...r, hoursKd: r.hoursYear, hoursYear: r.hoursOverride } : { ...r }));
    // свой учебный год: у группы → по курсу (Настройки) → из Kundoluk
    const ey = settings.eduYear || {};
    const gs = new Map((dirX || await this.dir()).groups.map((g) => [g.id, g]));
    if (Object.keys(ey).length || [...gs.values()].some((g) => g.yearStart || g.yearEnd)) for (const r of load) {
      const g = gs.get(r.groupId); if (!g) continue;
      const c = ey[groupCourse(g)] || {};
      r.startMD = mdOf(g.yearStart) || c.start || null; r.endMD = mdOf(g.yearEnd) || c.end || null;
    }
    return settings.kundolukMaster && load.some((r) => r.source === 'kundoluk') ? load.filter((r) => r.source === 'kundoluk') : load;
  }

  async loadReport(weekId) {
    const [w, dir, settings] = [await this._week(weekId), await this.dir(), await this.settings()];
    const rows = await this._activeLoad(settings);
    const needs = await this._needs(weekId, rows, settings, w.draft);
    const match = this._rowMatcher(rows);
    const sched = new Map();
    for (const l of w.draft) { if (l.cancelled) continue; const r = match(l); if (r) sched.set(r.id, (sched.get(r.id) || 0) + 1); }
    const rowsOut = rows.map((r) => { const n = needs.get(r.id) || {}; return { ...r, need: n, weekPairs: n.count || 0, scheduled: sched.get(r.id) || 0 }; });
    const byT = new Map();
    const hp = settings.hoursPerPair;
    const gById = new Map(dir.groups.map((g) => [g.id, g]));
    const dh = (gid) => dayHoursOf(gById.get(gid), settings);
    for (const t of dir.teachers) byT.set(t.id, { teacherId: t.id, planned: 0, plannedDays: 0, scheduled: 0, scheduledDays: 0, perDay: [0, 0, 0, 0, 0, 0], groups: new Set(), hoursYear: 0, taught: 0, hoursPlanned: 0, hoursScheduled: 0 });
    for (const r of rowsOut) for (const t of r.teacherIds || []) {
      const e = byT.get(t); if (!e) continue;
      if (r.need.unit === 'day') { e.plannedDays += r.weekPairs; e.hoursPlanned += r.weekPairs * dh(r.groupId); } else if (r.need.unit !== 'none') { e.planned += r.weekPairs; e.hoursPlanned += r.weekPairs * hp; }
      e.groups.add(r.groupId); e.hoursYear += r.hoursYear || 0; e.taught += r.need.taught || 0;
    }
    const seen = new Set();
    for (const l of w.draft) for (const t of l.kind === 'practice' ? [] : l.teacherIds || []) {
      const k = t + '|' + l.day + '|' + (l.allDay ? 'D' : l.start) + '|' + l.subject + '|' + l.room; // поток считаем один раз
      if (seen.has(k)) continue; seen.add(k);
      const e = byT.get(t); if (!e) continue;
      if (l.allDay) { e.scheduledDays++; e.hoursScheduled += dh(l.groupId); } else { e.scheduled++; e.perDay[l.day]++; e.hoursScheduled += hp; }
    }
    const teachers = [...byT.values()].filter((e) => e.planned || e.scheduled || e.plannedDays || e.scheduledDays).map((e) => ({ ...e, groups: e.groups.size }));
    // успеваем ли к концу года: у группы оставшиеся пары против свободных пар; у преподавателя — против его возможностей
    const risk = { groups: [], teachers: [] };
    const remByT = new Map();
    for (const g of dir.groups) {
      const rs = rowsOut.filter((r) => r.groupId === g.id && r.need && r.need.unit && r.need.unit !== 'none' && r.need.remaining != null);
      if (!rs.length) continue;
      const room0 = weekRoom({ ...g, practice: [], training: [] }, weekId, { ...settings, holidays: [], specialDays: [] });
      const per = Math.max(1, ...room0.limits.map((l) => l.max));
      const weeks = rs[0].need.weeksReal || 0; // в неделях по daysPerWeek учебных дней
      const lyc = (r) => r.need.lyceumLeft ?? r.need.remaining; // дуальное: часы предприятия места в лицее не занимают
      const need = rs.reduce((n, r) => n + (r.need.unit === 'day' ? (lyc(r) / dh(g.id)) * per : lyc(r) / hp), 0);
      const cap = weeks * (pairRoom(room0) / Math.max(1, room0.study.length)) * (settings.daysPerWeek || 6);
      if (need > cap * 0.95) risk.groups.push({ groupId: g.id, code: g.code, needPairs: Math.round(need), capPairs: Math.round(cap) });
      for (const r of rs) for (const t of r.teacherIds || []) remByT.set(t, (remByT.get(t) || 0) + (r.need.unit === 'day' ? lyc(r) / dh(g.id) * per : lyc(r) / hp));
    }
    for (const [tid, pairs] of remByT) {
      const t = dir.teachers.find((x) => x.id === tid) || {};
      const anyRow = rowsOut.find((r) => (r.teacherIds || []).includes(tid) && r.need && r.need.weeksReal != null) || {};
      const days = [0, 1, 2, 3, 4, 5].slice(0, settings.daysPerWeek || 6).filter((d) => !((t.offDays || []).includes(d) || (t.avail || [])[d] === 'off')).length;
      const cap = (anyRow.need ? anyRow.need.weeksReal : 0) * days * (t.maxPerDay || settings.defaultMaxPerDay || 4);
      if (pairs > cap * 0.9) risk.teachers.push({ teacherId: tid, short: t.short, needPairs: Math.round(pairs), capPairs: Math.round(cap) });
    }
    const plans = {};
    for (const g of dir.groups) plans[g.id] = { plan: weekPlan(g, weekId, settings), dayHours: dayHoursOf(g, settings), practiceHours: practiceHoursOf(g, settings), course: groupCourse(g) };
    return { rows: rowsOut, teachers, risk, hoursPerPair: hp, trainingDayHours: settings.trainingDayHours, groupPlans: plans, strict: !!settings.kundolukMaster, maxMissHours: settings.maxMissHours ?? 4 };
  }

  // ---------- автогенерация ----------
  async generate(weekId, options = {}) {
    const [w0, dir0, settings] = [await this._week(weekId), await this._dirFor(weekId), await this.settings()];
    // график П/П и каникулы: дни практики → П/П на весь день, «без занятий»/каникулы → группа не учится
    const scope0 = options.groupIds && options.groupIds.length ? new Set(options.groupIds) : null;
    const sett = { ...settings, ...(options.minPairs ? { minPairsPerDay: +options.minPairs } : {}), ...(options.maxPairs ? { maxPairsPerDay: +options.maxPairs } : {}), ...(options.dayShape ? { dayShape: options.dayShape } : {}) };
    const g0 = this._applyGraph(w0.draft, dir0, sett, weekId, scope0);
    const w = { ...w0, draft: g0.lessons };
    const dir = g0.dir;
    const load = await this._activeLoad(settings);
    if (!load.length) throw new Error(settings.kundolukMaster ? 'Нагрузка пуста. Загрузите её из Kundoluk (кнопка «Kundoluk» вверху).' : 'Нагрузка пуста. Заполните её или сформируйте из импортированного расписания.');
    const needs = await this._needs(weekId, load, settings, w.draft);
    const weekLoad = load.map((r) => ({ ...r, need: { ...needs.get(r.id) } }));
    // если группе по нагрузке нужно больше, чем есть пар в неделе, — урезаем то, что меньше всего «отстаёт»
    const trimmed = [], topped = [];
    const days = options.days || [0, 1, 2, 3, 4, 5];
    const match = this._rowMatcher(load);
    const scope = options.groupIds && options.groupIds.length ? new Set(options.groupIds) : null;
    for (const g of dir.groups) {
      if (scope && !scope.has(g.id)) continue;
      const rows = weekLoad.filter((r) => r.groupId === g.id && r.need && r.need.count > 0);
      if (!rows.length) continue;
      const mine = w.draft.filter((l) => l.groupId === g.id);
      // дни, занятые П/П или закреплённым П/О, которого нет в нагрузке; закреплённые по нагрузке уже входят в её число
      const skip = new Set(mine.filter((l) => l.allDay && (l.kind === 'practice' || (l.locked && !match(l)))).map((l) => l.day));
      const room = weekRoom(g, weekId, sett, { days, skip });
      for (const l of mine) if (l.allDay && l.locked && match(l) && !room.trainDays.includes(l.day)) { room.trainDays.push(l.day); if (!room.study.includes(l.day)) room.study.push(l.day); }
      const other = new Set(mine.filter((l) => !l.allDay && (l.cancelled || !match(l))).map((l) => l.day + '|' + l.start)).size;
      trimmed.push(...trimToRoom(rows, room, other).map((x) => ({ ...x, groupCode: g.code })));
      if (sett.topUpDays !== false) topped.push(...topUpDays(rows, room, other, settings.hoursPerPair || 2).map((x) => ({ ...x, groupCode: g.code })));
    }
    // «лучшее из N»: несколько запусков с разным началом, берём с меньшими потерями
    const score = (r) => r.unplaced.reduce((n, u) => n + u.count, 0) * 1e6 + (r.stats.windows + r.stats.shortDays + r.stats.longDays) * 1e4 + r.stats.costEnd;
    let res = null;
    const attempts = Math.max(1, Math.min(8, +options.attempts || 1));
    for (let a = 0; a < attempts; a++) {
      const r = generate({ lessons: w.draft, load: weekLoad.map((x) => ({ ...x, need: { ...x.need } })), dir, settings: sett, options: { ...options, seed: (options.seed || 1) * 7919 + a * 104729 } });
      if (!res || score(r) < score(res)) res = r;
    }
    res.stats.attempts = attempts;
    res.trimmed = trimmed;
    res.topped = topped;
    res.graph = { added: g0.added, removed: g0.removed };
    const conflicts = validate(res.lessons, dir0, sett, weekId);
    const d = diffLessons(w0.draft, res.lessons);
    return { ...res, conflictSummary: conflictSummary(conflicts), diff: { added: d.added.length, removed: d.removed.length, changed: d.changed.length } };
  }

  // Применить график к черновику недели (без сохранения): добавить П/П в дни практики, убрать
  // незакреплённые уроки из дней практики/каникул/«без занятий»; вернуть dir с этими днями как нерабочими.
  _applyGraph(lessons, dir, settings, weekId, scope) {
    let added = 0, removed = 0;
    const out = [...lessons];
    const groups = dir.groups.map((g) => {
      if (scope && !scope.has(g.id)) return g;
      const plan = weekPlan(g, weekId, settings);
      // сколько пар можно в каждый день и в какие дни П/О — для генератора
      const room = weekRoom(g, weekId, settings);
      const extra = { limits: room.limits, trainDays: room.ownTrainDays ? room.trainDays : null };
      if (plan.every((s) => s === 'study')) return { ...g, ...extra };
      const blocked = new Set(g.offDays || []);
      plan.forEach((st, day) => {
        if (st === 'study') return;
        blocked.add(day);
        for (let i = out.length - 1; i >= 0; i--) {
          const l = out[i];
          if (l.groupId !== g.id || l.day !== day || l.locked) continue;
          if (isAway(st) && l.allDay && l.kind === 'practice' && !!l.dual === (st === 'dual')) continue;
          out.splice(i, 1); removed++;
        }
        if (isAway(st) && !out.some((l) => l.groupId === g.id && l.day === day && l.allDay && l.kind === 'practice')) {
          out.push({ id: uid('L'), groupId: g.id, day, start: null, end: null, pair: 0, allDay: true, ...(st === 'dual' ? { subject: 'Дуальное', subjectFull: 'Дуальное обучение — на предприятии', dual: true } : { subject: 'П/П', subjectFull: 'Производственная практика' }), kind: 'practice', teacherIds: [], room: '', subgroup: 0, locked: false, source: 'graph' });
          added++;
        }
      });
      return { ...g, ...extra, offDays: [...blocked] };
    });
    return { lessons: out, dir: { ...dir, groups }, added, removed };
  }

  // Проставить кабинеты в черновике: по правилам lib/rooms.js. overwrite — заменить и те, что уже стоят (закреплённые 🔒 не трогаем)
  async fillRooms(weekId, { overwrite = false } = {}) {
    const [dir, settings, load] = [await this.dir(), await this.settings(), await this.loadRows()];
    const gm = new Map(dir.groups.map((g) => [g.id, g])), tm = new Map(dir.teachers.map((t) => [t.id, t])), match = this._rowMatcher(load);
    return this._mutate(weekId, 'Кабинеты по группам', (w) => {
      let set = 0, empty = 0;
      for (const l of w.draft) {
        if (l.kind === 'practice' || l.locked || (l.room && !overwrite)) continue;
        const r = roomFor({ ...l, row: match(l) }, gm.get(l.groupId), tm.get((l.teacherIds || [])[0]), settings);
        if (!r) { if (!l.room) empty++; continue; }
        if (l.room !== r) { l.room = r; set++; }
      }
      return { set, empty };
    });
  }

  async applyGraphToWeek(weekId) {
    const [dir, settings] = [await this.dir(), await this.settings()];
    return this._mutate(weekId, 'График П/П', (w) => { const r = this._applyGraph(w.draft, dir, settings, weekId); w.draft = r.lessons; return { added: r.added, removed: r.removed }; });
  }

  // Правила групп — применяем сразу ко всем группам (смена → звонки → время пар)
  async saveGroupRules(rules) {
    const clean2 = (rules || []).filter((r) => r && r.contains).map((r) => ({ id: r.id || uid('R'), field: r.field || 'any', contains: String(r.contains).trim(), shift: r.shift ? +r.shift : null, bellId: r.bellId || null, dayHours: +r.dayHours || null, practiceHours: +r.practiceHours || null, jugurtmo: (r.jugurtmo || '').trim() || null, workDays: (r.workDays || []).length ? [...r.workDays].map(Number).sort() : null, maxPairs: +r.maxPairs || null }));
    await this.saveSettings({ groupRules: clean2 });
    this._log('rules', `Правила групп: ${clean2.length}`);
    const settings = await this.settings();
    return this._with('dir', async () => {
      const d = await this.dir();
      for (const g of d.groups) if (!g.bellManual) g.bellId = null;
      this._applyBells(d, settings);
      await this._saveDir(d);
      return { rules: clean2, matched: d.groups.filter((g) => g.ruleIds).length };
    });
  }

  async saveSubjectRules(rules) {
    const clean2 = (rules || []).filter((r) => r && r.subject).map((r) => ({ id: r.id || uid('S'), subject: String(r.subject).trim(), group: (r.group || '').trim(), room: (r.room || '').trim(), notPairs: (r.notPairs || []).map(Number).filter((x) => x > 0), days: (r.days || []).map(Number) }));
    await this.saveSettings({ subjectRules: clean2 });
    this._log('rules', `Правила предметов: ${clean2.length}`);
    return { rules: clean2 };
  }

  // Зафиксировать прочитанное на неделю: по выбранному источнику записать «прочитано» в нагрузку (дальше считает программа)
  async fixTaught(weekId, { source = 'plan', groupIds = null, overwrite = false } = {}) {
    const settings = await this.settings();
    const rows = await this._activeLoad(settings);
    const scope = groupIds && groupIds.length ? new Set(groupIds) : null;
    const target = rows.filter((r) => r.source === 'kundoluk' && (!scope || scope.has(r.groupId)) && (overwrite || r.taughtManual == null));
    const tmp = target.map((r) => ({ ...r, taughtManual: null, taughtAsOf: null }));
    const needs = await this._needs(weekId, tmp, { ...settings, taughtSource: source });
    const all = await this.loadRows();
    let n = 0;
    for (const r of all) { const x = needs.get(r.id); if (!x || x.taught == null) continue; r.taughtManual = x.taught; r.taughtAsOf = weekId; n++; }
    await this.store.set('load', { rows: all });
    return { rows: n };
  }

  // Архив: прошлые недели из Excel → в свои недели и сразу «опубликованы» (идут в прочитанные часы)
  async importArchive(payload) {
    const byWeek = new Map();
    (payload.sheets || []).forEach((s, i) => { if (s.ok && s.weekId && (!payload.include || payload.include.includes(i))) { if (!byWeek.has(s.weekId)) byWeek.set(s.weekId, []); byWeek.get(s.weekId).push(i); } });
    const out = [];
    for (const [weekId, idx] of [...byWeek].sort()) {
      const r = await this.applyImport({ ...payload, weekId, include: idx, mode: 'replaceAll' });
      await this.publish(weekId, { force: true, note: 'Архив из Excel' });
      out.push({ weekId, lessons: r.lessons });
    }
    return { weeks: out };
  }

  // ---------- автопилот ----------
  // Подготовить неделю: основа — прошлая неделя (как реально прошла: без отмен, замены возвращены), затем
  // график П/П и нагрузка (оставляем, что нужно; убираем лишнее; добавляем недостающее).
  async prepareWeek(weekId, { force = false, basis, attempts = 1 } = {}) {
    const settings = await this.settings();
    const ap = settings.autopilot || {};
    const w = await this._week(weekId);
    if (w.draft.length && !force) return { skipped: 'в черновике уже есть уроки', weekId };
    {
      const dd = await this.dir(), ss = await this.settings();
      const act = dd.groups.filter((g) => !g.inactive);
      if (act.length && act.every((g) => [0, 1, 2, 3, 4, 5].every((i) => dayStatus(g, addDaysIso(weekId, i), ss) === 'holiday' || dayStatus(g, addDaysIso(weekId, i), ss) === 'off'))) return { skipped: 'у всех групп каникулы или нет занятий по графику — составлять нечего', weekId };
    }
    const b = basis || ap.basis || 'prev';
    if (b === 'prev') {
      // для каждой группы — её последняя неделя с уроками (прошлая могла быть каникулами или практикой), до 8 недель назад
      const base = [], found = new Set();
      for (let i = 1; i <= 8; i++) {
        const wid = addDaysIso(weekId, -7 * i);
        const pw = await this._week(wid);
        const pub = await this._published(wid, pw);
        const src = (pub ? pub.lessons : pw.draft).filter((l) => !(l.allDay && l.kind === 'practice') && l.source !== 'graph' && !found.has(l.groupId));
        for (const l of src) base.push({ ...restoreOriginal(deepClone(l)), id: uid('L'), source: 'prev', locked: false });
        for (const l of src) found.add(l.groupId);
      }
      await this._mutate(weekId, 'Автопилот: основа — прошлая неделя', (ww) => { ww.draft = keepLocked(ww.draft, base); return {}; });
    }
    const res = await this.generate(weekId, { mode: b === 'prev' ? 'fill' : 'rebuild', attempts });
    await this.applyGenerated(weekId, res.lessons);
    let published = false;
    if (ap.autoPublish && res.conflictSummary.error === 0) { await this.publish(weekId, { note: 'Автопилот' }); published = true; }
    return { weekId, lessons: res.lessons.length, created: res.created, removed: res.removed, unplaced: res.unplaced.reduce((n, u) => n + u.count, 0), errors: res.conflictSummary.error, published };
  }

  // Вызывается сервером по таймеру: в заданный день и час готовит следующую неделю (один раз)
  async autopilotTick(now = new Date()) {
    const settings = await this.settings();
    const ap = settings.autopilot || {};
    if (!ap.enabled) return null;
    const local = new Date(now.getTime() + 6 * 3600000); // Бишкек, UTC+6
    const dow = (local.getUTCDay() + 6) % 7;
    if (dow < (ap.weekday ?? 4) || (dow === (ap.weekday ?? 4) && local.getUTCHours() < (ap.hour ?? 15))) return null;
    const mon = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - dow + 7));
    const target = mon.toISOString().slice(0, 10);
    if (settings.autopilotLast === target) return null;
    const r = await this.prepareWeek(target);
    await this.saveSettings({ autopilotLast: target, autopilotResult: { ...r, at: now.toISOString() } });
    return r;
  }

  // Состояние «настроено один раз»: что уже есть, чего не хватает
  async setupStatus(weekId) {
    const [d, settings, load] = [await this.dir(), await this.settings(), await this.loadRows()];
    const gs = d.groups.filter((g) => !g.inactive);
    const kdRows = load.filter((r) => r.source === 'kundoluk');
    return {
      kundoluk: { groups: gs.filter((g) => g.kundolukId).length, local: gs.filter((g) => !g.kundolukId).length, teachers: d.teachers.filter((t) => t.kundolukId).length, loadRows: kdRows.length, bells: (settings.kundolukBells || []).length, weeks: gs.filter((g) => g.kdWeeks).length, loadAt: settings.kundolukLoadAt || null },
      shifts: { groups: gs.length, withBell: gs.filter((g) => g.bellId).length, byRule: gs.filter((g) => g.ruleIds).length, manual: gs.filter((g) => g.bellManual || g.shiftManual).length, rules: (settings.groupRules || []).length },
      graph: { groups: gs.filter((g) => (g.practice || []).length).length, holidays: (settings.holidays || []).length, mapped: Object.keys(settings.kdWeekTypes || {}).length },
      taught: { source: settings.taughtSource || 'plan', fixed: kdRows.filter((r) => r.taughtManual != null).length, rows: kdRows.length },
      teachers: { total: d.teachers.length, avail: d.teachers.filter((t) => (t.avail || []).some(Boolean) || (t.offDays || []).length).length },
      subjects: { rules: (settings.subjectRules || []).length },
      publish: { groups: gs.filter((g) => g.kundolukId).map((g) => ({ id: g.id, code: g.code, ...jugurtmoOf(g) })) },
      autopilot: { ...(settings.autopilot || {}), last: settings.autopilotLast || null, result: settings.autopilotResult || null },
    };
  }

  // Свои звонки (если в Kundoluk нет нужных) — сразу перекладываем на группы
  async saveLocalBells(bells) {
    const clean2 = (bells || []).filter((b) => b && b.name).map((b) => ({ id: b.id || uid('B'), name: String(b.name).trim(), local: true, hours: (b.hours || []).filter((h) => h && h.bell).map((h, i) => ({ lesson: i + 1, bell: String(h.bell).trim() })) }));
    await this.saveSettings({ localBells: clean2 });
    const settings = await this.settings();
    await this._with('dir', async () => {
      const d = await this.dir();
      const ids = new Set(allBells(settings).map((b) => b.id));
      for (const g of d.groups) if (g.bellId && !ids.has(g.bellId)) { g.bellId = null; g.bellManual = false; }
      this._applyBells(d, settings);
      await this._saveDir(d);
    });
    return { bells: clean2 };
  }

  // Недели групп из Kundoluk (unischedule/gradeschedulepublishdata): тип недели, id недели в Kundoluk, опубликована ли
  async applyKundolukWeeks({ weeks = {} }) {
    return this._with('dir', async () => {
      const d = await this.dir();
      const codes = {};
      let n = 0;
      for (const g of d.groups) {
        let ws = g.kundolukId && weeks[g.kundolukId];
        if (!ws) continue;
        if (ws.weeksString) { // «#1_2#1_2#7_7…» от первой недели
          const codes = ws.weeksString.split('#').filter(Boolean);
          const first = weekIdOf(parseIso(String(ws.firstWeek || '').slice(0, 10)));
          const old = new Map((ws.publish || []).map((x) => [weekIdOf(parseIso(String(x.startDate).slice(0, 10))), x]));
          ws = codes.map((c, i) => { const wid = addDaysIso(first, 7 * i); const o = old.get(wid) || {}; const [f2, s2] = c.split('_'); return { startDate: wid, firstType: f2, secondType: s2, weekNo: i + 1, objectId: o.objectId || null, uniEduProgWeekId: o.uniEduProgWeekId || null, jugurtmoName: o.jugurtmoName || '', jugurtmoId: o.jugurtmoId || null, isPublished: !!o.isPublished }; });
        }
        g.kdWeeks = ws.filter((x) => x && x.startDate).map((x) => ({ weekId: weekIdOf(parseIso(String(x.startDate).slice(0, 10))), code: `${x.firstType}_${x.secondType}`, no: x.weekNo, kdWeekId: x.objectId || null, kdProgWeekId: x.uniEduProgWeekId || null, jugurtmo: x.jugurtmoName || '', jugurtmoId: x.jugurtmoId || null, published: !!x.isPublished }));
        for (const x of g.kdWeeks) { const c = codes[x.code] || (codes[x.code] = { code: x.code, weeks: 0, groups: new Set(), first: x.weekId, last: x.weekId }); c.weeks++; c.groups.add(g.id); if (x.weekId < c.first) c.first = x.weekId; if (x.weekId > c.last) c.last = x.weekId; }
        n++;
      }
      await this._saveDir(d);
      return { groups: n, codes: Object.values(codes).map((c) => ({ ...c, groups: c.groups.size })) };
    });
  }

  // Заполнить график П/П из недель Kundoluk по выбранным значениям кодов (заменяет прежние периоды «из Kundoluk»)
  async graphFromKundoluk(types) {
    if (types) await this.saveSettings({ kdWeekTypes: types });
    const settings = await this.settings();
    const T = settings.kdWeekTypes || {};
    const P = { practice_all: { days: [0, 1, 2, 3, 4, 5], restOff: false }, practice_mf: { days: [0, 1, 2, 3, 4], restOff: true }, practice_mt: { days: [0, 1, 2, 3], restOff: false }, holiday: { days: [], restOff: true }, off: { days: [], restOff: true } };
    return this._with('dir', async () => {
      const d = await this.dir();
      let periods = 0, groups = 0;
      for (const g of d.groups) {
        if (!g.kdWeeks) continue;
        const keep = (g.practice || []).filter((p) => p.source !== 'kundoluk');
        const add = [];
        for (const wk of [...g.kdWeeks].sort((a, b) => a.weekId.localeCompare(b.weekId))) {
          const kind = T[wk.code];
          if (!P[kind]) continue;
          const last = add[add.length - 1];
          const to = addDaysIso(wk.weekId, 5);
          if (last && last.kind === kind && addDaysIso(last.to, 2) === wk.weekId) last.to = to;
          else add.push({ id: uid('P'), from: wk.weekId, to, ...P[kind], kind, source: 'kundoluk' });
        }
        if (add.length || keep.length !== (g.practice || []).length) groups++;
        g.practice = [...keep, ...add];
        periods += add.length;
      }
      await this._saveDir(d);
      return { groups, periods };
    });
  }

  // Прогноз по неделям до конца года: сколько ставить каждую неделю, если ставить по плану (можно править потом)
  async forecast(weekId, groupId) {
    const [dir, settings] = [await this.dir(), await this.settings()];
    const rows = (await this._activeLoad(settings)).filter((r) => r.groupId === groupId && r.source === 'kundoluk');
    if (!rows.length) return { weeks: [], rows: [] };
    const base = await this._needs(weekId, rows, settings);
    const groups = new Map(dir.groups.map((g) => [g.id, g]));
    const g = groups.get(groupId);
    const end = eduYearBounds(weekId, rows[0]).end;
    const weeks = [];
    for (let wk = weekId; parseIso(wk) <= end && weeks.length < 60; wk = addDaysIso(wk, 7)) weeks.push(wk);
    // прочитано к этой неделе — как в расчёте; дальше прибавляем по прогнозу
    const hist = new Map(); const firstWeek = weekId;
    const taught0 = new Map(rows.map((r) => [r.id, (base.get(r.id) || {}).taught || 0]));
    const fixedRows = rows.map((r) => ({ ...r, taughtHour: null, remainingHour: null, taughtManual: taught0.get(r.id), taughtAsOf: weekId }));
    const out = rows.map((r) => ({ id: r.id, subject: r.subject, subjectFull: r.subjectFull, kind: r.kind, hoursYear: r.hoursYear, taught: taught0.get(r.id), counts: [], hours: 0 }));
    const hpp = settings.hoursPerPair || 2;
    for (const wk of weeks) {
      const n = computeNeeds(fixedRows, wk, { hist: new Map(), histAfter: hist, firstWeek, settings, groups });
      out.forEach((o, i) => {
        const x = n.get(rows[i].id) || {}; const c = x.count || 0;
        o.counts.push(c);
        const h = c * (x.unit === 'day' ? x.dayHours : hpp);
        o.hours += h; hist.set(rows[i].id, (hist.get(rows[i].id) || 0) + h);
      });
    }
    return { groupId, groupCode: g ? g.code : '', weeks, plan: weeks.map((wk) => weekPlan(g, wk, settings)), rows: out, hoursPerPair: hpp, dayHours: dayHoursOf(g, settings) };
  }

  // ---------- план на год ----------
  // Симуляция: ставим недели до конца года по тем же правилам, что автосоставление, — кто успеет, а кто нет.
  //   what — «что если» (ничего не сохраняет): { maxPairs, minPairs, workDays, reserveWeeks, loss (0…30 %), dayShape,
  //     groups: [{ id, practice, training, workDays… }] — примерить свойства групп, dualSubjects, only: [id] — считать только эти группы }
  async simulate(weekId, what = {}) {
    const [dir, s0] = [await this.dir(), await this.settings()];
    const settings = { ...s0 };
    if (+what.maxPairs) settings.maxPairsPerDay = +what.maxPairs;
    if (+what.minPairs) settings.minPairsPerDay = +what.minPairs;
    if ((what.workDays || []).length) { settings.workDays = what.workDays.map(Number); settings.workDaysByCourse = {}; }
    if (what.reserveWeeks != null && what.reserveWeeks !== '') settings.reserveWeeks = +what.reserveWeeks;
    const loss = Math.min(0.3, Math.max(0, (+what.loss || 0) / 100));
    const tryOn = !!((what.groups || []).length || what.dualSubjects);
    if (what.dualSubjects) settings.dualSubjects = what.dualSubjects;
    const patch = new Map((what.groups || []).map((g) => [g.id, g]));
    const dirX = tryOn ? { ...dir, groups: dir.groups.map((g) => (patch.has(g.id) ? { ...g, ...patch.get(g.id) } : g)) } : dir;
    const only = (what.only || []).length ? new Set(what.only) : null;
    const rows = (await this._activeLoad(s0, dirX)).filter((r) => !only || only.has(r.groupId));
    const needs = tryOn || only ? await this._needsCalc(weekId, rows, tryOn ? { ...s0, dualSubjects: settings.dualSubjects } : s0, null, dirX) : await this._needs(weekId, rows, s0);
    const taught = new Map(rows.map((r) => [r.id, (needs.get(r.id) || {}).taught || 0]));
    return { ...simulateYear({ rows, groups: dirX.groups, teachers: dir.teachers, weekId, taught, settings, loss }), what: tryOn || only ? {} : what };
  }

  // Отчёт о выполнении плана для руководства: прогноз до конца года + кто ведёт, откуда прочитанные часы, раскладка по месяцам.
  //   groupIds — только эти группы (пусто — все)
  async planReport(weekId, { groupIds = null } = {}) {
    const [dir, settings] = [await this.dir(), await this.settings()];
    const sim = await this.simulate(weekId, {});
    const only = groupIds && groupIds.length ? new Set(groupIds) : null;
    const rows = await this._activeLoad(settings), needs = await this._needs(weekId, rows, settings);
    const arch = await this._archTaught(weekId, settings);
    const pub = new Set();
    for (const wid of await this.weeks()) { if (wid >= weekId) continue; const p = await this._published(wid, await this._week(wid)); for (const l of p ? p.lessons : []) pub.add(l.groupId); }
    const gm = new Map(dir.groups.map((g) => [g.id, g])), tm = new Map(dir.teachers.map((t) => [t.id, t.short]));
    const groups = sim.groups.filter((g) => !only || only.has(g.groupId)).map((x) => {
      const g = gm.get(x.groupId) || {}, mine = rows.filter((r) => r.groupId === x.groupId);
      const fact = arch && arch.groups.has(x.groupId) ? 'archive' : mine.some((r) => r.taughtManual != null) ? 'manual' : pub.has(x.groupId) ? 'published' : 'plan';
      const months = new Map();
      for (const w of x.weeks) {
        const k = w.weekId.slice(0, 7), m = months.get(k) || { month: k, weeks: 0, pairs: 0, train: 0, practice: 0, dual: 0 };
        if (w.pairs || w.train) m.weeks++;
        m.pairs += w.pairs; m.train += w.train; m.practice += w.practice; m.dual += w.dual; months.set(k, m);
      }
      const lag = mine.reduce((n, r) => n + (r.kind === 'practice' ? 0 : (needs.get(r.id) || {}).lag || 0), 0);
      return { ...x, program: g.name || g.program || '', size: g.size || null, curator: g.curator || '', fact, lag: fact === 'plan' ? null : lag, progress: progressOf(x), months: [...months.values()],
        subjects: x.subjects.map((q) => ({ ...q, teachers: (q.teacherIds || []).map((t) => tm.get(t)).filter(Boolean) })) };
    });
    const teachers = only ? [] : sim.teachers.filter((t) => t.over.length);
    const y = +weekId.slice(0, 4) - (+weekId.slice(5, 7) >= 8 ? 0 : 1);
    return { weekId, year: `${y}/${y + 1}`, partial: !!only, groups, teachers, sum: progressSum(groups), hoursPerPair: sim.hoursPerPair,
      school: settings.schoolName, signature: settings.signature, maxPairs: settings.maxPairsPerDay, reserveWeeks: settings.reserveWeeks };
  }

  // График года: закрасить недели групп вариантом (study | mt | mf | all | off | custom | dual). Возвращает прежние периоды — для отмены
  async paintGraph({ items = [], kind, custom = null } = {}) {
    if (!['study', 'mt', 'mf', 'all', 'off', 'custom', 'dual'].includes(kind)) throw new Error('Неизвестный вариант недели');
    return this._with('dir', async () => {
      const d = await this.dir();
      const undo = [], groups = [];
      for (const it of items) {
        const g = d.groups.find((x) => x.id === it.groupId);
        if (!g || !(it.weekIds || []).length) continue;
        undo.push({ id: g.id, practice: deepClone(g.practice || []), ppAuto: g.ppAuto ? deepClone(g.ppAuto) : null });
        if (g.ppAuto) { // конец П/П считается сам: стёртые недели пропускаются, практика сдвигается дальше
          g.practice = (g.practice || []).filter((p) => !p.auto);
          const s = new Set(g.ppAuto.skip || []); for (const w of it.weekIds) if (kind === 'study') s.add(w); else s.delete(w); g.ppAuto.skip = [...s].sort();
        }
        g.practice = paintWeeks(g, [...it.weekIds].sort(), kind, custom, () => uid('P'));
        groups.push(g);
      }
      await this._syncPractice(d);
      await this._saveDir(d);
      this._log('graph', `График года: групп ${groups.length} — ${{ study: 'учёба', mt: 'П/П Пн–Чт', mf: 'П/П Пн–Пт', all: 'П/П Пн–Сб', off: 'без занятий', custom: 'П/П в свои дни', dual: 'дуальное обучение' }[kind]}`);
      return { groups: groups.map((g) => ({ id: g.id, practice: g.practice })), undo };
    });
  }

  // ---------- П/П: завуч задаёт начало, конец считается по часам нагрузки (lib/practice.js) ----------
  // дни П/П по архиву: Map(группа → Map(понедельник → Set дат)); неделя есть в Map, если архив по группе за неё есть
  async _archPractice() {
    const m = new Map();
    for (const w of await this._archAllWeeks()) for (const l of w.lessons) { if (!l.groupId) continue; if (!m.has(l.groupId)) m.set(l.groupId, new Map()); const x = m.get(l.groupId); if (!x.has(w.weekId)) x.set(w.weekId, new Set()); if (l.kind === 'practice' && !l.cancelled) x.get(w.weekId).add(l.date); }
    return m;
  }
  async _practiceCtx(d) {
    const settings = await this.settings(), rows = await this._activeLoad(settings, d), arch = await this._archPractice();
    const need = (g, from) => {
      const rs = rows.filter((r) => r.groupId === g.id && r.kind === 'practice'); if (!rs.length) return null;
      const b = rs.map((r) => eduYearBounds(weekIdOf(parseIso(from)), r));
      return { hours: rs.reduce((n, r) => n + (+r.hoursYear || 0), 0), start: isoDate(b[0].start), end: isoDate(new Date(Math.max(...b.map((x) => +x.end)))) };
    };
    const weeksOf = (g, n) => new Map([...(arch.get(g.id) || [])].filter(([w]) => w >= addDaysIso(n.start, -7) && w <= n.end));
    return { need, weeksOf, calc: (g) => { const n = g.ppAuto && need(g, g.ppAuto.from); return n ? autoPractice(g, n, settings, weeksOf(g, n)) : null; } };
  }
  async _syncPractice(d) {
    if (!d.groups.some((g) => g.ppAuto)) return [];
    const c = await this._practiceCtx(d), out = [];
    for (const g of d.groups) {
      const r = c.calc(g); if (!r) continue; const was = JSON.stringify([g.practice, g.ppAuto.res]);
      g.practice = r.practice; g.ppAuto.res = r.res; if (JSON.stringify([g.practice, g.ppAuto.res]) !== was) out.push(g.code);
    }
    return out;
  }
  async syncPractice() {
    return this._with('dir', async () => { const d = await this.dir(), ch = await this._syncPractice(d); if (ch.length) { await this._saveDir(d); this._log('graph', `Конец П/П пересчитан: ${ch.slice(0, 12).join(', ')}${ch.length > 12 ? '…' : ''}`); } return { changed: ch }; });
  }
  // Начала П/П: starts [{ groupId, from, days, restOff, hours, add }]; без starts — взять начала из уже стоящего графика.
  // apply: false — только показать, что получится
  async practiceStart({ starts = null, groupIds = null, apply = false } = {}) {
    return this._with('dir', async () => {
      const d = await this.dir(), c = await this._practiceCtx(d), items = [], undo = [];
      const list = starts || d.groups.filter((g) => !g.inactive && !g.ppAuto && (!groupIds || groupIds.includes(g.id))).map((g) => ({ groupId: g.id, ...startOf(g) })).filter((x) => x.from);
      const span = (g) => { const ps = (g.practice || []).filter((p) => p.kind !== 'dual' && (p.days || []).length); return ps.length ? { from: ps.reduce((m, p) => (p.from < m ? p.from : m), ps[0].from), to: ps.reduce((m, p) => (p.to > m ? p.to : m), ps[0].to) } : null; };
      for (const s of list) {
        const g = d.groups.find((x) => x.id === s.groupId); if (!g) continue;
        if (!/^\d{4}-\d\d-\d\d$/.test(s.from || '') || !(s.days || []).length) { const e = new Error('Укажите начало и дни практики'); e.status = 400; throw e; }
        const old = { id: g.id, practice: deepClone(g.practice || []), ppAuto: g.ppAuto ? deepClone(g.ppAuto) : null }, was = span(g), now = { ...g, ...startPractice(g, s, s.add) }, r = c.calc(now);
        if (!r) { items.push({ groupId: g.id, code: g.code, err: 'в нагрузке нет часов П/П' }); continue; }
        items.push({ groupId: g.id, code: g.code, was, from: s.from, ...r.res, practice: r.practice }); undo.push(old);
        if (apply) { g.ppAuto = { ...now.ppAuto, res: r.res }; g.practice = r.practice; }
      }
      if (apply && undo.length) { await this._saveDir(d); this._log('graph', `П/П: задано начало, конец по часам — групп ${undo.length}`); }
      return { items, undo: apply ? undo : [] };
    });
  }

  // ---------- замены ----------
  // Кто может заменить урок: свободен в это время (по звонкам и явке), не перегружен; выше — кто ведёт этот предмет,
  // кто ведёт эту группу, кто и так в этот день в лицее (рядом есть пара).
  async substitutes(weekId, lessonId, { exclude = [] } = {}) {
    const [w, dir, settings, load] = [await this._week(weekId), await this._dirFor(weekId), await this.settings(), await this.loadRows()];
    const l = w.draft.find((x) => x.id === lessonId);
    if (!l) throw new Error('Урок не найден');
    return this._subsFor(l, w.draft, dir, settings, load, exclude, await this._subCounts(weekId));
  }

  _subsFor(l, lessons, dir, settings, load, exclude = [], counts = null) {
    const lm = settings.lessonMinutes || 80;
    const gm = new Map(dir.groups.map((g) => [g.id, g]));
    const iv = (x) => { const g = gm.get(x.groupId) || {}; if (x.allDay) { const sp = groupSpan(g, lm); return [sp.s, sp.e]; } const s0 = toMin(x.start); return [s0, x.end ? toMin(x.end) : s0 + lm]; };
    const [s0, e0] = iv(l);
    const original = l.substituteFor || l.teacherIds || [];
    const subjKey = normSubject(l.subjectFull || l.subject).key;
    const strictT = dir.teachers.some((t) => t.kundolukId);
    const out = [];
    for (const t of dir.teachers) {
      if (strictT && !t.kundolukId) continue;
      if (original.includes(t.id) || exclude.includes(t.id) || (l.teacherIds || []).includes(t.id)) continue;
      if (!canTeach(t, l.day, s0, e0)) continue;
      const mine = lessons.filter((x) => x.id !== l.id && x.day === l.day && !x.cancelled && x.kind !== 'practice' && (x.teacherIds || []).includes(t.id));
      if (mine.some((x) => { const [a, b] = iv(x); return a < e0 && s0 < b; })) continue;
      const rows = load.filter((r) => (r.teacherIds || []).includes(t.id));
      const reasons = []; let score = 0;
      if (rows.some((r) => normSubject(r.subjectFull || r.subject).key === subjKey || r.subject === l.subject)) { score += 60; reasons.push('ведёт этот предмет'); }
      else if ((t.canSubjects || []).some((x) => normSubject(x).key === subjKey || x === l.subject)) { score += 45; reasons.push('может вести этот предмет (анкета)'); }
      if (rows.some((r) => r.groupId === l.groupId)) { score += 25; reasons.push('ведёт у этой группы'); }
      if (mine.length) {
        score += 15;
        const near = mine.some((x) => { const [a, b] = iv(x); return Math.abs(a - e0) <= 30 || Math.abs(s0 - b) <= 30; });
        if (near) { score += 15; reasons.push('пара рядом — без окна'); } else reasons.push(`в этот день ${mine.length} пар`);
      } else reasons.push('в этот день свободен — придётся прийти');
      const max = t.maxPerDay || settings.defaultMaxPerDay || 4;
      if (mine.length >= max) { score -= 40; reasons.push('уже максимум пар'); }
      score -= mine.length * 2;
      // при равных условиях — тот, кто заменял реже
      const was = counts ? counts.get(t.id) || 0 : 0; if (was) { score -= Math.min(24, was * 4); reasons.push(`заменял за месяц: ${was}`); }
      out.push({ teacherId: t.id, short: t.short, full: t.full || '', score, reasons, pairsThatDay: mine.length });
    }
    return out.sort((a, b) => b.score - a.score || a.short.localeCompare(b.short, 'ru')).slice(0, 25);
  }

  async setSubstitute(weekId, lessonId, teacherId) {
    return this._mutate(weekId, teacherId ? 'Замена' : 'Отмена замены', (w) => {
      const l = w.draft.find((x) => x.id === lessonId);
      if (!l) throw new Error('Урок не найден');
      if (!teacherId) { const orig = restoreOriginal(l); const keep = l.cancelled; for (const k of Object.keys(l)) delete l[k]; Object.assign(l, orig); if (keep) l.cancelled = keep; return { ok: true }; }
      if (!l.substituteFor) l.substituteFor = [...(l.teacherIds || [])];
      l.teacherIds = [teacherId];
      return { ok: true };
    });
  }

  // Урок не проведён (сорван): часы не засчитываются, долг сам переносится на следующие недели
  async cancelLesson(weekId, lessonId, reason) {
    return this._mutate(weekId, reason ? 'Урок не проведён' : 'Урок проведён', (w) => {
      const l = w.draft.find((x) => x.id === lessonId);
      if (!l) throw new Error('Урок не найден');
      if (reason) l.cancelled = { reason: String(reason).slice(0, 100), at: new Date().toISOString() }; else delete l.cancelled;
      return { ok: true };
    });
  }

  // Преподаватель отсутствует (дни): на каждый урок варианты по порядку —
  //   1) замена тем же предметом (другой преподаватель, свободный в это время);
  //   2) замена другим предметом группы: свободный преподаватель группы ведёт свой предмет (сначала — отстающий),
  //      а пропущенный предмет догоняется в следующие недели;
  //   3) любой свободный преподаватель (просто присмотр/консультация);
  //   4) не проводить — только пока у предмета пропущено меньше лимита часов (Настройки).
  async absence(weekId, teacherId, days) {
    const [w, dir, settings, load] = [await this._week(weekId), await this._dirFor(weekId), await this.settings(), await this.loadRows()];
    const rows = await this._activeLoad(settings);
    const needs = await this._needs(weekId, rows, settings, w.draft);
    const match = this._rowMatcher(rows);
    const ds = new Set((days || []).map(Number));
    const ls = w.draft.filter((l) => ds.has(l.day) && l.kind !== 'practice' && !l.cancelled && ((l.teacherIds || []).includes(teacherId) || (l.substituteFor || []).includes(teacherId)))
      .sort((a, b) => a.day - b.day || String(a.start).localeCompare(String(b.start)));
    const sim = deepClone(w.draft);
    const lm = settings.lessonMinutes || 80;
    const gm = new Map(dir.groups.map((g) => [g.id, g]));
    const ivOf = (x) => { const g = gm.get(x.groupId) || {}; if (x.allDay) { const sp = groupSpan(g, lm); return [sp.s, sp.e]; } const s0 = toMin(x.start); return [s0, x.end ? toMin(x.end) : s0 + lm]; };
    const maxMiss = settings.maxMissHours ?? 4;
    const counts = await this._subCounts(weekId);
    const missedNow = new Map([...needs].map(([id, n]) => [id, n.missed || 0]));
    const out = [];
    for (const l0 of ls) {
      const l = sim.find((x) => x.id === l0.id);
      const row = match(l);
      const g = gm.get(l.groupId) || {};
      const h = lessonHours(l, settings, g);
      const options = [];
      // 1) тот же предмет
      const same = this._subsFor({ ...l, substituteFor: l.substituteFor || l.teacherIds }, sim, dir, settings, load, [teacherId], counts);
      for (const c of same.filter((c) => c.reasons.includes('ведёт этот предмет')).slice(0, 5)) options.push({ type: 'teacher', teacherId: c.teacherId, label: `${c.short} — ${l.subject} (${c.reasons.join(', ')})`, score: c.reasons.includes('уже максимум пар') ? 30 : 100 + c.score }); // у кого день полон — после своих предметов группы
      // 2) другой предмет группы
      if (!l.allDay && row) {
        const [s0, e0] = ivOf(l);
        for (const r of rows.filter((r) => r.groupId === l.groupId && r.id !== row.id && r.kind === 'lesson' && (r.teacherIds || []).length)) {
          const tid = r.teacherIds[0];
          if (tid === teacherId) continue;
          const t = dir.teachers.find((x) => x.id === tid);
          if (!canTeach(t, l.day, s0, e0)) continue;
          const busy = sim.some((x) => x.id !== l.id && x.day === l.day && !x.cancelled && x.kind !== 'practice' && (x.teacherIds || []).includes(tid) && (() => { const [a, b] = ivOf(x); return a < e0 && s0 < b; })());
          if (busy) continue;
          const n = needs.get(r.id) || {};
          if (n.remaining != null && n.remaining < (settings.hoursPerPair || 2)) continue;
          const lag = n.lag || 0;
          options.push({ type: 'subject', teacherId: tid, rowId: r.id, label: `${t ? t.short : '?'} — ${r.subject} вместо ${l.subject}${lag > 0 ? ` (отстаёт на ${lag} ч)` : ''}`, score: 60 + Math.max(-20, Math.min(30, lag)) });
        }
      }
      // 3) любой свободный
      for (const c of same.filter((c) => !c.reasons.includes('ведёт этот предмет')).slice(0, 4)) options.push({ type: 'teacher', teacherId: c.teacherId, label: `${c.short} — замена (${c.reasons.join(', ')})`, score: 20 + c.score / 10 });
      // 4) не проводить — в пределах лимита
      const miss = row ? missedNow.get(row.id) || 0 : 0;
      const canSkip = !row || miss + h <= maxMiss;
      options.push({ type: 'cancel', label: canSkip ? `не проводить (пропущено ${miss} + ${h} из ${maxMiss} ч)` : `нельзя не проводить — пропущено уже ${miss} ч (лимит ${maxMiss})`, disabled: !canSkip, score: canSkip ? 5 : -1 });
      options.sort((a, b) => b.score - a.score);
      const best = options.find((o) => !o.disabled) || null;
      // применяем выбор в симуляции, чтобы следующие уроки не взяли того же человека
      if (best && best.type !== 'cancel') { if (!l.substituteFor) l.substituteFor = [...l.teacherIds]; l.teacherIds = [best.teacherId]; counts.set(best.teacherId, (counts.get(best.teacherId) || 0) + 1); }
      if (best && best.type === 'cancel' && row) missedNow.set(row.id, miss + h);
      out.push({ lessonId: l.id, day: l.day, start: l.start, end: l.end, allDay: !!l.allDay, subject: l.subject, groupCode: g.code, missed: miss, best: best ? options.indexOf(best) : -1, options, mustReplace: !canSkip });
    }
    return { lessons: out, maxMissHours: maxMiss };
  }

  // pairs: [{ lessonId, type: teacher|subject|cancel, teacherId, rowId, reason }]
  async applySubstitutes(weekId, pairs) {
    const load = await this.loadRows();
    return this._mutate(weekId, 'Замены', (w) => {
      let n = 0, cancelled = 0;
      for (const p of pairs || []) {
        const l = w.draft.find((x) => x.id === p.lessonId);
        if (!l) continue;
        const type = p.type || (p.teacherId ? 'teacher' : null);
        if (type === 'cancel') { l.cancelled = { reason: p.reason || 'преподаватель отсутствует', at: new Date().toISOString() }; cancelled++; continue; }
        if (!p.teacherId) continue;
        if (!l.substituteFor) l.substituteFor = [...(l.teacherIds || [])];
        if (type === 'subject') {
          const r = load.find((x) => x.id === p.rowId);
          if (r) { l.substituteSubject = l.substituteSubject || { subject: l.subject, subjectFull: l.subjectFull, kind: l.kind, loadRowId: l.loadRowId || null }; Object.assign(l, { subject: r.subject, subjectFull: r.subjectFull, kind: r.kind, loadRowId: r.id }); }
        }
        l.teacherIds = [p.teacherId]; n++;
      }
      return { count: n, cancelled };
    });
  }

  // ---------- анкета преподавателя ----------
  // Личная ссылка без входа: данные преподавателя уже заполнены, он подтверждает или исправляет.
  // Явка, кабинет, прочитанные часы, «могу заменить» — записываются сразу; исправления нагрузки — завучу на проверку.
  async surveyLinks() {
    return this._with('dir', async () => {
      const d = await this.dir();
      const strictT = d.teachers.some((t) => t.kundolukId);
      let ch = false;
      for (const t of d.teachers) if ((!strictT || t.kundolukId) && !t.surveyToken) { t.surveyToken = randToken(); ch = true; }
      if (ch) await this._saveDir(d);
      const sv = await this._surveys();
      const load = await this.loadRows();
      return d.teachers.filter((t) => t.surveyToken).map((t) => {
        const x = sv.byTeacher[t.id] || {};
        return { teacherId: t.id, short: t.short, full: t.full || '', token: t.surveyToken, rows: load.filter((r) => (r.teacherIds || []).includes(t.id)).length, openedAt: x.openedAt || null, submittedAt: x.submittedAt || null, editedByAdminAt: x.editedByAdminAt || null, viaCommon: !!x.viaCommon, review: (x.review || []).filter((r) => r.status === 'new').length };
      }).sort((a, b) => a.short.localeCompare(b.short, 'ru'));
    });
  }

  async _surveys() { return { byTeacher: {}, ...((await this.store.get('surveys')) || {}) }; }

  // ---------- общая ссылка анкеты: одна на всех, преподаватель находит себя по ФИО ----------
  async surveyCommon({ regen = false, enabled } = {}) {
    const sv = await this._surveys();
    const c = { ...(sv.common || {}) };
    if (!c.token || regen) { c.token = randToken(); c.createdAt = new Date().toISOString(); }
    if (enabled != null) c.enabled = !!enabled;
    if (c.enabled == null) c.enabled = true;
    if (JSON.stringify(c) !== JSON.stringify(sv.common || {})) { sv.common = c; await this.store.set('surveys', sv); if (regen) this._log('survey', 'Общая ссылка анкеты заменена — старая больше не работает'); }
    const opened = Object.values(sv.byTeacher).filter((x) => x.viaCommon).length;
    return { token: c.token, enabled: c.enabled, createdAt: c.createdAt, claimed: opened };
  }
  async _commonCheck(ct) {
    const sv = await this._surveys();
    if (!sv.common || !sv.common.token || sv.common.token !== ct || sv.common.enabled === false) { const e = new Error('Ссылка недействительна или выключена — спросите у завуча'); e.status = 404; throw e; }
    return sv;
  }
  // поиск себя по ФИО: «асанова», «Асанова Айгуль», «асанова а.» — показываем его группы и предметы, чтобы узнать себя
  async surveyFind(ct, q) {
    await this._commonCheck(ct);
    const norm = (x) => String(x || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яөүң\s]/gi, ' ').split(/\s+/).filter(Boolean);
    const qw = norm(q);
    if (!qw.length || qw[0].length < 3) return { items: [], hint: 'Введите фамилию (хотя бы 3 буквы)' };
    const d = await this.dir();
    const load = await this.loadRows();
    const gm = new Map(d.groups.map((g) => [g.id, g]));
    const strictT = d.teachers.some((t) => t.kundolukId);
    const scored = [];
    for (const t of d.teachers) {
      if (strictT && !t.kundolukId) continue;
      const tw = norm((t.full || '') + ' ' + (t.short || ''));
      // каждое слово запроса — начало какого-нибудь слова ФИО; фамилия (1-е слово) весит больше
      let sc = 0;
      for (const [i, w] of qw.entries()) {
        const hit = tw.findIndex((x) => x.startsWith(w) || (w.length >= 5 && x.startsWith(w.slice(0, -1))));
        if (hit < 0) { sc = -1; break; }
        sc += (hit === 0 ? 10 : 3) + (tw[hit] === w ? 2 : 0) - i;
      }
      if (sc > 0) scored.push([sc, t]);
    }
    scored.sort((a, b) => b[0] - a[0] || a[1].short.localeCompare(b[1].short, 'ru'));
    const items = scored.slice(0, 6).map(([, t]) => {
      const rows = load.filter((r) => (r.teacherIds || []).includes(t.id) && gm.has(r.groupId));
      const groups = [...new Set(rows.map((r) => gm.get(r.groupId).code))];
      const subjects = [...new Set(rows.map((r) => r.subject))];
      return { teacherId: t.id, name: t.full || t.short, groups: groups.slice(0, 8), moreGroups: Math.max(0, groups.length - 8), subjects: subjects.slice(0, 6), moreSubjects: Math.max(0, subjects.length - 6), rows: rows.length };
    });
    return { items, hint: items.length ? '' : 'Не нашли. Проверьте фамилию или спросите у завуча личную ссылку.' };
  }
  // «Это я» → личная ссылка (её и сохраняем в закладки: там же «Моё расписание»)
  async surveyClaim(ct, teacherId) {
    await this._commonCheck(ct);
    return this._with('dir', async () => {
      const d = await this.dir();
      const t = d.teachers.find((x) => x.id === teacherId);
      if (!t) { const e = new Error('Преподаватель не найден'); e.status = 404; throw e; }
      if (!t.surveyToken) { t.surveyToken = randToken(); await this._saveDir(d); }
      const sv = await this._surveys();
      const x = sv.byTeacher[t.id] || {};
      sv.byTeacher[t.id] = { ...x, viaCommon: true, claimedAt: x.claimedAt || new Date().toISOString() };
      await this.store.set('surveys', sv);
      return { token: t.surveyToken, already: !!x.submittedAt };
    });
  }

  async _surveyTeacher(token) {
    const d = await this.dir();
    const t = token && d.teachers.find((x) => x.surveyToken === token);
    if (!t) { const e = new Error('Ссылка недействительна — попросите новую у завуча'); e.status = 404; throw e; }
    return { d, t };
  }

  async surveyGet(token) {
    const { d, t } = await this._surveyTeacher(token);
    const settings = await this.settings();
    const weekId = weekIdOf(new Date());
    const load = await this.loadRows();
    const gm = new Map(d.groups.map((g) => [g.id, g]));
    const rows = (await this._activeLoad(settings));
    const needs = await this._needs(weekId, rows, settings);
    const mine = load.filter((r) => (r.teacherIds || []).includes(t.id) && gm.has(r.groupId)).map((r) => {
      const n = needs.get(r.id) || {};
      return { rowId: r.id, group: gm.get(r.groupId).code, subject: r.subject, subjectFull: r.subjectFull || r.subject, kind: r.kind, subgroup: r.subgroup || 0, hoursYear: r.hoursYear, taughtCalc: n.taught ?? null, taughtManual: r.taughtManual ?? null };
    }).sort((a, b) => a.group.localeCompare(b.group) || a.subject.localeCompare(b.subject));
    // что он ведёт по расписанию (последняя неделя с уроками), но чего нет в его нагрузке
    const seen = new Map();
    for (const wid of (await this.weeks()).slice(-3)) {
      const w = await this._week(wid);
      for (const l of w.draft) if ((l.teacherIds || []).includes(t.id) && gm.has(l.groupId) && l.kind !== 'practice') { const k = l.groupId + '|' + l.subject; seen.set(k, { group: gm.get(l.groupId).code, groupId: l.groupId, subject: l.subject, inLoad: mine.some((r) => r.group === gm.get(l.groupId).code && r.subject === l.subject) }); }
    }
    // по архиву (как реально прошло): что вёл, а в его нагрузке этого нет
    for (const w of await this._archAllWeeks()) for (const l of w.lessons) {
      if (l.jointOf || !l.teacherIds.includes(t.id) || !gm.has(l.groupId) || l.kind === 'practice' || l.cancelled) continue;
      const subj = l.loadRowId ? (load.find((r) => r.id === l.loadRowId) || {}).subject || l.subject : l.subjectFull || l.subject;
      if (mine.some((r) => r.rowId === l.loadRowId)) continue;
      const k = l.groupId + '|' + subj;
      const x0 = seen.get(k) || { group: gm.get(l.groupId).code, groupId: l.groupId, subject: subj, inLoad: false, hours: 0, archive: true };
      x0.hours = (x0.hours || 0) + (+l.hours || 0); seen.set(k, x0);
    }
    const vacancies = load.filter((r) => !(r.teacherIds || []).length && r.kind !== 'practice' && gm.has(r.groupId)).map((r) => ({ rowId: r.id, group: gm.get(r.groupId).code, subject: r.subject, hoursYear: r.hoursYear }));
    const sv = await this._surveys();
    const x = sv.byTeacher[t.id] || {};
    if (!x.openedAt) { x.openedAt = new Date().toISOString(); sv.byTeacher[t.id] = x; await this.store.set('surveys', sv); }
    return {
      teacher: { short: t.short, full: t.full || '', avail: t.avail || [null, null, null, null, null, null], offDays: t.offDays || [], room: t.room || '', maxPerDay: t.maxPerDay || null, canSubjects: t.canSubjects || [] },
      rows: mine, fromSchedule: [...seen.values()].filter((v) => !v.inLoad), vacancies,
      groups: d.groups.filter((g) => !g.inactive).map((g) => ({ id: g.id, code: g.code })).sort((a, b) => a.code.localeCompare(b.code)),
      subjects: [...new Set(load.map((r) => r.subject))].sort((a, b) => a.localeCompare(b, 'ru')),
      rooms: [...new Set([...d.rooms.map((r) => r.name), ...d.teachers.map((y) => y.room)].filter(Boolean))].sort(),
      days: settings.daysPerWeek || 6, weekLabel: weekLabel(weekId), submittedAt: x.submittedAt || null, answers: x.answers || null, prefilledAt: x.prefilledAt || null, prefillNote: x.prefillNote || null,
    };
  }

  async surveySubmit(token, a = {}, { byAdmin = false, fromArchive = false } = {}) {
    const { t } = await this._surveyTeacher(token);
    const weekId = weekIdOf(new Date());
    const review = [];
    const item = (kind, text, extra = {}) => review.push({ id: uid('V'), kind, text, status: 'new', ...extra });
    // сразу: явка, кабинет, максимум пар, «могу заменить»
    const avail = Array.isArray(a.avail) ? a.avail.slice(0, 6).map((v) => (v === 'off' ? 'off' : v && (v.from || v.to) ? { from: v.from || null, to: v.to || null } : null)) : null;
    await this._with('dir', async () => {
      const d = await this.dir();
      const tt = d.teachers.find((x) => x.id === t.id);
      if (avail) { tt.avail = avail; tt.offDays = []; }
      if (a.room != null) tt.room = String(a.room).slice(0, 40).trim();
      if (a.maxPerDay != null) tt.maxPerDay = +a.maxPerDay || null;
      if (Array.isArray(a.canSubjects)) tt.canSubjects = a.canSubjects.map(String).slice(0, 30);
      await this._saveDir(d);
    });
    // нагрузка: прочитано — сразу; остальное — на проверку
    const all = await this.loadRows();
    const dir = await this.dir();
    const gcode = (id) => (dir.groups.find((g) => g.id === id) || {}).code || '?';
    for (const r of a.rows || []) {
      const row = all.find((x) => x.id === r.rowId && (x.teacherIds || []).includes(t.id));
      if (!row) continue;
      const name = `${gcode(row.groupId)} · ${row.subject}`;
      if (r.taught != null && r.taught !== '' && +r.taught >= 0) { row.taughtManual = Math.min(+r.taught, row.hoursYear || 9999); row.taughtAsOf = weekId; }
      if (r.wrong === 'not-mine') item('notMine', `${name}: «не веду этот предмет»${r.note ? ' — ' + r.note : ''}`, { rowId: row.id });
      if (r.wrong === 'hours' && +r.hours) item('hours', `${name}: часов в год не ${row.hoursYear}, а ${+r.hours}${r.note ? ' — ' + r.note : ''}`, { rowId: row.id, hours: +r.hours });
      if (r.wrong === 'shared') item('note', `${name}: ведёт вместе с другим преподавателем — ${r.note || '(не указано)'}`, { rowId: row.id });
      if (r.subgroups) item('note', `${name}: группа делится на подгруппы${r.note && r.wrong !== 'shared' ? ' — ' + r.note : ''}`, { rowId: row.id });
      if (r.wrong === 'other' && r.note) item('note', `${name}: ${r.note}`, { rowId: row.id });
    }
    for (const v of a.vacancies || []) {
      const row = all.find((x) => x.id === v && !(x.teacherIds || []).length);
      if (row) item('vacancy', `${gcode(row.groupId)} · ${row.subject}: в нагрузке вакансия — «веду я»`, { rowId: row.id });
    }
    for (const m of a.missing || []) if (m && m.groupId && m.subject) item('missing', `${gcode(m.groupId)} · ${m.subject}: нет в нагрузке Kundoluk${+m.hours ? `, ${+m.hours} ч в год` : ''}${m.note ? ' — ' + m.note : ''} — добавить в Kundoluk`, { groupId: m.groupId });
    for (const p of a.poDays || []) if (p && p.groupId && (p.days || []).length) item('poDays', `${gcode(p.groupId)}: П/О по ${p.days.map((x) => DAYS_SHORT_RU[x]).join(', ')}${p.together ? ' (вместе с другой группой)' : ''}`, { groupId: p.groupId, days: p.days.map(Number) });
    if (a.comment) item('note', `Комментарий: ${String(a.comment).slice(0, 500)}`);
    await this.store.set('load', { rows: all });
    const sv = await this._surveys();
    const prev = sv.byTeacher[t.id] || {};
    sv.byTeacher[t.id] = fromArchive
      ? { ...prev, answers: a, prefilledAt: new Date().toISOString(), prefillApplied: true, review: [...(prev.review || []).filter((x) => x.status !== 'new'), ...review] }
      : byAdmin
      ? { ...prev, submittedAt: prev.submittedAt || new Date().toISOString(), editedByAdminAt: new Date().toISOString(), answers: a, review: [...(prev.review || []).filter((x) => x.status !== 'new'), ...review] }
      : { ...prev, submittedAt: new Date().toISOString(), answers: a, review: [...(prev.review || []).filter((x) => x.status !== 'new'), ...review] };
    await this.store.set('surveys', sv);
    if (!fromArchive) this._log('survey', byAdmin ? `Анкета ${t.short}: исправлена завучем` : `Анкета: ${t.short} ответил${review.length ? `, на проверку ${review.length}` : ''}`);
    return { ok: true, review: review.length };
  }

  async surveyReview() {
    const [sv, d] = [await this._surveys(), await this.dir()];
    const out = [];
    for (const [tid, x] of Object.entries(sv.byTeacher)) for (const r of x.review || []) out.push({ ...r, teacherId: tid, teacher: (d.teachers.find((t) => t.id === tid) || {}).short || '?' });
    return out.sort((a, b) => (a.status === 'new' ? 0 : 1) - (b.status === 'new' ? 0 : 1) || a.teacher.localeCompare(b.teacher, 'ru'));
  }

  // Решение завуча: accept — применить (что можно применить в программе), done — исправлено в Kundoluk, reject — отклонить
  async surveyDecide(teacherId, itemId, action) {
    const sv = await this._surveys();
    const x = sv.byTeacher[teacherId];
    const it = x && (x.review || []).find((r) => r.id === itemId);
    if (!it) throw new Error('Пункт не найден');
    if (action === 'accept') {
      const all = await this.loadRows();
      const row = it.rowId && all.find((r) => r.id === it.rowId);
      if (it.kind === 'hours' && row) row.hoursOverride = it.hours;
      if (it.kind === 'vacancy' && row) { row.teacherIds = [teacherId]; row.teacherFrom = 'survey'; }
      if (it.kind === 'notMine' && row) { row.teacherIds = (row.teacherIds || []).filter((t) => t !== teacherId); row.teacherFrom = undefined; }
      await this.store.set('load', { rows: all });
      if (it.kind === 'poDays') {
        const g = (await this.dir()).groups.find((y) => y.id === it.groupId);
        const settings = await this.settings();
        const rules = (settings.subjectRules || []).filter((r) => !(r.subject === 'П/О' && r.group === (g && g.code)));
        rules.push({ id: uid('S'), subject: 'П/О', group: g ? g.code : '', room: '', notPairs: [], days: it.days });
        await this.saveSubjectRules(rules);
      }
    }
    it.status = action === 'reject' ? 'rejected' : action === 'done' ? 'done' : 'accepted';
    it.decidedAt = new Date().toISOString();
    await this.store.set('surveys', sv);
    this._log('survey', `${it.status === 'rejected' ? 'Отклонено' : it.status === 'done' ? 'Учтено' : 'Принято'}: ${it.text}`);
    return { ok: true, status: it.status };
  }

  // ---------- удаление групп ----------
  // Удалить группы: уроки в черновиках, нагрузка, соответствия. Группа Kundoluk запоминается как удалённая —
  // при следующей загрузке из Kundoluk не вернётся (вернуть можно в Справочники → Kundoluk).
  async deleteGroups(ids) {
    const set = new Set(ids || []);
    const res = await this._with('dir', async () => {
      const d = await this.dir();
      const gone = d.groups.filter((g) => set.has(g.id));
      for (const g of gone) if (g.kundolukId) d.removedKd.push({ kundolukId: g.kundolukId, code: g.code, name: g.kundolukName || '' });
      d.groups = d.groups.filter((g) => !set.has(g.id));
      for (const k of Object.keys(d.groupAliases)) if (set.has(d.groupAliases[k])) delete d.groupAliases[k];
      for (const k of Object.keys(d.subjectMap)) if (set.has(k.split('|')[0])) delete d.subjectMap[k];
      await this._saveDir(d);
      await this.store.set('load', { rows: (await this.loadRows()).filter((r) => !set.has(r.groupId)) });
      return { groups: gone.map((g) => g.code) };
    });
    let lessons = 0;
    for (const wid of await this.weeks()) await this._with('week:' + wid, async () => {
      const w = await this._week(wid);
      const keep = w.draft.filter((l) => !set.has(l.groupId));
      if (keep.length !== w.draft.length) { this._snapshot(w, 'Удаление групп'); lessons += w.draft.length - keep.length; w.draft = keep; await this._saveWeek(w); }
    });
    this._log('dir', `Удалены группы: ${res.groups.join(', ')}`);
    return { ...res, lessons };
  }

  async restoreKdGroups(kundolukIds) {
    return this._with('dir', async () => {
      const d = await this.dir();
      const set = new Set(kundolukIds || d.removedKd.map((x) => x.kundolukId));
      d.removedKd = d.removedKd.filter((x) => !set.has(x.kundolukId));
      await this._saveDir(d);
      return { restored: set.size };
    });
  }

  async applyGenerated(weekId, lessons) {
    return this._mutate(weekId, 'Автогенерация', (w) => { w.draft = lessons; return { count: lessons.length }; });
  }

  // ---------- справочники ----------
  async saveDirectory(patch) {
    return this._with('dir', async () => {
      const d = await this.dir();
      for (const k of ['groups', 'teachers', 'rooms']) {
        if (!patch[k]) continue;
        for (const item of patch[k]) {
          if (item._delete) { d[k] = d[k].filter((x) => x.id !== item.id); continue; }
          if (k === 'groups' && 'inactive' in item) item.hiddenManual = !!item.inactive; // скрыли сами — загрузка из Kundoluk не вернёт
          const i = d[k].findIndex((x) => x.id === item.id);
          if (k === 'teachers' && item.short) { const p = parseTeacher(item.short); if (p) item.key = p.key; }
          if (k === 'groups' && item.code) item.key = groupCodeKey(item.code);
          if (i >= 0) d[k][i] = { ...d[k][i], ...item }; else d[k].push({ id: item.id || uid(k[0].toUpperCase()), ...item });
          if (k === 'groups' && item.slots && !('bellId' in item && item.bellId)) {
            const g = d.groups.find((x) => x.id === item.id);
            if (g && !g.bellId) g.ends = item.slots.map((t) => addMin(t, (this.defaults.lessonMinutes || 80)));
          }
          if (k === 'groups' && 'shiftManual' in item && !('bellId' in item)) {
            const g = d.groups.find((x) => x.id === item.id);
            g.shiftManual = item.shiftManual ? +item.shiftManual : null;
            if (!g.bellManual) { g.bellId = null; this._applyBells({ groups: [g] }, await this.settings()); }
          }
          // выбор звонков вручную
          if (k === 'groups' && 'bellId' in item) {
            const g = d.groups.find((x) => x.id === item.id);
            if ('shiftManual' in item) g.shiftManual = item.shiftManual ? +item.shiftManual : null;
            const settings = await this.settings();
            if (item.bellId) { g.bellManual = true; const b = allBells(settings).find((x) => x.id === item.bellId); if (b) { applyBell(g, b, settings.lessonMinutes); g.bellHow = 'manual'; } }
            else { g.bellManual = false; g.bellId = null; this._applyBells({ groups: [g] }, settings); }
          }
        }
      }
      if (patch.subjectAliases) d.subjectAliases = { ...d.subjectAliases, ...patch.subjectAliases };
      if (patch.groups) await this._syncPractice(d);
      await this._saveDir(d);
      return d;
    });
  }

  // объединить дубликаты преподавателей (опечатки) — правит все недели и нагрузку
  async mergeTeachers(fromId, toId) {
    if (fromId === toId) return { ok: true };
    const d = await this.dir();
    const from = d.teachers.find((t) => t.id === fromId);
    d.teachers = d.teachers.filter((t) => t.id !== fromId);
    for (const k of Object.keys(d.teacherAliases)) if (d.teacherAliases[k] === fromId) d.teacherAliases[k] = toId;
    if (from) d.teacherAliases[from.key] = toId;
    await this._saveDir(d);
    const swap = (ids) => [...new Set((ids || []).map((x) => (x === fromId ? toId : x)))];
    for (const wid of await this.weeks()) {
      await this._with('week:' + wid, async () => { const w = await this._week(wid); for (const l of w.draft) l.teacherIds = swap(l.teacherIds); await this._saveWeek(w); });
    }
    const rows = await this.loadRows();
    for (const r of rows) r.teacherIds = swap(r.teacherIds);
    await this.store.set('load', { rows });
    return { ok: true };
  }

  // ---------- Kundoluk: привязка групп и преподавателей ----------
  _linkGroup(d, { objectId, gradeName }, report, opts = {}) {
    const code = kundolukGradeCode(gradeName);
    const key = groupCodeKey(code);
    let g = objectId && d.groups.find((x) => x.kundolukId === objectId);
    if (!g) g = d.groups.find((x) => x.key === key && !x.kundolukId) || (d.groupAliases[key] && d.groups.find((x) => x.id === d.groupAliases[key] && !x.kundolukId));
    if (!g) {
      // «САр-26» (Excel) ↔ «СА-26» (Kundoluk): те же цифры, буквы отличаются на 1
      const digits = (x) => (x.match(/\d+/g) || []).join('/');
      const letters = (x) => x.replace(/[^A-ZА-Я]/g, '');
      const cand = d.groups.filter((x) => !x.kundolukId && digits(x.key) === digits(key) && levenshtein(letters(x.key), letters(key)) <= 1);
      if (cand.length === 1) { g = cand[0]; report && report.fuzzy.push(`группа ${g.code} ↔ ${clean(gradeName)}`); }
    }
    if (!g) {
      g = { id: uid('G'), code, key, name: '', slots: opts.slots || ['08:00', '09:30', '11:00', '12:30'], offDays: [], section: NO_SECTION, sectionOrder: 90, inactive: !!opts.inactive };
      d.groups.push(g);
      report && report.groupsNew.push(code);
    }
    g.kundolukId = objectId || g.kundolukId; g.kundolukName = clean(gradeName);
    return g;
  }

  _linkTeacher(d, { id, name }, report) {
    const full = clean(name);
    const p = parseTeacher(full);
    if (!p) return null;
    let t = id && d.teachers.find((x) => x.kundolukId === id);
    if (!t) { const same = d.teachers.filter((x) => x.key === p.key && !x.kundolukId); if (same.length === 1) t = same[0]; }
    if (!t && d.teacherAliases[p.key]) t = d.teachers.find((x) => x.id === d.teacherAliases[p.key] && !x.kundolukId);
    if (!t) { // опечатка в Excel: «Айбашева Б.» ↔ «Айбашова Б.К.»
      const sim = d.teachers.filter((x) => !x.kundolukId && teacherSimilar(x, p));
      if (sim.length === 1) { t = sim[0]; report && report.fuzzy.push(`преподаватель ${t.short} ↔ ${full}`); }
    }
    if (!t) { t = { id: uid('T'), key: p.key, short: p.short, full: '', maxPerDay: null, offDays: [], room: '' }; d.teachers.push(t); report && report.teachersNew.push(p.short); }
    t.kundolukId = id || t.kundolukId;
    // полное ФИО — самое длинное из известных
    if (!t.full || full.length > t.full.length) t.full = full;
    if (t.key !== p.key) d.teacherAliases[p.key] = t.id;
    return t;
  }

  // Справочники из Kundoluk (ответы API: группы, преподаватели, кабинеты) — через мост или с сервера
  async applyKundolukDirectory({ grades = [], teachers = [], rooms = [], bells = null }) {
    return this._with('dir', async () => {
      const d = await this.dir();
      const report = { groups: 0, teachers: 0, rooms: 0, groupsNew: [], teachersNew: [], fuzzy: [] };
      const removed = new Set((d.removedKd || []).map((x) => x.kundolukId));
      for (const gr of grades) {
        if (removed.has(gr.objectId)) continue; // группу удалили в программе
        const g = this._linkGroup(d, gr, report, { inactive: true });
        Object.assign(g, { curator: gr.staffName || g.curator, size: gr.gradeStudentNumber ?? g.size, program: gr.uniEduProgramName || g.program, course: gr.courseProgram || g.course });
        if (gr.gradeShift) g.shift = +gr.gradeShift;
        g.kundolukBellId = gr.bellId || null;
        if (gr.isActive === false) g.inactive = true;
        report.groups++;
      }
      for (const t of teachers) { if (this._linkTeacher(d, { id: t.teacherId || t.objectId, name: t.goodName || t.staffFullName || t.name }, report)) report.teachers++; }
      for (const r of rooms) {
        let x = d.rooms.find((y) => y.kundolukId === r.objectId || y.name === r.roomName);
        if (!x) { x = { id: uid('R'), name: r.roomName }; d.rooms.push(x); }
        Object.assign(x, { kundolukId: r.objectId, capacity: r.capacity, description: r.description, floor: r.floor, isAvailable: r.isAvailable });
        report.rooms++;
      }
      if (bells && bells.length) await this.saveSettings({ kundolukBells: bells });
      report.bells = this._applyBells(d, await this.settings());
      await this._saveDir(d);
      return report;
    });
  }

  // Нагрузка из Kundoluk: GetUniStaffLoadDetail по каждой группе.
  // Часы в год → пар в неделю = часы / часов в паре / учебных недель (настройка), практика — 0.
  async importKundolukLoad({ details = [] }) {
    const settings = await this.settings();
    const hpp = settings.hoursPerPair || 2, weeks = settings.studyWeeks || 34;
    const report = { groups: 0, rows: 0, kept: 0, groupsNew: [], teachersNew: [], fuzzy: [], hours: 0 };
    const old = await this.loadRows();
    const rows = [];
    const touched = new Set();
    const idMap = new Map();
    await this._with('dir', async () => {
      const d = await this.dir();
      for (const det of details) {
        if (!det || !det.gradeId || (d.removedKd || []).some((x) => x.kundolukId === det.gradeId)) continue;
        const g = this._linkGroup(d, { objectId: det.gradeId, gradeName: det.gradeName }, report, { inactive: false });
        if (g.inactive && !g.hiddenManual) g.inactive = false;
        touched.add(g.id); report.groups++;
        for (const it of det.items || []) {
          const t = it.staffId && it.isAssigned !== false ? this._linkTeacher(d, { id: it.staffId, name: it.staffName }, report) : null;
          const subj = normSubject(it.subjectName, d.subjectAliases);
          const yearHour = +it.yearHour || 0;
          const rate = subj.kind === 'practice' ? 0 : Math.round((yearHour / hpp / weeks) * 100) / 100;
          const auto = subj.kind === 'practice' || !yearHour ? 0 : Math.max(1, Math.round(rate));
          const sg = String(it.groupName || '').match(/\d/);
          const row = {
            id: 'K' + it.objectId, groupId: g.id, subject: subj.short, subjectFull: clean(it.subjectName), kind: subj.kind,
            teacherIds: t ? [t.id] : [], pairsPerWeek: auto, rate, hoursYear: yearHour, remainingHour: it.remainingHour ?? null, taughtHour: it.taughtHour ?? null, yearStart: det.yearStart || null, yearEnd: det.yearEnd || null,
            room: '', subgroup: sg ? +sg[0] : 0, source: 'kundoluk',
            kd: { loadId: det.objectId, itemId: it.objectId, gradeId: det.gradeId, subjectId: it.subjectId, staffId: it.staffId || null, staffSubjectId: it.staffSubjectId || null, gradeSubjectGroupId: it.gradeSubjectGroupId || null, groupName: it.groupName || '' },
          };
          // ручные правки и кабинет из прошлой нагрузки сохраняем
          const prev = old.find((r) => r.kd && r.kd.itemId === it.objectId) || old.find((r) => r.groupId === g.id && r.subject === row.subject && (r.subgroup || 0) === row.subgroup && String(r.teacherIds) === String(row.teacherIds));
          if (prev) {
            if (prev.room) row.room = prev.room;
            if (prev.taughtManual != null) { row.taughtManual = prev.taughtManual; row.taughtAsOf = prev.taughtAsOf; }
            if (prev.hoursOverride) row.hoursOverride = prev.hoursOverride;
            if (!row.teacherIds.length && prev.teacherFrom === 'survey' && prev.teacherIds.length) { row.teacherIds = prev.teacherIds; row.teacherFrom = 'survey'; }
            if (prev.manual) { row.pairsPerWeek = prev.pairsPerWeek; row.manual = true; report.kept++; }
            if (!row.teacherIds.length && prev.teacherFrom === 'excel' && prev.teacherIds.length) { row.teacherIds = prev.teacherIds; row.teacherFrom = 'excel'; }
            if (prev.id !== row.id) idMap.set(prev.id, row.id);
          }
          if (!row.room && t && t.room) row.room = '';
          rows.push(row); report.rows++; report.hours += yearHour;
        }
      }
      // новые группы из нагрузки — сразу на звонки
      this._applyBells({ groups: d.groups.filter((g) => touched.has(g.id) && !g.bellId) }, settings);
      await this._saveDir(d);
    });
    const keep = old.filter((r) => !touched.has(r.groupId));
    await this.store.set('load', { rows: [...keep, ...rows] });
    await this.saveSettings({ kundolukLoadAt: new Date().toISOString() });
    await this.syncPractice();
    // старые id строк → новые (в уроках черновиков и в памяти соответствий)
    if (idMap.size) {
      for (const wid of await this.weeks()) await this._with('week:' + wid, async () => {
        const w = await this._week(wid); let ch = false;
        for (const l of w.draft) if (l.loadRowId && idMap.has(l.loadRowId)) { l.loadRowId = idMap.get(l.loadRowId); ch = true; }
        if (ch) await this._saveWeek(w);
      });
      await this._with('dir', async () => { const d = await this.dir(); for (const k of Object.keys(d.subjectMap)) if (idMap.has(d.subjectMap[k])) d.subjectMap[k] = idMap.get(d.subjectMap[k]); await this._saveDir(d); });
    }
    return report;
  }

  // Готовность к записи в Kundoluk: у каждого урока должны быть группа, предмет и преподаватель с ID Kundoluk
  async kundolukPlan(weekId, version) {
    const [dir, load, settings] = [await this.dir(), await this.loadRows(), await this.settings()];
    const v = version === 'draft' ? null : await this.getVersion(weekId, version);
    const lessons = v ? v.lessons : (await this._week(weekId)).draft;
    const gm = new Map(dir.groups.map((g) => [g.id, g])), tm = new Map(dir.teachers.map((t) => [t.id, t]));
    const match = this._rowMatcher(load.filter((r) => r.kd));
    const items = [], problems = new Map();
    const bad = (k, l) => { if (!problems.has(k)) problems.set(k, []); problems.get(k).push(l.id); };
    let cancelled = 0, replaced = 0; const subs = [], off = [], sent = (await this._week(weekId)).kdSubs || {}, name = (id) => (tm.get(id) || {}).short || '?', hm = (t) => String(t || '').padStart(5, '0');
    for (const l0 of lessons) {
      if (l0.kind === 'practice') continue;
      if (l0.cancelled) { cancelled++; const g0 = gm.get(l0.groupId) || {}; off.push({ lessonId: l0.id, group: g0.code || '?', date: addDaysIso(weekId, l0.day), start: l0.start, subject: l0.subject }); continue; } // не проводится — в Kundoluk не пишем
      if (l0.substituteFor) replaced++; // замены в Kundoluk оформляются отдельно: в жүгүртмө — тот, кто ведёт предмет
      const l = restoreOriginal(l0);
      const g = gm.get(l.groupId) || {};
      const row = match(l);
      const t = tm.get((l.teacherIds || [])[0]) || {};
      // замена одного урока: кто вместо кого; заменяющий должен вести этот предмет (или свой — при замене предмета)
      if (l0.substituteFor && row && row.kd && g.kundolukId) {
        const to = (l0.teacherIds || [])[0], swap = !!l0.substituteSubject, r2 = swap ? match(l0) : load.find((r) => r.kd && r.kd.subjectId === row.kd.subjectId && (r.teacherIds || []).includes(to)), sp = l.allDay ? groupSpan(g, settings.lessonMinutes) : l, was = sent[l0.id];
        subs.push({ lessonId: l0.id, groupId: g.id, group: g.code, gradeName: g.kundolukName || g.code, date: addDaysIso(weekId, l.day), bell: `${hm(sp.start)}-${hm(sp.end)}`, subject: l.subject, from: name((l.teacherIds || [])[0]), to: name(to), toFull: (tm.get(to) || {}).full || name(to), toId: to, swap, newSubject: swap ? l0.subject : '', staffSubjectId: row.kd.staffSubjectId, toStaffSubjectId: (r2 && r2.kd && r2.kd.staffSubjectId) || null, sent: was && was.to === to ? was.at : null });
      }
      if (!g.kundolukId) bad(`группа ${g.code || '?'} не связана с Kundoluk`, l);
      else if (!row) bad(`${g.code}: «${l.subject}» нет в нагрузке Kundoluk`, l);
      else if (!(l.teacherIds || []).length) bad(`${g.code}: «${l.subject}» без преподавателя`, l);
      else if (!t.kundolukId) bad(`преподаватель ${t.short || '—'} не связан с Kundoluk`, l);
      else {
        const base = { lessonId: l.id, day: l.day, room: l.room, subgroup: l.subgroup || 0, gradeId: g.kundolukId, subjectId: row.kd.subjectId, staffId: t.kundolukId, staffSubjectId: row.kd.staffSubjectId, gradeSubjectGroupId: row.kd.gradeSubjectGroupId, bellId: g.bellId || null };
        const kw = (g.kdWeeks || []).find((x) => x.weekId === weekId);
        base.kdWeekId = kw ? kw.kdWeekId : null;
        base.jugurtmo = jugurtmoOf(g).name || null;
        // в Kundoluk П/О хранится одним уроком на весь день (1-я пара, звонок «13:00-17:20»)
        if (l.allDay) { const sp = groupSpan(g, settings.lessonMinutes); items.push({ ...base, start: sp.start, end: sp.end, pair: 1, wholeDay: true }); }
        else items.push({ ...base, start: l.start, end: l.end, pair: l.pair });
      }
    }
    return { weekId, version: v ? v.version : null, total: items.length + [...problems.values()].reduce((s, x) => s + x.length, 0), ready: items.length, signs: (await this._week(weekId)).kdPub || {}, cancelled, replaced, subs, off, stale: Object.entries(sent).filter(([id, x]) => !subs.some((y) => y.lessonId === id && y.toId === x.to)).map(([lessonId, x]) => ({ lessonId, ...x })), items, problems: [...problems.entries()].map(([msg, ids]) => ({ msg, count: ids.length, lessonIds: ids })).sort((a, b) => b.count - a.count) };
  }

  // Убрать локальные группы/преподавателей (созданные из Excel до связки с Kundoluk) и всё, что к ним привязано.
  // Опубликованные версии не трогаем — это история.
  async cleanupLocal({ dry = false } = {}) {
    return this._with('dir', async () => {
      const d = await this.dir();
      const gOut = new Set(d.groups.filter((g) => !g.kundolukId).map((g) => g.id));
      const tOut = new Set(d.teachers.filter((t) => !t.kundolukId).map((t) => t.id));
      const load = await this.loadRows();
      const rowsOut = load.filter((r) => gOut.has(r.groupId) || r.source !== 'kundoluk');
      const res = { groups: [...gOut].map((id) => d.groups.find((g) => g.id === id).code), teachers: [...tOut].map((id) => d.teachers.find((t) => t.id === id).short), loadRows: rowsOut.length, lessons: 0, lessonsTeacherless: 0 };
      const weeks = await this.weeks();
      for (const wid of weeks) {
        const w = await this._week(wid);
        res.lessons += w.draft.filter((l) => gOut.has(l.groupId)).length;
        res.lessonsTeacherless += w.draft.filter((l) => !gOut.has(l.groupId) && (l.teacherIds || []).some((t) => tOut.has(t))).length;
      }
      if (dry) return res;
      const keepRows = load.filter((r) => !rowsOut.includes(r));
      const rowTeachers = new Map(keepRows.map((r) => [r.id, r.teacherIds || []]));
      for (const wid of weeks) await this._with('week:' + wid, async () => {
        const w = await this._week(wid);
        const before = JSON.stringify(w.draft);
        w.draft = w.draft.filter((l) => !gOut.has(l.groupId)).map((l) => {
          const ts = (l.teacherIds || []).filter((t) => !tOut.has(t));
          return { ...l, teacherIds: ts.length || !l.loadRowId ? ts : [...(rowTeachers.get(l.loadRowId) || [])] };
        });
        if (JSON.stringify(w.draft) !== before) { this._snapshot(w, 'Очистка локальных данных'); await this._saveWeek(w); }
      });
      d.groups = d.groups.filter((g) => !gOut.has(g.id));
      d.teachers = d.teachers.filter((t) => !tOut.has(t.id));
      for (const m of [d.groupAliases, d.teacherAliases]) for (const k of Object.keys(m)) if (gOut.has(m[k]) || tOut.has(m[k])) delete m[k];
      for (const k of Object.keys(d.subjectMap)) if (gOut.has(k.split('|')[0])) delete d.subjectMap[k];
      d.rooms = d.rooms.filter((r) => r.kundolukId || !r.auto);
      await this._saveDir(d);
      await this.store.set('load', { rows: keepRows });
      return res;
    });
  }

  // Забыть запомненные соответствия предметов (например, после ошибки)
  async forgetSubjectMap(groupId) {
    return this._with('dir', async () => {
      const d = await this.dir(); let n = 0;
      for (const k of Object.keys(d.subjectMap)) if (!groupId || k.startsWith(groupId + '|')) { delete d.subjectMap[k]; n++; }
      await this._saveDir(d); return { removed: n };
    });
  }

  // result: { ok, errors, signs } — signs: { groupId: отпечаток опубликованного расписания }
  async markKundolukPushed(weekId, version, { signs = {}, fresh = [], ...result } = {}) { // fresh — группы, опубликованные заново: их замены в Kundoluk стёрлись
    return this._with('week:' + weekId, async () => {
      const w = await this._week(weekId);
      const vm = (w.versions || []).find((x) => x.version === +version);
      if (vm) { vm.kundoluk = { at: new Date().toISOString(), ...result }; w.kdPub = { ...(w.kdPub || {}), ...signs }; for (const [id, x] of Object.entries(w.kdSubs || {})) if (fresh.includes(x.g)) delete w.kdSubs[id]; await this._saveWeek(w); }
      return { ok: !!vm };
    });
  }

  // какие замены уже отправлены в Kundoluk: { lessonId: { to, at, text } }; null — убрать отметку
  async markKundolukSubs(weekId, marks = {}) {
    return this._with('week:' + weekId, async () => {
      const w = await this._week(weekId); w.kdSubs = { ...(w.kdSubs || {}) };
      for (const [id, m] of Object.entries(marks)) if (m) w.kdSubs[id] = { to: m.to, g: m.g || null, date: m.date || null, bell: m.bell || null, gradeName: m.gradeName || null, text: String(m.text || '').slice(0, 200), at: new Date().toISOString() }; else delete w.kdSubs[id];
      await this._saveWeek(w); return { count: Object.keys(w.kdSubs).length };
    });
  }

  // данные для экспорта в Excel
  async exportData(weekId, which = 'draft', version) {
    const [dir, settings] = [await this.dir(), await this.settings()];
    let lessons;
    if (which === 'published') { const v = await this.getVersion(weekId, version); lessons = v ? v.lessons : []; }
    else lessons = (await this._week(weekId)).draft;
    return { weekId, lessons, dir, settings };
  }

  // Недели месяца: все, у которых в этот месяц попадает хотя бы один день Пн–Сб
  monthWeeks(month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) throw new Error('Укажите месяц, например 2027-01');
    const out = [], first = month + '-01';
    for (let w = addDaysIso(localNow(Date.parse(first + 'T00:00:00Z')).weekId, -7); w.slice(0, 7) <= month; w = addDaysIso(w, 7)) if ([0, 1, 2, 3, 4, 5].some((d) => addDaysIso(w, d).slice(0, 7) === month)) out.push(w);
    return out;
  }
  // Месяц для Excel. which: published — только опубликованное, draft — черновики, auto — опубликованное, а где его нет — черновик
  async exportMonth(month, which = 'auto') {
    const [dir, settings] = [await this.dir(), await this.settings()], weeks = [];
    for (const weekId of this.monthWeeks(month)) {
      const w = await this._week(weekId), pub = which === 'draft' ? null : await this._published(weekId, w);
      const draft = which !== 'published' && !pub && w.draft.length ? w.draft : null;
      weeks.push({ weekId, lessons: pub ? pub.lessons : draft || [], source: pub ? 'published' : draft ? 'draft' : null });
    }
    if (!weeks.some((w) => w.lessons.length)) throw new Error('За этот месяц нет ни одной составленной недели');
    return { month, weeks, dir, settings };
  }

  async backup() {
    const out = {};
    for (const k of await this.store.keys('')) if (!PRIVATE_KEY.test(k)) out[archKey(k)] = await this.store.get(k);
    return out;
  }
  async restore(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data) || !(data.dir || data.settings || data.load)) { const e = new Error('Это не резервная копия программы: в файле нет справочников и настроек'); e.status = 400; throw e; }
    for (const [k, v] of Object.entries(data)) if (!PRIVATE_KEY.test(k)) await this.store.set(archKey(k), v);
    return { keys: Object.keys(data).length };
  }
}

// заявки на замену, страницы руководства, мастера и ученика — lib/people.js
Object.assign(ScheduleService.prototype, People, Daily);
