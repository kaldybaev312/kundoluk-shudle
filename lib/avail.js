// Явка преподавателя: в какие дни и в какое время он может вести.
//   teacher.avail = [ null | 'off' | { from:'08:00', to:'13:50' } ] × 6 дней (Пн..Сб); null — весь день
//   teacher.offDays — старый способ (нерабочие дни), учитывается тоже
import { toMin } from './util.js';
export function availOf(t, day) {
  if (!t) return null;
  if ((t.offDays || []).includes(+day)) return 'off';
  const a = t.avail && t.avail[+day];
  return a || null;
}
// Может ли преподаватель вести в интервале [s,e) (минуты) в этот день
export function canTeach(t, day, s, e) {
  const a = availOf(t, day);
  if (!a) return true;
  if (a === 'off') return false;
  const f = a.from ? toMin(a.from) : 0, to = a.to ? toMin(a.to) : 24 * 60;
  return s >= f && e <= to;
}
export function availLabel(a) {
  if (!a) return 'весь день';
  if (a === 'off') return 'не приходит';
  return `${a.from || '…'}–${a.to || '…'}`;
}
