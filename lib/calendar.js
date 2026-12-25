// Учебный календарь группы: курс, часы в дне П/О и П/П, график производственной практики, каникулы.
//   group.practice = [{ id, from:'2026-12-14', to:'2026-12-26', days:[0..5], restOff:bool }]
//     days — дни недели практики (Пн=0); остальные дни — учебные, или «без занятий», если restOff
//     hours — свои часы дня П/П в этом периоде; kind: 'dual' — дуальное обучение: days — дни на предприятии, остальные — в лицее
//   settings.holidays = [{ from, to, name, scope }] — каникулы и праздники (scope — кому, по умолчанию всем)
//   settings.workDays / workDaysByCourse / group.workDays — учебные дни недели; settings.specialDays — особые дни
import { parseIso, isoDate, addDays, dowOf } from './util.js';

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

// Часов в дне П/О для группы: вручную → правило → по курсу
export function dayHoursOf(g, settings = {}) {
  if (g && +g.dayHours) return +g.dayHours;
  if (g && +g.ruleDayHours) return +g.ruleDayHours;
  const by = settings.dayHoursByCourse || {};
  return +by[groupCourse(g)] || settings.trainingDayHours || 6;
}
// Часов в дне П/П и дуального дня: у периода графика (если известна дата) → у группы → правило → по курсу
export function practiceHoursOf(g, settings = {}, iso = null) {
  if (iso) { const p = awayPeriod(g, iso); if (p && +p.hours) return +p.hours; }
  if (g && +g.practiceHours) return +g.practiceHours;
  if (g && +g.rulePracticeHours) return +g.rulePracticeHours;
  return +(settings.practiceHoursByCourse || {})[groupCourse(g)] || 8;
}

const inRange = (iso, a, b) => (!a || iso >= a) && (!b || iso <= b);
export const hasGraph = (g) => !!(g && g.practice && g.practice.length);
// Периоды графика, действующие в этот день: введённые вручную важнее загруженных из Kundoluk
function periodsAt(g, iso) {
  const now = ((g && g.practice) || []).filter((p) => inRange(iso, p.from, p.to));
  const man = now.filter((p) => p.source !== 'kundoluk');
  return man.length ? man : now;
}
const awayPeriod = (g, iso) => { const d = dowOf(iso); return periodsAt(g, iso).find((p) => (p.days || []).includes(d)) || null; };
// День вне лицея: П/П или дуальный день на предприятии
export const isAway = (status) => status === 'practice' || status === 'dual';

// ---------- дуальное обучение ----------
export const dualPeriods = (g) => ((g && g.practice) || []).filter((p) => p.kind === 'dual').sort((a, b) => a.from.localeCompare(b.from));
export const dualInWeek = (g, weekId) => dualPeriods(g).find((p) => p.from <= addDays(weekId, 5) && p.to >= weekId) || null;
// Общеобразовательные и общие для всех профессий предметы: во время дуального обучения их читают в лицее.
// Это только начальное деление — завуч меняет его в «Настройки → П/О, П/П, дуальное» (settings.dualSubjects).
const GENERAL = /кыргыз|русск|иностранн|англий|немецк|литератур|адабият|манас|(^|\s)истори|алгебр|геометр|математ|^физика|физическ\S* культур|хими|биолог|географ|человек и общ|обществозн|астроном|допризывн|здоров\S* образ|основы бизнес|предпринимательств|правовые основы|^информатика/i;
export const dualKey = (r) => String(r.subjectFull || r.subject || '').trim().toLowerCase();
// Где читается предмет в дуальный период: 'lyceum' | 'work'. П/П — всегда на предприятии
export function dualPlace(r, settings = {}) {
  if (r.kind === 'practice') return 'work';
  const own = (settings.dualSubjects || {})[dualKey(r)];
  if (own === 'lyceum' || own === 'work') return own;
  if (r.kind === 'training') return 'work';
  return GENERAL.test(r.subjectFull || r.subject || '') ? 'lyceum' : 'work';
}

