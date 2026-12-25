// Сколько поставить на неделю по нагрузке Kundoluk с учётом уже прочитанных часов.
//   прочитано  = max(часы из Kundoluk, «по плану» до начала работы в программе + часы опубликованных недель)
//   недель теории = учебные дни до конца года ÷ дней в неделе. Если у группы задан график П/П и каникулы —
//                   дни считаются точно по нему; иначе — оценка (каникулы по настройке, практика по оставшимся часам)
//   на неделю  = (часы в год − прочитано) ÷ недель теории × доля учебных дней этой недели
//   единица: пара (часов в паре) или день П/О (часов в дне — по курсу группы); дробная норма чередуется по неделям.
//   дуальное обучение: предметы «на предприятии» (П/П, П/О, спецпредметы) в эти недели в лицее не ставятся; их часы идут
//                   по дуальным дням графика: дни × часы дня делятся между ними пропорционально остатку.
import { parseIso } from './util.js';
import { dayHoursOf, practiceHoursOf, hasGraph, countDays, weekPlan, workDaysOf, trainingPlan, dualPeriods, dualInWeek, dualPlace } from './calendar.js';
import { isoDate, addDays } from './util.js';

const DAY = 86400000, WEEK = 7 * DAY;
export function eduYearBounds(weekId, row = {}) {
  const d = parseIso(weekId);
  const y = d.getMonth() >= 7 ? d.getFullYear() : d.getFullYear() - 1;
  // свой учебный год (Настройки → по курсам; карточка группы) хранится без года: «09-01», «06-15»
  const md = (v) => { const m = String(v || '').match(/^(\d{2})-(\d{2})$/); return m ? new Date(+m[1] >= 8 ? y : y + 1, +m[1] - 1, +m[2]) : null; };
  return {
    start: md(row.startMD) || (row.yearStart ? parseIso(String(row.yearStart).slice(0, 10)) : new Date(y, 8, 1)),
    end: md(row.endMD) || (row.yearEnd ? parseIso(String(row.yearEnd).slice(0, 10)) : new Date(y + 1, 5, 30)),
  };
}
export function fractionAt(weekId, row) {
  const { start, end } = eduYearBounds(weekId, row);
  const f = (parseIso(weekId) - start) / (end - start);
  return Math.min(1, Math.max(0, f));
}

export const unitOf = (row) => (row.kind === 'practice' ? 'none' : row.kind === 'training' ? 'day' : 'pair');

// Часы одного занятия для учёта прочитанного
export function lessonHours(l, settings, group, iso = null) {
  if (l.allDay) return l.kind === 'practice' ? practiceHoursOf(group, settings, iso) : dayHoursOf(group, settings);
  return settings.hoursPerPair || 2;
}

// Календарь группы известен точно: есть график П/П, каникулы, особые дни или своя рабочая неделя
const hasCalendar = (g, settings) => hasGraph(g) || (settings.holidays || []).length > 0 || (settings.specialDays || []).length > 0 || workDaysOf(g, settings).length < (settings.daysPerWeek || 6);

// План П/О группы: сколько дней П/О в каждую неделю до конца года. Возвращает null, если плана нет
function trainingWeeks(g, weekId, end, settings, atWork = false) {
  if (!g || !((g.training || []).length || settings.trainingDefault)) return null;
  const endIso = isoDate(end), out = [];
  let any = false;
  for (let wk = weekId; wk <= endIso; wk = addDays(wk, 7)) {
    const tp = trainingPlan(g, wk, settings);
    if (tp) any = true;
    const days = atWork && dualInWeek(g, wk) ? [] : weekPlan(g, wk, settings).map((s, i) => (s === 'study' && addDays(wk, i) <= endIso && (!tp || !tp.days || tp.days.includes(i)) ? i : -1)).filter((i) => i >= 0);
    out.push({ wk, days, perWeek: tp ? tp.perWeek : null });
  }
  return any ? out : null;
}

