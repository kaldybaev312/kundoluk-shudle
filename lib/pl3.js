// Связь с pl3service (СКУД и учёт посещаемости ПЛ №3).
//  → туда: опубликованное расписание недели (POST /api/agent/teacher-schedule) — для контроля опозданий преподавателей;
//  ← оттуда: кто из преподавателей сегодня пришёл / не пришёл по СКУД (GET /api/agent/staff-day) — чтобы сразу ставить замены.
// Адрес и ключ — только в переменных окружения сервера: PL3_URL, PL3_API_KEY (= SCHEDULE_API_KEY в pl3service).
import { groupSpan } from './bells.js';

// «Иванова Айгуль Асановна» и «Иванова А.А.» → один ключ (как в pl3service)
export function nameKey(fio) {
  const w = String(fio || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яөүң\s.-]/gi, ' ').replace(/\./g, ' ').split(/\s+/).filter(Boolean);
  if (!w.length) return '';
  const [last, ...rest] = w;
  return [last, ...rest.slice(0, 2).map((x) => x[0])].join(' ');
}
const shortKey = (k) => String(k || '').split(' ').slice(0, 2).join(' ');

// Опубликованная неделя → формат pl3service
export function pl3Payload(weekId, lessons, dir, settings = {}) {
  const gm = new Map(dir.groups.map((g) => [g.id, g])), tm = new Map(dir.teachers.map((t) => [t.id, t]));
  const by = new Map();
  for (const l of lessons) {
    if (l.cancelled || (l.allDay && l.kind === 'practice')) continue;
    const g = gm.get(l.groupId); if (!g) continue;
    const names = (l.teacherIds || []).map((id) => tm.get(id)).filter(Boolean).map((t) => t.full || t.short);
    if (!names.length) continue;
    let start = l.start, end = l.end;
    if (l.allDay) { const sp = groupSpan(g, settings.lessonMinutes || 80); start = sp.start; end = sp.end; }
    if (!start || !end) continue;
    if (!by.has(g.id)) by.set(g.id, { gradeName: g.code, weekStart: weekId, lessons: [] });
    by.get(g.id).lessons.push({ weekday: l.day + 1, lesson: l.allDay ? 0 : l.pair || ((g.slots || []).indexOf(l.start) + 1) || 0, bell: `${start}-${end}`, subjectName: l.subjectFull || l.subject, staffName: names.join(' / '), roomName: l.room || '' });
  }
  // группы без уроков на неделе тоже отправляем — чтобы в pl3service очистилась их старая неделя
  for (const g of dir.groups) if (!g.inactive && !by.has(g.id) && (g.kundolukId || g.code)) by.set(g.id, { gradeName: g.code, weekStart: weekId, lessons: [] });
  return { groups: [...by.values()] };
}

// Ответ pl3service «явка сотрудников» → наши преподаватели
export function matchStaffDay(data, dir) {
  const idx = new Map();
  for (const t of dir.teachers) for (const n of [t.full, t.short]) { const k = nameKey(n); if (k) { idx.set(k, t); if (!idx.has('s:' + shortKey(k))) idx.set('s:' + shortKey(k), t); else if (idx.get('s:' + shortKey(k)) !== t) idx.set('s:' + shortKey(k), null); } }
  const out = [];
  for (const x of [...(data.teachers || []), ...(data.masters || [])]) {
    const k = nameKey(x.fio);
    const t = idx.get(k) || idx.get('s:' + shortKey(k)) || null;
    out.push({ fio: x.fio, teacherId: t ? t.id : null, short: t ? t.short : null, status: x.status, in: x.in || '', late: x.late || 0, reason: x.reason || null });
  }
  return { date: data.date, scheduleLoaded: !!data.scheduleLoaded, staff: out };
}