// Кому адресованы каникулы / особый день: 'all' | курс 'c1','c2','m10' | смена 's1','s2' | список групп 'g:<id>,<id>'
export const SCOPES = { all: 'все группы', c1: '1 курс', c2: '2 курс', m10: '10 месяцев', s1: '1 смена', s2: '2 смена' };
export const shiftNo = (g = {}) => +(g.shiftManual || g.ruleShift || g.shift || 1);
export function inScope(g, scope) {
  if (!scope || scope === 'all') return true;
  if (!g) return false;
  if (scope === 's1' || scope === 's2') return shiftNo(g) === +scope[1];
  if (scope.startsWith('g:')) return scope.slice(2).split(',').includes(g.id);
  return groupCourse(g) === scope;
}

// Учебные дни недели группы (Пн=0): вручную у группы → правило → по курсу → общие
export function workDaysOf(g, settings = {}) {
  const all = Array.from({ length: Math.min(6, settings.daysPerWeek || 6) }, (_, i) => i);
  const pick = (a) => (Array.isArray(a) && a.length ? a : null);
  const base = pick(g && g.workDays) || pick(g && g.ruleWorkDays) || pick(g && (settings.workDaysByCourse || {})[groupCourse(g)]) || pick(settings.workDays) || all;
  const off = (g && g.offDays) || [];
  return off.length ? base.filter((d) => !off.includes(d)) : base;
}
export function workDaysSrc(g, settings = {}) {
  if ((g.workDays || []).length) return 'вручную';
  if ((g.ruleWorkDays || []).length) return 'правило';
  if (((settings.workDaysByCourse || {})[groupCourse(g)] || []).length) return 'по курсу';
  return 'общие';
}

// Особые дни: settings.specialDays = [{ id, from, to, kind:'work'|'short', maxPairs, name, scope }]
//   work — занятия есть, хотя по неделе или каникулам день нерабочий; short — сокращённый день
const specialOf = (g, iso, settings, kind) => (settings.specialDays || []).find((x) => x.kind === kind && inRange(iso, x.from, x.to) && inScope(g, x.scope));

// Статус дня: study | practice | dual | off | holiday
// settings._memo (Map) — память на время одного расчёта, пока группы и настройки не меняются (симуляция года)
export function dayStatus(g, iso, settings = {}) {
  if (!settings._memo || !g || !g.id) return statusOf(g, iso, settings);
  let m = settings._memo.get(g.id); if (!m) settings._memo.set(g.id, m = new Map());
  let r = m.get(iso); if (!r) m.set(iso, r = statusOf(g, iso, settings));
  return r;
}
function statusOf(g, iso, settings) {
  const dow = dowOf(iso);
  if (dow > 5) return 'off';
  const work = !!specialOf(g, iso, settings, 'work');
  const ps = periodsAt(g, iso);
  const away = ps.find((p) => (p.days || []).includes(dow));
  // каникулы: П/П и дуальные дни в них продолжаются, только если так отмечено у каникул (keepPractice)
  const hol = work ? [] : (settings.holidays || []).filter((h) => inRange(iso, h.from, h.to) && inScope(g, h.scope));
  if (hol.length && !(away && hol.every((h) => h.keepPractice))) return 'holiday';
  if (away) return away.kind === 'dual' ? 'dual' : 'practice';
  if (work) return 'study';
  if (ps.some((p) => p.restOff)) return 'off';
  return workDaysOf(g, settings).includes(dow) ? 'study' : 'off';
}

export function weekPlan(g, weekId, settings = {}) {
  return [0, 1, 2, 3, 4, 5].map((d) => dayStatus(g, addDays(weekId, d), settings));
}

