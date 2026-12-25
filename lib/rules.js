// База условий, которую задают один раз.
//   settings.groupRules   = [{ id, field: 'code'|'section'|'course'|'program'|'any', contains: 'WEB, ВЕБ', shift, bellId, dayHours, practiceHours, jugurtmo, workDays, maxPairs }]
//   settings.subjectRules = [{ id, subject: 'Ф/В, физ', group: '', room: 'с/з', notPairs: [1], days: [0..5] }]
// Порядок: вручную у группы > правило (первое подходящее по каждому полю) > автоматически.
import { groupCourse, COURSE_NAMES } from './calendar.js';

const toks = (s) => String(s || '').toLowerCase().split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
const has = (hay, needle) => { const h = String(hay || '').toLowerCase().replace(/ё/g, 'е'); return toks(needle).some((t) => h.includes(t.replace(/ё/g, 'е'))); };

export function groupField(g, field) {
  switch (field) {
    case 'code': return g.code;
    case 'section': return g.section;
    case 'course': return COURSE_NAMES[groupCourse(g)];
    case 'program': return [g.program, g.name, g.kundolukName].join(' ');
    default: return [g.code, g.section, COURSE_NAMES[groupCourse(g)], g.program, g.name, g.kundolukName].join(' ');
  }
}
export const matchGroupRule = (rule, g) => !!rule.contains && has(groupField(g, rule.field), rule.contains);

export function applyGroupRules(groups, rules = []) {
  for (const g of groups) {
    for (const k of ['ruleShift', 'ruleBellId', 'ruleDayHours', 'rulePracticeHours', 'ruleJugurtmo', 'ruleWorkDays', 'ruleMaxPairs', 'ruleIds']) delete g[k];
    const ids = [];
    for (const r of rules) {
      if (!matchGroupRule(r, g)) continue;
      ids.push(r.id);
      if (r.shift && g.ruleShift == null) g.ruleShift = +r.shift;
      if (r.bellId && g.ruleBellId == null) g.ruleBellId = r.bellId;
      if (+r.dayHours && g.ruleDayHours == null) g.ruleDayHours = +r.dayHours;
      if (+r.practiceHours && g.rulePracticeHours == null) g.rulePracticeHours = +r.practiceHours;
      if (r.jugurtmo && g.ruleJugurtmo == null) g.ruleJugurtmo = r.jugurtmo;
      if ((r.workDays || []).length && g.ruleWorkDays == null) g.ruleWorkDays = [...r.workDays];
      if (+r.maxPairs && g.ruleMaxPairs == null) g.ruleMaxPairs = +r.maxPairs;
    }
    if (ids.length) g.ruleIds = ids;
  }
  return groups;
}

export function subjectRulesFor(rules, subject, subjectFull, g) {
  return (rules || []).filter((r) => r.subject && has(`${subject} ${subjectFull || ''}`, r.subject) && (!r.group || (g && has(groupField(g, 'any'), r.group))));
}
// Можно ли поставить в эту пару/день по правилам предмета
export function slotAllowed(rules, day, pairIdx) {
  for (const r of rules) {
    if (r.days && r.days.length && !r.days.includes(day)) return false;
    if (pairIdx >= 0 && (r.notPairs || []).includes(pairIdx + 1)) return false;
  }
  return true;
}
export const ruleRoom = (rules) => (rules.find((r) => r.room) || {}).room || '';

// Какой жүгүртмө Kundoluk публиковать для группы: вручную > правило > по смене > единственный
export function jugurtmoOf(g) {
  const names = [...new Set((g.kdWeeks || []).map((w) => w.jugurtmo).filter(Boolean))];
  if (g.kdJugurtmo) return { name: g.kdJugurtmo, how: 'manual', names };
  if (g.ruleJugurtmo) return { name: g.ruleJugurtmo, how: 'rule', names };
  const sh = g.shiftManual || g.ruleShift || g.shift;
  const bySh = sh && names.find((n) => new RegExp('^\\s*' + sh + '\\D{0,3}смен', 'i').test(n));
  if (bySh) return { name: bySh, how: 'shift', names };
  if (names.length === 1) return { name: names[0], how: 'only', names };
  return { name: '', how: names.length ? 'choose' : 'none', names };
}
