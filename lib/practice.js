// П/П «только начало»: завуч задаёт день начала, дни недели и часы в дне, а конец программа считает сама.
//   group.ppAuto = { from, days:[0..5], restOff, hours|null, skip:[понедельники], res:{ to, days, left, late, stopped } }
// Дни ставятся, пока не наберутся часы П/П из нагрузки. Каникулы, недели «без занятий» и дуальные пропускаются.
// Прошедшие недели — по архиву: был ли день практики на самом деле. Если после практики группа по архиву уже вернулась
// к учёбе, программа сама практику не продолжает: остаток показывается, вторую часть начинает завуч.
// Посчитанные периоды лежат в group.practice с пометкой auto: при каждом пересчёте они строятся заново.
import { addDays, parseIso, isoDate, mondayOf } from './util.js';
import { dayStatus, practiceHoursOf, weekKind } from './calendar.js';

export const isPP = (p) => p.kind !== 'dual' && (p.days || []).length > 0;
const monday = (iso) => isoDate(mondayOf(parseIso(iso)));

// need: { hours — часов П/П в год, start, end — учебный год группы }, archived: Map(понедельник → Set дат, когда была П/П)
export function autoPractice(g, need, settings = {}, archived = new Map(), { search = true } = {}) {
  const a = g.ppAuto, ph = +a.hours || practiceHoursOf({ ...g, practice: [] }, settings), skip = new Set(a.skip || []);
  // график Kundoluk с дня начала не действует: начало задал завуч
  const base = (g.practice || []).filter((p) => !p.auto && !(p.source === 'kundoluk' && isPP(p) && p.to >= a.from));
  const probe = { ...g, practice: base }, wp = { ...g, practice: [{ from: a.from, to: addDays(a.from, 500), days: a.days, restOff: !!a.restOff }] };
  // уже пройдено или поставлено отдельно: по архиву (до начала), по графику — где архива нет
  let done = 0;
  for (const [w, ds] of archived) if (w >= addDays(need.start, -7)) for (const d of ds) if (d < a.from) done += practiceHoursOf(probe, settings, d);
  for (let d = need.start; d <= need.end; d = addDays(d, 1)) if (!archived.has(monday(d)) && dayStatus(probe, d, settings) === 'practice') done += practiceHoursOf(probe, settings, d);
  const hours = Math.max(0, need.hours - done), want = Math.round(hours / ph), weeks = [];
  let n = 0, first = null, to = null, stopped = null;
  for (let w = monday(a.from), i = 0; i < 70 && n < want; i++, w = addDays(w, 7)) {
    const arch = archived.get(w), got = [];
    if (arch) { for (const d of [...arch].sort()) if (d >= a.from) got.push(d); if (!got.length && n) { stopped = w; break; } } else if (!skip.has(w) && !['off', 'dual'].includes(weekKind(probe, w, settings))) {
      for (let k = 0; k < 6 && n + got.length < want; k++) { const d = addDays(w, k); if (d >= a.from && dayStatus(wp, d, settings) === 'practice' && dayStatus(probe, d, settings) !== 'practice') got.push(d); }
    }
    if (!got.length) continue;
    n += got.length; first = first || got[0]; to = got[got.length - 1]; weeks.push(w);
  }
  const segs = [];
  for (const w of weeks) { const l = segs[segs.length - 1]; if (l && addDays(l.w, 7) === w) l.w = w; else segs.push({ w0: w, w }); }
  const more = (d) => { for (let x = addDays(d, 1); x <= addDays(monday(d), 5); x = addDays(x, 1)) if (dayStatus(wp, x, settings) === 'practice') return true; return false; };
  const own = segs.map((s, i) => ({ id: `PA${i}-${g.id}`, from: s.w0 < a.from ? a.from : s.w0, to: i === segs.length - 1 && !archived.has(s.w) && more(to) ? to : addDays(s.w, 5), days: [...a.days], restOff: !!a.restOff, ...(+a.hours ? { hours: +a.hours } : {}), auto: true, source: 'manual' }));
  const res = { first, to, days: n, ph, hours: n * ph, need: hours, left: Math.round(hours - n * ph), late: !!to && to > need.end, stopped };
  // не помещается до конца учебного года — с какого дня нужно было начать
  if (res.late && search) for (let i = 1, w = monday(a.from); i <= 40; i++) { w = addDays(w, -7); if (w < need.start) break; const r = autoPractice({ ...g, ppAuto: { ...a, from: w } }, need, settings, archived, { search: false }).res; if (r.days && !r.late && r.left < ph) { res.latest = w; break; } }
  return { practice: [...own, ...base], res };
}

// Новое начало. Прежняя практика до этого дня остаётся, после него — убирается (add — оставить всё, что задано вручную)
export function startPractice(g, { from, days, restOff, hours = null }, add = false) {
  const practice = (g.practice || []).flatMap((p) => {
    if (!isPP(p) || p.source === 'kundoluk') return [p];
    const { auto, ...q } = p, id = auto ? String(q.id).replace(/^PA/, 'PM') + from.slice(2) : q.id;
    if (add && !auto) return [p];
    if (p.to < from) return [{ ...q, id }];
    return p.from < from ? [{ ...q, id, to: addDays(from, -1) }] : [];
  });
  return { ppAuto: { from, days: [...days].sort(), restOff: !!restOff && days.length < 6, hours: +hours || null, skip: [] }, practice };
}

// Начало из уже стоящего графика: первый день последнего блока П/П (перерыв до трёх недель — каникулы — блок не разрывает)
export function startOf(g) {
  const ps = (g.practice || []).filter((p) => isPP(p) && !p.auto && p.source !== 'kundoluk').sort((a, b) => a.from.localeCompare(b.from));
  if (!ps.length) return null;
  let s = ps[0], end = ps[0].to;
  for (const p of ps.slice(1)) { if (p.from > addDays(end, 21)) s = p; if (p.to > end) end = p.to; }
  return { from: s.from, days: [...s.days], restOff: !!s.restOff, hours: s.hours || null };
}
