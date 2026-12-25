// План на год: сколько занятий вмещает неделя группы и успеет ли группа выполнить план до конца года.
// Одни и те же функции — для автосоставления (урезать нагрузку до вместимости) и для симуляции.
import { addDays, parseIso, isoDate } from './util.js';
import { weekPlan, dayLimits, trainingPlan, dayHoursOf, practiceHoursOf, groupCourse, weekKind, hasGraph, dualPeriods } from './calendar.js';
import { computeNeeds, eduYearBounds } from './needs.js';
import { availOf } from './avail.js';

// Вместимость недели: учебные дни, сколько пар в какой день, в какие дни можно П/О.
//   skip — дни, занятые чем-то другим (П/П в черновике); end — последний день учебного года группы
export function weekRoom(g, weekId, settings = {}, { days = [0, 1, 2, 3, 4, 5], skip = null, end = null } = {}) {
  const status = weekPlan(g, weekId, settings);
  const limits = status.map((s, d) => { const l = dayLimits(g, addDays(weekId, d), settings); return { min: l.min, max: l.max }; });
  const tp = trainingPlan(g, weekId, settings);
  const study = days.filter((d) => status[d] === 'study' && !(skip && skip.has(d)) && (!end || addDays(weekId, d) <= end));
  const trainDays = tp && tp.days ? study.filter((d) => tp.days.includes(d)) : [...study];
  return { status, limits, study, trainDays, ownTrainDays: !!(tp && tp.days) };
}

// Сколько мест (номеров пар) займут строки: 1-я и 2-я подгруппы занимаются в одно время
export function slotsNeeded(rows) {
  let n = 0, s1 = 0, s2 = 0;
  for (const r of rows) {
    if (!r.need || r.need.unit !== 'pair') continue;
    if (r.subgroup === 1) s1 += r.need.count; else if (r.subgroup === 2) s2 += r.need.count; else n += r.need.count;
  }
  return n + Math.max(s1, s2);
}
const daysNeeded = (rows) => rows.reduce((n, r) => n + (r.need && r.need.unit === 'day' ? r.need.count : 0), 0);

// Сколько пар влезет, если n дней отдать под П/О (их ставим в самые короткие из разрешённых дней)
export function pairRoom(room, nTrain = 0) {
  const tr = [...room.trainDays].sort((a, b) => room.limits[a].max - room.limits[b].max).slice(0, nTrain);
  return room.study.filter((d) => !tr.includes(d)).reduce((n, d) => n + room.limits[d].max, 0);
}

// Урезать нагрузку недели до вместимости: первыми уходят те, кто меньше отстаёт. Меняет need.count на месте.
//   other — места, занятые уроками, которых нет в нагрузке (отменённые, свои)
export function trimToRoom(rows, room, other = 0) {
  const trimmed = [];
  const act = rows.filter((r) => r.need && r.need.count > 0);
  const cut = (unit, over) => {
    while (over() > 0) {
      const cand = act.filter((r) => r.need.unit === unit && r.need.count > 0)
        .sort((a, b) => ((a.need.lag || 0) - (b.need.lag || 0)) || ((b.need.count - (b.need.perWeek || 0)) - (a.need.count - (a.need.perWeek || 0))))[0];
      if (!cand) break;
      cand.need.count--;
      const t = trimmed.find((x) => x.rowId === cand.id);
      if (t) t.by++; else trimmed.push({ rowId: cand.id, groupId: cand.groupId, subject: cand.subject, by: 1 });
    }
  };
  cut('day', () => daysNeeded(act) - room.trainDays.length);
  cut('pair', () => slotsNeeded(act) - Math.max(0, pairRoom(room, daysNeeded(act)) - other));
  return trimmed;
}