function phase(r) { let h = 0; for (const c of String((r.kd && r.kd.itemId) || r.id)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return (h % 1000) / 1000; }

/**
 * rows: строки нагрузки; hist: Map(rowId → часов в неделях до этой); firstWeek: первая неделя в программе;
 * groups: Map(groupId → группа); weekShare: Map(groupId → доля недели без П/П по черновику, если графика нет).
 * dualInHist — дуальные часы уже внутри histAfter (симуляция года), отдельно не прибавлять.
 */
export function computeNeeds(rows, weekId, { hist = new Map(), histAfter = new Map(), firstWeek = null, settings = {}, weekShare = new Map(), groups = new Map(), dualInHist = false } = {}) {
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
    // дуальная группа: предмет «на предприятии» до начала дуального периода идёт равномерно, дальше — по дуальным дням
    const dual = g ? dualPeriods(g) : [];
    const atWork = dual.length > 0 && dualPlace(r, settings) === 'work';
    const frac = (wid) => (atWork && r.kind !== 'practice' ? workFraction(g, r, wid, dual, settings, fcache) : studyFraction(g, r, wid, settings, fcache));
    const f = frac(weekId);
    const base = r.hoursYear * (firstWeek && firstWeek < weekId ? frac(firstWeek) : f);
    // часы из журнала Kundoluk — только если им доверяют (Настройки → «Откуда прочитанные часы»)
    const src = settings.taughtSource || 'plan';
    const taughtKd = src === 'plan' ? 0 : Math.max(+r.taughtHour || 0, r.remainingHour != null && r.hoursYear ? r.hoursYear - r.remainingHour : 0);
    // вручную: «прочитано N ч к неделе X» + то, что поставлено с той недели
    const manualT = r.taughtManual != null ? +r.taughtManual + (histAfter.get(r.id) || 0) : null;
    const taught = Math.min(r.hoursYear, manualT != null ? manualT : Math.max(taughtKd, base + (hist.get(r.id) || 0)));
    info.set(r.id, { r, unit, inYear, end, start, f, taught, taughtKd, manualT, remaining: Math.max(0, r.hoursYear - taught), atWork, g });
  }
  dualHours(info, weekId, settings, dualInHist);
  // по группе: оставшиеся учебные дни и доля этой недели
  const practiceLeft = new Map();
  for (const x of info.values()) if (x.r.kind === 'practice') practiceLeft.set(x.r.groupId, (practiceLeft.get(x.r.groupId) || 0) + x.remaining);
  const gcache = new Map();
  const groupWeeks = (x) => {
    const gid = x.r.groupId, ck = x.atWork ? gid + '|work' : gid;
    if (gcache.has(ck)) return gcache.get(ck);
    const g = groups.get(gid) || { id: gid };
    const dh = dayHoursOf(g, settings);
    const days = countDays(g, weekId, x.end, settings);
    let study = days.study;
    const calTotal = (x.end - x.start) / WEEK, calLeft = Math.max(0, (x.end - wk) / WEEK);
    if (!(settings.holidays || []).length) study -= (settings.holidayWeeks ?? 2) * dpw * (calTotal ? calLeft / calTotal : 0);
    const graph = hasGraph(g);
    if (!graph) study -= (practiceLeft.get(gid) || 0) / practiceHoursOf(g, settings);
    const plan = weekPlan(g, weekId, settings).slice(0, dpw);
    // доля учебных дней недели: по календарю группы; П/П, поставленная в черновик без графика, тоже уменьшает
    let share = hasCalendar(g, settings) ? plan.filter((s) => s === 'study').length / dpw : 1;
    if (!graph && weekShare.has(gid)) share = Math.min(share, weekShare.get(gid));
    // резерв в конце года: план стараемся закончить на N недель раньше — на случай пропусков
    let reserve = settings.reserveWeeks ?? 2, away = false;
    const dual = dualPeriods(g);
    if (dual.length) {
      away = x.atWork && !!dualInWeek(g, weekId);
      const lastDual = dual.reduce((m, p) => (p.to > m ? p.to : m), '');
      if (x.atWork && weekId <= lastDual) { // до дуального периода — тот же темп, что и на предприятии
        const before = countDays(g, weekId, parseIso(addDays(dual[0].from, -1)), settings).study;
        study = before + days.dual; reserve = 0;
      } else { // в лицей приходят не каждый день: запас считаем в таких же неделях, а не в полных
        let n = 0; for (let w = weekId; w <= isoDate(x.end); w = addDays(w, 7)) if (weekPlan(g, w, settings).includes('study')) n++;
        if (n) reserve *= Math.min(1, study / (n * dpw));
      }
    }
    const tw = study / dpw;
    const res = { theoryWeeks: Math.max(dual.length ? 1 / dpw : 1, tw - reserve), weeksReal: Math.max(0, tw), share, dh, graph, away, practiceDaysLeft: graph ? days.practice : Math.round((practiceLeft.get(gid) || 0) / practiceHoursOf(g, settings)), train: trainingWeeks(g, weekId, x.end, settings, x.atWork) };
    gcache.set(ck, res);
    return res;
  };
  for (const x of info.values()) {
    const { r, unit } = x;
    const gw = groupWeeks(x);
    const uh = unit === 'day' ? gw.dh : settings.hoursPerPair || 2;
    const perWeekHours = x.remaining / gw.theoryWeeks;
    let pw = unit === 'none' ? 0 : (perWeekHours / uh) * gw.share;
    // П/О по плану группы: только в разрешённые недели и дни; закреплённое число дней вычитаем из общего остатка
    const tw = unit === 'day' ? gw.train : null;
    if (tw) {
      const here = tw[0] || { days: [], perWeek: null };
      if (here.perWeek != null) pw = Math.min(here.perWeek, here.days.length);
      else {
        const later = tw.filter((t) => t.perWeek == null && t.days.length);
        const fixedDays = tw.reduce((n, t) => n + (t.perWeek != null ? Math.min(t.perWeek, t.days.length) : 0), 0);
        const slack = Math.max(1, later.length - (settings.reserveWeeks ?? 2));
        pw = here.days.length ? Math.max(0, x.remaining / uh - fixedDays) / slack : 0;
      }
    }
    const w = Math.max(0, Math.floor((wk - x.start) / WEEK));
    const phi = phase(r);
    let count = unit === 'none' || !x.inYear ? 0 : Math.floor(pw * (w + 1) + phi) - Math.floor(pw * w + phi);
    if (unit !== 'none' && x.remaining < uh * 0.5) count = 0;
    if (gw.share === 0) count = 0;
    if (tw && tw[0]) count = Math.min(count, tw[0].days.length);
    if (r.manual) count = +r.pairsPerWeek || 0;
    if (gw.away) { count = 0; pw = 0; }
    out.set(r.id, {
      unit, count, manual: !!r.manual, outOfYear: !x.inYear, taughtManual: r.taughtManual != null, dayHours: gw.dh, byGraph: gw.graph,
      taught: Math.round(x.taught), taughtKd: Math.round(x.taughtKd), remaining: Math.round(x.remaining),
      weeksLeft: Math.round(gw.theoryWeeks * 10) / 10, weeksReal: Math.round(gw.weeksReal * 10) / 10,
      expected: Math.round(r.hoursYear * x.f), lag: Math.round(r.hoursYear * x.f - x.taught), practiceDaysLeft: gw.practiceDaysLeft,
      trainPlan: tw && tw[0] ? { days: tw[0].days, perWeek: tw[0].perWeek } : null,
      perWeek: Math.round(pw * 100) / 100, perWeekHours: Math.round(perWeekHours * 10) / 10, share: Math.round(gw.share * 100) / 100,
      ...(x.atWork ? { atWork: true, away: gw.away, workLeft: Math.round(x.workLeft * 10) / 10, workNeed: Math.round(x.workNeed * 10) / 10, lyceumLeft: Math.round(Math.max(0, x.remaining - x.workLeft) * 10) / 10 } : {}),
    });
  }
  // «ровно N дней П/О в неделю»: делим между строками П/О группы — сначала те, где осталось больше часов
  const byG = new Map();
  for (const { r } of info.values()) { const n = out.get(r.id); if (n.unit === 'day' && !n.manual && n.trainPlan && n.trainPlan.perWeek != null) { if (!byG.has(r.groupId)) byG.set(r.groupId, []); byG.get(r.groupId).push(n); } }
  for (const ns of byG.values()) {
    let left = ns[0].outOfYear ? 0 : Math.min(ns[0].trainPlan.perWeek, ns[0].trainPlan.days.length);
    for (const n of ns) { n.count = 0; n._h = n.remaining; }
    while (left > 0) {
      const n = ns.filter((q) => q._h >= q.dayHours * 0.5).sort((a, b) => b._h - a._h)[0];
      if (!n) break;
      n.count++; n._h -= n.dayHours; left--;
    }
    for (const n of ns) { n.perWeek = n.count; delete n._h; }
  }
  return out;
}

