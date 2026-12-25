// Кабинет занятия. В лицее группа сидит в своём кабинете, а преподаватели ходят; но у некоторых преподавателей свой кабинет.
// Порядок: кабинет строки нагрузки → правило предмета (спортзал, компьютерный класс) → свой кабинет преподавателя (ownRoom)
//   → кабинет группы → кабинет, который преподаватель указал в анкете.
import { subjectRulesFor, ruleRoom } from './rules.js';

export function roomFor({ row = null, subject = '', subjectFull = '', kind = 'lesson', subgroup = 0, rules = null }, group = {}, teacher = {}, settings = {}) {
  if (kind === 'practice') return '';
  if (row && row.room) return row.room;
  const byRule = ruleRoom(rules || subjectRulesFor(settings.subjectRules, subject, subjectFull, group));
  if (byRule) return byRule;
  const t = teacher || {}, g = group || {};
  if (t.room && (t.ownRoom || kind === 'training')) return t.room; // П/О — у мастера в мастерской
  if (+subgroup === 2) return t.room || ''; // 1-я подгруппа остаётся в кабинете группы, 2-й нужен другой
  return g.homeRoom || t.room || '';
}