// Сколько пар можно в этот день: { min, max }. Группа вручную → правило → настройки; день недели и сокращённый день только уменьшают
export function dayLimits(g, iso, settings = {}) {
  const S = (g && g.slots && g.slots.length) || 4;
  let max = +(g && g.maxPairs) || +(g && g.ruleMaxPairs) || +settings.maxPairsPerDay || 4;
  const byDay = iso ? +((settings.maxPairsByDay || [])[dowOf(iso)]) || 0 : 0;
  if (byDay) max = Math.min(max, byDay);
  const sh = iso && specialOf(g, iso, settings, 'short');
  if (sh) max = Math.min(max, Math.max(1, +sh.maxPairs || 2));
  max = Math.min(max, S);
  const min = Math.min(+(g && g.minPairs) || +settings.minPairsPerDay || 3, max);
  return { min: Math.max(1, min), max, short: !!sh };
}

// Учебных, практических и дуальных дней от даты weekId (включительно) до даты end; practiceH, dualH — их часы
export function countDays(g, weekId, end, settings = {}) {
  const out = { study: 0, practice: 0, dual: 0, holiday: 0, practiceH: 0, dualH: 0 };
  const endIso = isoDate(end);
  for (let iso = weekId; iso <= endIso; iso = addDays(iso, 1)) {
    if (dowOf(iso) > 5) continue;
    const st = dayStatus(g, iso, settings);
    if (st in out) out[st]++;
    if (isAway(st)) out[st + 'H'] += practiceHoursOf(g, settings, iso);
  }
  return out;
}

// ---------- план П/О ----------
// group.training = [{ id, from, to, days:[0..5], perWeek }] — в какие дни недели и сколько дней П/О ставить.
//   days пусто — любой учебный день; perWeek null — сколько нужно по нагрузке, 0 — в эти недели П/О нет.
export function trainingPlan(g, weekId, settings = {}) {
  const to = addDays(weekId, 5);
  const p = ((g && g.training) || []).find((x) => (!x.from || x.from <= to) && (!x.to || x.to >= weekId));
  const def = settings.trainingDefault || {};
  const src = p || (((def.days || []).length || def.perWeek != null) ? def : null);
  if (!src) return null;
  return { days: (src.days || []).length ? [...src.days] : null, perWeek: src.perWeek == null || src.perWeek === '' ? null : +src.perWeek, own: !!p };
}
export function trainingLabel(p) {
  const d = (p.days || []).length ? p.days.map((x) => DSHORT[x]).join(', ') : 'любые дни';
  if (p.perWeek === 0) return 'П/О нет';
  return `П/О: ${d}${p.perWeek ? ` · ${p.perWeek} дн. в неделю` : ' · сколько нужно по часам'}`;
}

