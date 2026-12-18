// Связка урока из Excel с предметом нагрузки Kundoluk (группа + преподаватель + предмет).
import { normSubject } from './names.js';

// Общеобразовательные предметы — их «Спецтех.» не означает
const GENERAL = new Set(['Русс.яз.', 'Русс.лит.', 'Кырг.тил', 'Кырг.адаб.', 'Англ.яз.', 'Алгебра', 'Геометрия', 'Физика', 'Химия', 'Биология', 'География', 'История', 'Чел.и общ.', 'Ф/В', 'ДПМ', 'Право']);
export const isGeneral = (row) => GENERAL.has(row.subject);
export const isGenericExcel = (subj) => /^спец/i.test(subj.key) || ['спецтех', 'спецтехнология', 'спецпредмет', 'спецдисциплина'].includes(subj.key);

// «Произ.граф» ↔ «Производственная графика»: каждый кусок — начало слова, по порядку. 1 = полное совпадение
export function abbrevScore(raw, full) {
  const norm = (x) => String(x || '').toLowerCase().replace(/ё/g, 'е');
  const toks = norm(raw).split(/[^a-zа-я0-9]+/).filter((t) => t.length >= 2);
  const words = norm(full).split(/[^a-zа-я0-9]+/).filter(Boolean);
  if (!toks.length || !words.length) return 0;
  let wi = 0, hit = 0;
  for (const t of toks) { while (wi < words.length && !words[wi].startsWith(t)) wi++; if (wi < words.length) { hit++; wi++; } }
  return hit / toks.length;
}

/**
 * Найти строку нагрузки для урока.
 * rows — строки нагрузки этой группы; teacherId — преподаватель из Excel (уже связанный) или null.
 * → { rowId | 'auto' | null, how, candidates: [rowId] }
 *   how: memory | exact | other-teacher | abbr | teacher | auto | guess | none
 */
export function resolveSubject({ subj, teacherId, rows, memory }) {
  if (memory) return { rowId: memory, how: 'memory', candidates: [] };
  const mine = teacherId ? rows.filter((r) => (r.teacherIds || []).includes(teacherId)) : [];
  const pick = (list, how) => ({ rowId: list[0].id, how, candidates: list.map((r) => r.id) });
  if (subj.kind === 'training' || subj.kind === 'practice') {
    const same = rows.filter((r) => r.kind === subj.kind);
    const m = same.filter((r) => mine.includes(r));
    if (m.length) return pick(m, 'exact');
    if (same.length) return pick(same, teacherId ? 'other-teacher' : 'exact');
    return { rowId: null, how: 'none', candidates: [] };
  }
  const keyOf = (r) => normSubject(r.subjectFull || r.subject).key;
  const exact = rows.filter((r) => keyOf(r) === subj.key || normSubject(r.subject).key === subj.key);
  if (exact.length) {
    const m = exact.filter((r) => mine.includes(r));
    if (m.length) return pick(m, 'exact');
    return pick(exact, teacherId ? 'other-teacher' : 'exact');
  }
  const scored = (list) => list.map((r) => ({ r, s: abbrevScore(subj.raw, r.subjectFull || r.subject) })).sort((a, b) => b.s - a.s);
  for (const list of [mine, rows]) {
    const sc = scored(list.filter((r) => r.kind === 'lesson'));
    if (sc.length && sc[0].s >= 0.99 && !(sc[1] && sc[1].s >= 0.99)) return { rowId: sc[0].r.id, how: 'abbr', candidates: sc.map((x) => x.r.id) };
  }
  const special = mine.filter((r) => r.kind === 'lesson' && !isGeneral(r));
  if (isGenericExcel(subj)) {
    if (special.length === 1) return { rowId: special[0].id, how: 'teacher', candidates: special.map((r) => r.id) };
    if (special.length > 1) return { rowId: 'auto', how: 'auto', candidates: special.map((r) => r.id) };
  }
  if (special.length === 1) return { rowId: special[0].id, how: 'guess', candidates: [special[0].id, ...rows.filter((r) => r !== special[0]).map((r) => r.id)] };
  const sc = scored(rows);
  return { rowId: null, how: 'none', candidates: [...new Set([...special.map((r) => r.id), ...sc.map((x) => x.r.id)])] };
}
