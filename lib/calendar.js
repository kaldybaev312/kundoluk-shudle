// Учебный календарь группы: курс, часы в дне П/О и П/П, график производственной практики, каникулы.
//   group.practice = [{ id, from:'2026-12-14', to:'2026-12-26', days:[0..5], restOff:bool }]
//     days — дни недели практики (Пн=0); остальные дни — учебные, или «без занятий», если restOff
//   settings.holidays = [{ from, to, name }] — каникулы для всех
import { parseIso, isoDate, addDays } from './util.js';

// Курс группы: Kundoluk «WEB-6/25 2.2 2025» → 2-летняя программа, 2 курс; «… 1.1 …» → 10 месяцев.
export function groupCourse(g = {}) {
  if (g.courseManual) return g.courseManual;
  const m = String(g.kundolukName || '').match(/\s(\d)\.(\d)\s+\d{4}\s*$/);
  if (m) return +m[1] === 1 ? 'm10' : +m[2] >= 2 ? 'c2' : 'c1';
  const s = String(g.section || '').toLowerCase();
  if (/10\s*мес|годичн/.test(s) && !/2-х|двух/.test(s)) return 'm10';
  if (/2\s*курс/.test(s)) return 'c2';
  return 'c1';
}
export const COURSE_NAMES = { c1: '1 курс', c2: '2 курс', m10: '10 месяцев' };

// Часов в дне П/О и П/П для группы
export function dayHoursOf(g, settings = {}) {
  if (g && +g.dayHours) return +g.dayHours;
  if (g && +g.ruleDayHours) return +g.ruleDayHours;
  const by = settings.dayHoursByCourse || {};
  return +by[groupCourse(g)] || settings.trainingDayHours || 6;
}

const inRange = (iso, a, b) => (!a || iso >= a) && (!b || iso <= b);
export const hasGraph = (g) => !!(g && g.practice && g.practice.length);

// Статус дня: study | practice | off | holiday
export function dayStatus(g, iso, settings = {}) {
  const dow = (parseIso(iso).getDay() + 6) % 7;
  if (dow >= (settings.daysPerWeek || 6)) return 'off';
  if ((settings.holidays || []).some((h) => inRange(iso, h.from, h.to))) return 'holiday';
  for (const p of (g && g.practice) || []) {
    if (!inRange(iso, p.from, p.to)) continue;
    if ((p.days || []).includes(dow)) return 'practice';
    if (p.restOff) return 'off';
  }
  return 'study';
}

export function weekPlan(g, weekId, settings = {}) {
  return [0, 1, 2, 3, 4, 5].map((d) => dayStatus(g, addDays(weekId, d), settings));
}

// Учебных и практических дней от недели weekId (включительно) до даты end
export function countDays(g, weekId, end, settings = {}) {
  const out = { study: 0, practice: 0, holiday: 0 };
  const endIso = isoDate(end);
  for (let iso = weekId; iso <= endIso; iso = addDays(iso, 1)) {
    const dow = (parseIso(iso).getDay() + 6) % 7;
    if (dow >= (settings.daysPerWeek || 6)) continue;
    const st = dayStatus(g, iso, settings);
    if (st in out) out[st]++;
  }
  return out;
}

export const PRESETS = {
  all: { days: [0, 1, 2, 3, 4, 5], restOff: false, label: 'Пн–Сб — вся неделя П/П' },
  mf: { days: [0, 1, 2, 3, 4], restOff: true, label: 'Пн–Пт П/П, без учебных дней' },
  mt: { days: [0, 1, 2, 3], restOff: false, label: 'Пн–Чт П/П, Пт–Сб — учёба' },
};
export const DSHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
export function periodLabel(p) {
  const pr = Object.values(PRESETS).find((x) => String(x.days) === String(p.days) && !!x.restOff === !!p.restOff);
  const days = (p.days || []).map((d) => DSHORT[d]).join(',');
  return pr ? pr.label : `П/П: ${days}${p.restOff ? ', остальные без занятий' : ', остальные — учёба'}`;
}