// Дуальные группы: сколько часов предметов «на предприятии» уже прошло и сколько ещё пройдёт по дуальным дням графика.
// Часы предприятия делим между предметами пропорционально тому, что оставалось к началу дуального периода.
function dualHours(info, weekId, settings, inHist) {
  const byG = new Map();
  for (const x of info.values()) if (x.atWork) { if (!byG.has(x.r.groupId)) byG.set(x.r.groupId, []); byG.get(x.r.groupId).push(x); }
  const yesterday = parseIso(addDays(weekId, -1));
  for (const xs of byG.values()) {
    const g = xs[0].g, from = dualPeriods(g)[0].from;
    const end = xs.reduce((m, x) => (x.end > m ? x.end : m), xs[0].end);
    const ahead = countDays(g, weekId, end, settings);
    let ppAhead = ahead.practiceH; // П/П, которая стоит в графике отдельно от дуальных дней
    for (const x of xs) {
      const asOf = x.manualT != null && x.r.taughtAsOf > from ? x.r.taughtAsOf : from;
      x.passedH = inHist || asOf >= weekId ? 0 : countDays(g, asOf, yesterday, settings).dualH;
      let own = 0;
      if (x.r.kind === 'practice') { own = Math.min(x.remaining, ppAhead); ppAhead -= own; }
      x.pool = Math.max(0, x.remaining - own);
    }
    const sum = xs.reduce((n, x) => n + x.pool, 0) || 1;
    for (const x of xs) {
      const gain = x.pool * Math.min(1, x.passedH / sum);
      x.taught += gain; x.remaining = Math.max(0, x.remaining - gain);
      x.workLeft = Math.max(0, x.pool * Math.min(1, (x.passedH + ahead.dualH) / sum) - gain);
      x.workNeed = Math.max(0, x.pool - gain);
      if (weekId > from) x.f = x.taught / x.r.hoursYear;
    }
  }
}
// «По плану» до начала дуального периода: учебные дни до него и дуальные дни — один общий путь
function workFraction(g, r, weekId, dual, settings, cache) {
  const { start } = eduYearBounds(weekId, r), s0 = isoDate(start), from = dual[0].from, to = dual.reduce((m, p) => (p.to > m ? p.to : m), '');
  const key = 'dual|' + g.id + '|' + s0;
  if (!cache.has(key)) cache.set(key, { before: from > s0 ? countDays(g, s0, parseIso(addDays(from, -1)), settings).study : 0, dual: countDays(g, from, parseIso(to), settings).dual });
  const t = cache.get(key), all = t.before + t.dual;
  if (!all || weekId <= s0) return 0;
  const passed = weekId >= from ? t.before : countDays(g, s0, parseIso(addDays(weekId, -1)), settings).study;
  return Math.min(1, passed / all);
}