// Можно ли разложить n пар на дни с минимумом и максимумом (без коротких дней)
export function fitsFullDays(n, limits) {
  let can = new Set([0]);
  for (const l of limits) { const next = new Set(can); for (const t of can) for (let k = l.min; k <= l.max; k++) next.add(t + k); can = next; }
  return can.has(n);
}
// Добрать неделю до полных дней: 5 пар не делятся на дни по 3–4 → берём одну пару вперёд у предмета,
// где осталось больше всего часов. Следующие недели сами станут легче. Меняет need.count на месте.
export function topUpDays(rows, room, other = 0, hoursPerPair = 2) {
  const added = [];
  const pairs = rows.filter((r) => r.need && r.need.unit === 'pair' && !r.need.manual && !r.need.away && r.need.remaining != null && !r.subgroup);
  const now = slotsNeeded(rows) + other;
  if (!now) return added;
  const tr = [...room.trainDays].sort((a, b) => room.limits[a].max - room.limits[b].max).slice(0, daysNeeded(rows));
  const lims = room.study.filter((d) => !tr.includes(d)).map((d) => room.limits[d]);
  let target = now;
  while (!fitsFullDays(target, lims)) { target++; if (target > now + 2) return added; }
  for (let k = now; k < target; k++) {
    const c = pairs.filter((r) => r.need.remaining - r.need.count * hoursPerPair >= hoursPerPair)
      .sort((a, b) => ((b.need.lag || 0) - (a.need.lag || 0)) || ((b.need.remaining - b.need.count * hoursPerPair) - (a.need.remaining - a.need.count * hoursPerPair)))[0];
    if (!c) break;
    c.need.count++;
    const x = added.find((q) => q.rowId === c.id);
    if (x) x.by++; else added.push({ rowId: c.id, groupId: c.groupId, subject: c.subject, by: 1 });
  }
  return added;
}

const r1 = (x) => Math.round(x * 10) / 10;

// Выполнение плана группы одним взглядом (для страницы и отчёта): часы года → прочитано → поставим → не успеем.
//   остаток меньше одного занятия отставанием не считается; считаем по целым часам предметов, чтобы суммы сходились
export const lostOf = (x) => (x.late ? Math.min(Math.round(x.left), Math.round(x.hoursYear) - x.taught) : 0);
export function progressOf(g) {
  const s = (f, xs = g.subjects) => xs.reduce((n, x) => n + f(x), 0), pp = g.subjects.filter((x) => x.kind === 'practice');
  const year = s((x) => Math.round(x.hoursYear)), taught = s((x) => x.taught), lost = s(lostOf), lostPractice = s(lostOf, pp);
  return share({ year, taught, lost, lostPractice, lostStudy: lost - lostPractice, ahead: year - taught - lost });
}
const share = (q) => ({ ...q, pct: q.year ? Math.round((q.taught / q.year) * 100) : 0, pctEnd: !q.year ? 0 : q.lost > 0 ? Math.min(99, Math.round(((q.year - q.lost) / q.year) * 100)) : 100 });
// Последний день занятий по прогнозу: неделя последних занятий, но не позже конца учебного года
export const finishDay = (g) => { if (!g.finish) return null; const d = addDays(g.finish, 5); return g.end && d > g.end ? g.end : d; };
// Итог по нескольким группам
export function progressSum(gs) {
  const xs = gs.map(progressOf), q = {};
  for (const k of ['year', 'taught', 'lost', 'lostPractice', 'lostStudy', 'ahead']) q[k] = xs.reduce((n, x) => n + x[k], 0);
  return share(q);
}
const sum = (xs, f) => xs.reduce((n, x) => n + f(x), 0);

/**
 * Симуляция: неделя за неделей ставим занятия по тем же правилам, что автосоставление, и смотрим, что останется к концу года.
 *   rows — нагрузка (с часами в год); taught — Map(rowId → прочитано к weekId); loss — доля сорванных занятий (0…0,3)
 */