// ---------- график: закрасить недели ----------
// Какой вариант стоит у группы на неделе: study | mt | mf | all | custom | dual | off | holiday
export function weekKind(g, weekId, settings = {}) {
  const plan = weekPlan(g, weekId, settings);
  if (plan.every((s) => s === 'holiday' || s === 'off') && plan.some((s) => s === 'holiday')) return 'holiday';
  if (plan.every((s) => s === 'off')) return 'off';
  if (plan.includes('dual')) return 'dual';
  const pr = plan.map((s, i) => (s === 'practice' ? i : -1)).filter((i) => i >= 0);
  if (!pr.length) return 'study';
  const now = (g.practice || []).filter((p) => p.from <= addDays(weekId, 5) && p.to >= weekId && (p.days || []).length);
  const man = now.filter((p) => p.source !== 'kundoluk');
  const p = (man.length ? man : now)[0];
  const k = p && Object.keys(PRESETS).find((x) => String(PRESETS[x].days) === String(p.days) && PRESETS[x].restOff === !!p.restOff);
  return k || 'custom';
}
// Новый список периодов группы: недели weekIds получают вариант kind
//   study | mt | mf | all | off | custom{days,restOff} | dual{days — дни на предприятии}; custom.hours — свои часы дня
export function paintWeeks(g, weekIds, kind, custom = null, newId = () => 'P' + Math.random().toString(36).slice(2, 10)) {
  let ps = (g.practice || []).map((p) => ({ ...p }));
  for (const wk of weekIds) {
    const a = wk, b = addDays(wk, 6);
    const out = [];
    for (const p of ps) {
      if (p.source === 'kundoluk' || p.to < a || p.from > b) { out.push(p); continue; }
      if (p.from < a) out.push({ ...p, id: newId(), to: addDays(a, -2) > p.from ? addDays(a, -2) : p.from });
      if (p.to > b) out.push({ ...p, id: newId(), from: addDays(b, 1) });
    }
    ps = out;
    const kd = ps.some((p) => p.source === 'kundoluk' && p.to >= a && p.from <= b);
    const spec = kind === 'study' ? (kd ? { days: [], restOff: false, kind: 'study' } : null)
      : kind === 'off' ? { days: [], restOff: true, kind: 'off' }
        : kind === 'dual' ? { days: [...((custom && custom.days) || [])].sort(), restOff: false, kind: 'dual' }
        : kind === 'custom' ? { days: [...((custom && custom.days) || [])].sort(), restOff: !!(custom && custom.restOff) }
          : PRESETS[kind] ? { days: [...PRESETS[kind].days], restOff: PRESETS[kind].restOff } : null;
    if (spec && spec.days.length && custom && +custom.hours) spec.hours = +custom.hours;
    if (spec) ps.push({ id: newId(), from: a, to: addDays(a, 5), ...spec, source: 'manual' });
  }
  // соседние недели с одинаковым вариантом — один период; вручную заданные — первыми
  const man = ps.filter((p) => p.source !== 'kundoluk').sort((x, y) => x.from.localeCompare(y.from));
  const merged = [];
  for (const p of man) {
    const l = merged[merged.length - 1];
    const same = l && String(l.days) === String(p.days) && !!l.restOff === !!p.restOff && (l.kind || '') === (p.kind || '') && (+l.hours || 0) === (+p.hours || 0);
    if (same && p.from <= addDays(l.to, 2)) { if (p.to > l.to) l.to = p.to; } else merged.push({ ...p });
  }
  return [...merged, ...ps.filter((p) => p.source === 'kundoluk')];
}

// Когда закончится П/П, если начать с from и идти вариантом preset, чтобы набрать hours часов
export function practiceEnd(g, from, preset, hours, settings = {}) {
  const dh = +preset.hours || practiceHoursOf(g, settings);
  const probe = { ...g, practice: [{ from, to: addDays(from, 400), days: preset.days, restOff: preset.restOff }] };
  let left = hours, iso = from, days = 0;
  for (let i = 0; i < 400 && left > 0; i++, iso = addDays(iso, 1)) if (dowOf(iso) < 6 && dayStatus(probe, iso, settings) === 'practice') { left -= dh; days++; if (left <= 0) return { to: iso, days, hours: days * dh }; }
  return left <= 0 ? { to: iso, days, hours: days * dh } : null;
}

export const PRESETS = {
  all: { days: [0, 1, 2, 3, 4, 5], restOff: false, label: 'Пн–Сб — вся неделя П/П' },
  mf: { days: [0, 1, 2, 3, 4], restOff: true, label: 'Пн–Пт П/П, без учебных дней' },
  mt: { days: [0, 1, 2, 3], restOff: false, label: 'Пн–Чт П/П, Пт–Сб — учёба' },
};
export const DSHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
export function periodLabel(p) {
  if (p.kind === 'dual') { const ly = [0, 1, 2, 3, 4, 5].filter((d) => !(p.days || []).includes(d)).map((d) => DSHORT[d]).join(', '); return `дуальное: ${ly ? `в лицее ${ly}` : 'все дни на предприятии'}`; }
  if (!(p.days || []).length) return p.kind === 'study' ? 'учёба' : p.kind === 'holiday' ? 'каникулы' : 'без занятий';
  const pr = Object.values(PRESETS).find((x) => String(x.days) === String(p.days) && !!x.restOff === !!p.restOff);
  const days = (p.days || []).map((d) => DSHORT[d]).join(',');
  return pr ? pr.label : `П/П: ${days}${p.restOff ? ', остальные без занятий' : ', остальные — учёба'}`;
}