// Доля пройденного к неделе: по учебным дням группы, если есть график или каникулы.
// П/П ставится только по графику, поэтому пройдено ровно столько, сколько дней практики в графике уже прошло
// (дни × часы дня); графика нет — значит, П/П ещё не было. Прошедшее в черновиках и вручную считается отдельно.
export function studyFraction(g, r, weekId, settings, cache = new Map()) {
  if (g && r.kind === 'practice') {
    if (!hasGraph(g) || !r.hoursYear) return 0;
    const { start } = eduYearBounds(weekId, r), from = isoDate(start), to = addDays(weekId, -1);
    const key = 'pp|' + g.id + '|' + from + '|' + to;
    if (!cache.has(key)) cache.set(key, to < from ? 0 : countDays(g, from, parseIso(to), settings).practiceH);
    return Math.min(1, cache.get(key) / r.hoursYear);
  }
  if (!g || !hasCalendar(g, settings)) return fractionAt(weekId, r);
  const { start, end } = eduYearBounds(weekId, r);
  const key = g.id + '|' + isoDate(start) + '|' + isoDate(end);
  let tot = cache.get(key);
  if (!tot) { const sw = isoDate(start); tot = { all: countDays(g, sw, end, settings), byWeek: new Map() }; cache.set(key, tot); }
  if (!tot.byWeek.has(weekId)) tot.byWeek.set(weekId, countDays(g, weekId, end, settings));
  const left = tot.byWeek.get(weekId);
  const all = tot.all.study;
  if (!all) return fractionAt(weekId, r);
  return Math.min(1, Math.max(0, (all - left.study) / all));
}
