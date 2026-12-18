// Сколько поставить на неделю по нагрузке Kundoluk с учётом уже прочитанных часов.
//   прочитано  = max(часы из Kundoluk, «по плану» до начала работы в программе + часы опубликованных недель)
//   недель теории = учебные дни до конца года ÷ дней в неделе. Если у группы задан график П/П и каникулы —
//                   дни считаются точно по нему; иначе — оценка (каникулы по настройке, практика по оставшимся часам)
//   на неделю  = (часы в год − прочитано) ÷ недель теории × доля учебных дней этой недели
//   единица: пара (часов в паре) или день П/О (часов в дне — по курсу группы); дробная норма чередуется по неделям.
import { parseIso } from './util.js';
import { dayHoursOf, hasGraph, countDays, weekPlan } from './calendar.js';
import { isoDate } from './util.js';

const DAY = 86400000, WEEK = 7 * DAY;
export function eduYearBounds(weekId, row = {}) {
  const d = parseIso(weekId);
  const y = d.getMonth() >= 7 ? d.getFullYear() : d.getFullYear() - 1;
  return {
    start: row.yearStart ? parseIso(String(row.yearStart).slice(0, 10)) : new Date(y, 8, 1),
    end: row.yearEnd ? parseIso(String(row.yearEnd).slice(0, 10)) : new Date(y + 1, 5, 30),
  };
}
export function fractionAt(weekId, row) {
  const { start, end } = eduYearBounds(weekId, row);
  const f = (parseIso(weekId) - start) / (end - start);
  return Math.min(1, Math.max(0, f));
}

export const unitOf = (row) => (row.kind === 'practice' ? 'none' : row.kind === 'training' ? 'day' : 'pair');

// Часы одного занятия для учёта прочитанного
export function lessonHours(l, settings, group) {
  if (l.allDay) return dayHoursOf(group, settings);
  return settings.hoursPerPair || 2;
}