export function simulateYear({ rows = [], groups = [], teachers = [], weekId, taught = new Map(), settings: s0 = {}, loss = 0 }) {
  const settings = { ...s0, _memo: new Map() };
  const gm = new Map(groups.map((g) => [g.id, g]));
  const hpp = settings.hoursPerPair || 2;
  const act = rows.filter((r) => r.source === 'kundoluk' && r.hoursYear && gm.has(r.groupId) && !gm.get(r.groupId).inactive);
  const byG = new Map();
  for (const r of act) { if (!byG.has(r.groupId)) byG.set(r.groupId, []); byG.get(r.groupId).push(r); }
  const start = new Map(act.map((r) => [r.id, Math.min(r.hoursYear, taught.get(r.id) || 0)]));
  // дальше считаем от того, что прочитано к этой неделе, и прибавляем по ходу симуляции
  const base = act.map((r) => ({ ...r, taughtHour: null, remainingHour: null, taughtManual: start.get(r.id), taughtAsOf: weekId }));
  const endOf = new Map(act.map((r) => [r.id, isoDate(eduYearBounds(weekId, r).end)]));
  const gEnd = new Map([...byG].map(([id, rs]) => [id, rs.reduce((m, r) => (endOf.get(r.id) > m ? endOf.get(r.id) : m), '')]));
  const last = [...gEnd.values()].reduce((m, x) => (x > m ? x : m), '');
  const weeks = [];
  for (let wk = weekId; wk <= last && weeks.length < 60; wk = addDays(wk, 7)) weeks.push(wk);

  const hist = new Map(), done = new Map();
  const first = new Map([...byG.keys()].map((id) => [id, new Map()])); // предметы «на предприятии»: сколько предстоит к началу расчёта
  const G = new Map([...byG.keys()].map((id) => [id, { weeks: [], lastWork: null }]));
  const T = new Map(teachers.map((t) => [t.id, { t, weeks: weeks.map(() => ({ pairs: 0, days: 0, hours: 0 })) }]));
  weeks.forEach((wk, wi) => {
    const need = computeNeeds(base, wk, { histAfter: hist, firstWeek: weekId, settings, groups: gm, dualInHist: true });
    for (const [gid, rs] of byG) {
      const g = gm.get(gid), dh = dayHoursOf(g, settings);
      if (!wi) for (const r of rs) { const n = need.get(r.id); if (n.atWork) first.get(gid).set(r.id, { pool: n.workNeed, work: n.workLeft }); }
      const room = weekRoom(g, wk, settings, { end: gEnd.get(gid) });
      const list = rs.map((r) => ({ id: r.id, groupId: gid, subject: r.subject, subgroup: r.subgroup || 0, need: { ...need.get(r.id) } }));
      const cut = trimToRoom(list, room);
      if (settings.topUpDays !== false) topUpDays(list, room, 0, hpp);
      const nTrain = daysNeeded(list), nPairs = slotsNeeded(list);
      // П/П идёт по графику: дни практики × часы дня
      let prH = 0, dualH = 0, prDays = 0, dualDays = 0;
      room.status.forEach((s, d) => {
        const iso = addDays(wk, d); if (iso > gEnd.get(gid)) return;
        if (s === 'practice') { prDays++; prH += practiceHoursOf(g, settings, iso); } else if (s === 'dual') { dualDays++; dualH += practiceHoursOf(g, settings, iso); }
      });
      // дуальные дни: часы предприятия — предметам «на предприятии», пропорционально тому, что им ещё предстоит
      const poolAll = sum(list, (x) => x.need.workLeft || 0);
      list.forEach((x, i) => {
        const r = rs[i];
        let h = 0;
        const left = r.hoursYear - start.get(r.id) - (done.get(r.id) || 0);
        const w0 = poolAll && x.need.workLeft ? Math.min(Math.max(0, left), dualH * (x.need.workLeft / poolAll)) : 0;
        if (w0) { done.set(r.id, (done.get(r.id) || 0) + w0); hist.set(r.id, (hist.get(r.id) || 0) + w0); }
        if (r.kind === 'practice') { h = Math.min(prH, Math.max(0, left - w0)); prH -= h; } else h = Math.min(Math.max(0, left), x.need.count * (x.need.unit === 'day' ? dh : hpp) * (1 - loss));
        if (!h) return;
        done.set(r.id, (done.get(r.id) || 0) + h); hist.set(r.id, (hist.get(r.id) || 0) + h);
        if (r.kind !== 'practice') {
          G.get(gid).lastWork = wk;
          for (const t of r.teacherIds || []) { const e = T.get(t); if (!e) continue; const w = e.weeks[wi]; if (x.need.unit === 'day') { w.days += x.need.count; w.hours += x.need.count * dh; } else { w.pairs += x.need.count; w.hours += x.need.count * hpp; } }
        }
      });
      G.get(gid).weeks.push({ weekId: wk, kind: weekKind(g, wk, settings), pairs: nPairs, room: pairRoom(room, nTrain), train: nTrain, practice: prDays, dual: dualDays, dualH, cut: sum(cut, (c) => c.by) });
    }
  });

  const outG = [];
  for (const [gid, rs] of byG) {
    const g = gm.get(gid), st = G.get(gid), dh = dayHoursOf(g, settings), ph = practiceHoursOf(g, settings);
    const need0 = first.get(gid);
    const subjects = rs.map((r) => {
      const t0 = start.get(r.id), d = done.get(r.id) || 0, left = Math.max(0, r.hoursYear - t0 - d);
      const uh = r.kind === 'practice' ? ph : r.kind === 'training' ? dh : hpp;
      return { id: r.id, subject: r.subject, subjectFull: r.subjectFull, kind: r.kind, teacherIds: r.teacherIds || [], hoursYear: r.hoursYear, taught: Math.round(t0), planned: r1(d), left: r1(left), late: left >= uh * 0.99, unit: uh, ...(need0.has(r.id) ? { atWork: true } : {}) };
    });
    const part = (f) => { const xs = subjects.filter(f); return { year: sum(xs, (x) => x.hoursYear), taught: sum(xs, (x) => x.taught), planned: r1(sum(xs, (x) => x.planned)), left: r1(sum(xs, (x) => (x.late ? x.left : 0))) }; };
    const theory = part((x) => x.kind !== 'practice' && x.kind !== 'training'), training = part((x) => x.kind === 'training'), practice = part((x) => x.kind === 'practice');
    // П/П: сколько дней стоит в графике и сколько нужно по нагрузке
    practice.graph = hasGraph(g);
    practice.graphDays = sum(st.weeks, (w) => w.practice);
    // дуальное: сколько часов предметов «на предприятии» нужно и сколько вместят дуальные дни
    const dual = dualPeriods(g).length ? { from: dualPeriods(g)[0].from, to: dualPeriods(g).reduce((m, p) => (p.to > m ? p.to : m), ''), days: sum(st.weeks, (w) => w.dual), hours: Math.round(sum(st.weeks, (w) => w.dualH)), need: Math.round(sum([...need0.values()], (n) => n.pool)), left: r1(sum(subjects, (x) => (x.atWork && x.late ? x.left : 0))) } : null;
    const inDual = sum(subjects, (x) => (x.kind === 'practice' && need0.has(x.id) ? need0.get(x.id).work : 0));
    practice.dayHours = ph;
    practice.graphH = Math.round(sum(rs.filter((r) => r.kind === 'practice'), (r) => done.get(r.id) || 0));
    practice.needDays = Math.round(Math.max(0, practice.year - practice.taught - inDual) / ph);
    practice.diff = practice.graphDays - practice.needDays;
    const full = st.weeks.filter((w) => w.pairs || w.room || w.train);
    const roomAll = sum(st.weeks, (w) => w.room), pairsAll = sum(st.weeks, (w) => w.pairs);
    const maxDay = Math.max(1, ...[0, 1, 2, 3, 4, 5].map((d) => dayLimits(g, addDays(weekId, d), settings).max));
    // дни П/П, которых ещё нет в графике, тоже займут место
    const owed = (practice.graph ? Math.max(0, -practice.diff) : practice.needDays) * maxDay;
    const spare = roomAll - owed - pairsAll;
    const lateH = theory.left + training.left;
    const lastStudy = [...st.weeks].reverse().find((w) => w.room > 0 || w.train > 0);
    const doneBefore = st.lastWork && lastStudy ? Math.round((parseIso(lastStudy.weekId) - parseIso(st.lastWork)) / (7 * 86400000)) : null;
    const load = roomAll - owed > 0 ? pairsAll / (roomAll - owed) : pairsAll ? 9.99 : 0;
    if (dual) dual.short = Math.max(0, dual.need - dual.hours); // часов предприятия меньше, чем нужно
    const status = lateH > 0 || spare < 0 ? 'late' : dual && dual.short >= ph ? 'tight' : load > 0.94 || (load > 0.85 && doneBefore != null && doneBefore < 1) ? 'tight' : 'ok';
    const lostDays = Math.ceil(theory.left / hpp / maxDay) + Math.ceil(training.left / dh);
    const tips = [];
    if (lateH > 0) {
      if (dual && dual.left > 0) tips.push({ kind: 'dual', text: `Дуальное: на предприятии не хватает ${Math.ceil(Math.max(dual.short, dual.left) / ph)} дн. — спецпредметы и практика не помещаются полностью` });
      if (!dual || lateH > dual.left) tips.push({ kind: 'days', text: `Не хватает примерно ${lostDays} учебн. дн. (${Math.round(lateH)} ч)` });
      if (practice.graph && practice.diff > 0) tips.push({ kind: 'practice', text: `П/П в графике на ${practice.diff} дн. больше, чем нужно по нагрузке, — верните эти дни учёбе` });
      if (!dual && st.weeks[0] && weekRoom(g, weekId, { ...settings, holidays: [], _memo: null }).study.length < 6 && weekKind(g, weekId, settings) === 'study') tips.push({ kind: 'sat', text: `Добавьте рабочие субботы: ${lostDays} шт.` });
      const worst = subjects.filter((x) => x.late && x.kind !== 'practice').sort((a, b) => b.left - a.left).slice(0, 3);
      if (worst.length) tips.push({ kind: 'subj', text: `Сильнее всего не успевают: ${worst.map((x) => `${x.subject} (${Math.round(x.left)} ч)`).join(', ')}` });
    }
    if (lateH <= 0 && spare < 0) tips.push({ kind: 'days', text: `Если поставить всю П/П по нагрузке, парам не хватит места: ${-spare} пар (${Math.ceil(-spare / maxDay)} дн.)` });
    if (practice.year && !practice.graph && practice.needDays > 0) tips.push({ kind: 'graph', text: `График П/П не задан: по нагрузке нужно ${practice.needDays} дн. (${Math.round(practice.year - practice.taught)} ч)` });
    if (practice.graph && practice.diff < 0 && !dual) tips.push({ kind: 'practice', text: `В графике П/П не хватает ${-practice.diff} дн. (${-practice.diff * ph} ч)` });
    if (dual && !(dual.left > 0 && lateH > 0)) tips.push({ kind: 'dual', text: `Дуальное до ${dual.to.slice(8)}.${dual.to.slice(5, 7)}: на предприятии ${dual.hours} ч, нужно ${dual.need} ч${dual.short >= ph ? ` — не хватает ${Math.ceil(dual.short / ph)} дн.` : ' — хватает'}` });
    if (practice.graph && practice.diff > 0 && lateH <= 0) tips.push({ kind: 'practice', text: `В графике П/П лишних дней: ${practice.diff}` });
    outG.push({ groupId: gid, code: g.code, course: groupCourse(g), dayHours: dh, status, theory, training, practice, dual, left: r1(lateH), spare, load: r1(load * 100), finish: lateH > 0 ? null : st.lastWork, weeksEarly: doneBefore, end: gEnd.get(gid), studyWeeks: full.length, weeks: st.weeks, subjects, tips });
  }

  // преподаватели: сколько дней нужно в неделю против дней явки
  const outT = [];
  for (const { t, weeks: ws } of T.values()) {
    const hours = sum(ws, (w) => w.hours);
    if (!hours) continue;
    const av = [0, 1, 2, 3, 4, 5].slice(0, settings.daysPerWeek || 6).filter((d) => availOf(t, d) !== 'off').length;
    const mx = +t.maxPerDay || settings.defaultMaxPerDay || 4;
    const over = [];
    let peak = 0, peakWeek = null;
    ws.forEach((w, i) => { const need = w.days + w.pairs / mx; if (w.hours > peak) { peak = w.hours; peakWeek = weeks[i]; } if (need > av + 0.01) over.push({ weekId: weeks[i], pairs: w.pairs, days: w.days }); });
    const work = ws.filter((w) => w.hours).length;
    outT.push({ teacherId: t.id, short: t.short, hours: Math.round(hours), avg: r1(hours / Math.max(1, work)), peak: Math.round(peak), peakWeek, over, availDays: av, maxPerDay: mx, status: over.length > 2 ? 'late' : over.length ? 'tight' : 'ok' });
  }
  const order = { late: 0, tight: 1, ok: 2 };
  outG.sort((a, b) => order[a.status] - order[b.status] || b.left - a.left || a.code.localeCompare(b.code, 'ru', { numeric: true }));
  outT.sort((a, b) => order[a.status] - order[b.status] || b.over.length - a.over.length || b.hours - a.hours);
  const total = {
    groups: outG.length, late: outG.filter((g) => g.status === 'late').length, tight: outG.filter((g) => g.status === 'tight').length, ok: outG.filter((g) => g.status === 'ok').length,
    left: Math.round(sum(outG, (g) => g.left)), practiceBad: outG.filter((g) => (g.practice.year && !g.practice.graph && g.practice.needDays > 0) || (g.dual ? g.dual.short >= g.practice.dayHours : g.practice.graph && g.practice.diff)).length,
    teachersOver: outT.filter((t) => t.over.length).length,
  };
  return { weekId, weeks, groups: outG, teachers: outT, total, loss, hoursPerPair: hpp };
}
