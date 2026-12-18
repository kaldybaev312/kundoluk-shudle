// Звонки (сетка пар) из Kundoluk: «1-смена», «2-смена», … → начало и конец каждой пары группы.
import { parseTime, toMin, addMin } from './util.js';

// "13:00-14:20" → { start: '13:00', end: '14:20' }
export function parseBell(s) {
  const m = String(s || '').match(/(\d{1,2})\s*[:.\-]\s*(\d{2})\s*[-–—]\s*(\d{1,2})\s*[:.\-]\s*(\d{2})/);
  if (!m) return null;
  const start = parseTime(`${m[1]}:${m[2]}`), end = parseTime(`${m[3]}:${m[4]}`);
  return start && end && toMin(end) > toMin(start) ? { start, end } : null;
}

// Kundoluk bell → [{n, start, end}] по номеру пары
export function bellSlots(bell) {
  return (bell && bell.hours ? bell.hours : [])
    .map((h) => ({ n: +h.lesson, ...(parseBell(h.bell) || {}) }))
    .filter((x) => x.start && x.n > 0)
    .sort((a, b) => a.n - b.n);
}

// Подобрать звонки к группе по времени из Excel (начала пар по порядку)
export function guessBell(bells, starts) {
  if (!starts || !starts.length) return null;
  let best = null, bestScore = 0;
  for (const b of bells || []) {
    const sl = bellSlots(b);
    if (!sl.length) continue;
    let score = 0;
    starts.forEach((t, i) => {
      if (sl[i] && sl[i].start === t) score += 3;
      else if (sl[i] && Math.abs(toMin(sl[i].start) - toMin(t)) <= 10) score += 2; // 12:25 ↔ 12:30
      else if (sl.some((x) => x.start === t)) score += 1;
    });
    if (score > bestScore) { bestScore = score; best = b; }
  }
  return bestScore >= Math.max(3, starts.length) ? best : null;
}

// Записать звонки в группу: slots — начала, ends — концы (по номеру пары)
export function applyBell(group, bell, lessonMinutes = 80) {
  const sl = bellSlots(bell);
  if (!sl.length) return false;
  group.bellId = bell.id;
  group.bellName = bell.name;
  group.slots = sl.map((x) => x.start);
  group.ends = sl.map((x) => x.end || addMin(x.start, lessonMinutes));
  return true;
}

export function slotEnd(group, start, lessonMinutes = 80) {
  const i = group && group.slots ? group.slots.indexOf(start) : -1;
  if (i >= 0 && group.ends && group.ends[i]) return group.ends[i];
  return addMin(start, lessonMinutes);
}

// Весь учебный день группы (для П/О и практики): с начала первой пары до конца последней
export function groupSpan(group, lessonMinutes = 80) {
  const s = group && group.slots && group.slots.length ? group.slots : ['08:00', '09:30', '11:00', '12:30'];
  const start = s[0];
  const end = group && group.ends && group.ends.length ? group.ends[group.ends.length - 1] : addMin(s[s.length - 1], lessonMinutes);
  return { start, end, s: toMin(start), e: toMin(end) };
}