function phase(r) { let h = 0; for (const c of String((r.kd && r.kd.itemId) || r.id)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return (h % 1000) / 1000; }

/**
 * rows: строки нагрузки; hist: Map(rowId → часов в неделях до этой); firstWeek: первая неделя в программе;
 * groups: Map(groupId → группа); weekShare: Map(groupId → доля недели без П/П по черновику, если графика нет).
 */
export function computeNeeds(rows, weekId, { hist = new Map(), histAfter = new Map(), firstWeek = null, settings = {}, weekShare = new Map(), groups = new Map() } = {}) {
  const out = new Map();
  const wk = parseIso(weekId);
  const dpw = settings.daysPerWeek || 6;
  const info = new Map();
  const fcache = new Map();
  for (const r of rows) {
    const unit = unitOf(r);
    if (r.source !== 'kundoluk' || !r.hoursYear) { out.set(r.id, { unit, count: unit === 'none' ? 0 : +r.pairsPerWeek || 0, taught: null, remaining: null, weeksLeft: null, manual: true }); continue; }
    const { start, end } = eduYearBounds(weekId, r);
    const inYear = wk >= new Date(start - 6 * DAY) && wk <= end;
    // «по плану»: доля пройденных учебных дней (по графику П/П и каникулам), иначе — доля календаря
    const g = groups.get(r.groupId);
    const frac = (wid) => studyFraction(g, r, wid, settings, fcache);
    const f = frac(weekId);
    const base = r.hoursYear * (firstWeek && firstWeek < weekId ? frac(firstWeek) : f);
    // часы из журнала Kundoluk — только если им доверяют (Настройки → «Откуда прочитанные часы»)
    const src = settings.taughtSource || 'plan';
    const taughtKd = src === 'plan' ? 0 : Math.max(+r.taughtHour || 0, r.remainingHour != null && r.hoursYear ? r.hoursYear - r.remainingHour : 0);
    // вручную: «прочитано N ч к неделе X» + то, что поставлено с той недели
    const manualT = r.taughtManual != null ? +r.taughtManual + (histAfter.get(r.id) || 0) : null;
    const taught = Math.min(r.hoursYear, manualT != null ? manualT : Math.max(taughtKd, base + (hist.get(r.id) || 0)));
    info.set(r.id, { r, unit, inYear, end, start, f, taught, taughtKd, manualT, remaining: Math.max(0, r.hoursYear - taught) });
  }
  // по группе: оставшиеся учебные дни и доля этой недели
  const practiceLeft = new Map();
  for (const x of info.values()) if (x.r.kind === 'practice') practiceLeft.set(x.r.groupId, (practiceLeft.get(x.r.groupId) || 0) + x.remaining);
  const gcache = new Map();
  const groupWeeks = (x) => {
    const gid = x.r.groupId;
    if (gcache.has(gid)) return gcache.get(gid);
    const g = groups.get(gid) || { id: gid };
    const dh = dayHoursOf(g, settings);
    const days = countDays(g, weekId, x.end, settings);
    let study = days.study;
    const calTotal = (x.end - x.start) / WEEK, calLeft = Math.max(0, (x.end - wk) / WEEK);
    if (!(settings.holidays || []).length) study -= (settings.holidayWeeks ?? 2) * dpw * (calTotal ? calLeft / calTotal : 0);
    const graph = hasGraph(g);
    if (!graph) study -= (practiceLeft.get(gid) || 0) / dh;
    const plan = weekPlan(g, weekId, settings).slice(0, dpw);
    const share = graph || (settings.holidays || []).length ? plan.filter((s) => s === 'study').length / dpw : (weekShare.has(gid) ? weekShare.get(gid) : 1);
    // резерв в конце года: план стараемся закончить на N недель раньше — на случай пропусков
    const tw = study / dpw;
    const res = { theoryWeeks: Math.max(1, tw - (settings.reserveWeeks ?? 2)), weeksReal: Math.max(0, tw), share, dh, graph, practiceDaysLeft: graph ? days.practice : Math.round((practiceLeft.get(gid) || 0) / dh) };
    gcache.set(gid, res);
    return res;
  };
  for (const x of info.values()) {
    const { r, unit } = x;
    const gw = groupWeeks(x);
    const uh = unit === 'day' ? gw.dh : settings.hoursPerPair || 2;
    const perWeekHours = x.remaining / gw.theoryWeeks;
    const pw = unit === 'none' ? 0 : (perWeekHours / uh) * gw.share;
    const w = Math.max(0, Math.floor((wk - x.start) / WEEK));
    const phi = phase(r);
    let count = unit === 'none' || !x.inYear ? 0 : Math.floor(pw * (w + 1) + phi) - Math.floor(pw * w + phi);
    if (unit !== 'none' && x.remaining < uh * 0.5) count = 0;
    if (gw.share === 0) count = 0;
    if (r.manual) count = +r.pairsPerWeek || 0;
    out.set(r.id, {
      unit, count, manual: !!r.manual, outOfYear: !x.inYear, taughtManual: r.taughtManual != null, dayHours: gw.dh, byGraph: gw.graph,
      taught: Math.round(x.taught), taughtKd: Math.round(x.taughtKd), remaining: Math.round(x.remaining),
      weeksLeft: Math.round(gw.theoryWeeks * 10) / 10, weeksReal: Math.round(gw.weeksReal * 10) / 10,
      expected: Math.round(r.hoursYear * x.f), lag: Math.round(r.hoursYear * x.f - x.taught), practiceDaysLeft: gw.practiceDaysLeft,
      perWeek: Math.round(pw * 100) / 100, perWeekHours: Math.round(perWeekHours * 10) / 10, share: Math.round(gw.share * 100) / 100,
    });
  }
  return out;
}

// Доля пройденного к неделе: по учебным дням группы (для П/П — по дням практики), если есть график или каникулы
export function studyFraction(g, r, weekId, settings, cache = new Map()) {
  if (!g || !(hasGraph(g) || (settings.holidays || []).length)) return fractionAt(weekId, r);
  const { start, end } = eduYearBounds(weekId, r);
  const key = g.id + '|' + isoDate(start) + '|' + isoDate(end);
  let tot = cache.get(key);
  if (!tot) { const sw = isoDate(start); tot = { all: countDays(g, sw, end, settings), byWeek: new Map() }; cache.set(key, tot); }
  if (!tot.byWeek.has(weekId)) tot.byWeek.set(weekId, countDays(g, weekId, end, settings));
  const left = tot.byWeek.get(weekId);
  const kind = r.kind === 'practice' ? 'practice' : 'study';
  const all = tot.all[kind];
  if (!all) return fractionAt(weekId, r);
  return Math.min(1, Math.max(0, (all - left[kind]) / all));
}
