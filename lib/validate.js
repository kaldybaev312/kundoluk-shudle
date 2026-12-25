// Проверка расписания: пересечения преподавателей, кабинетов, групп; нагрузка по дням; выходные дни
import { toMin, overlaps, DAYS_SHORT } from './util.js';
import { groupSpan } from './bells.js';
import { dayStatus, dayLimits, trainingPlan, DSHORT, isAway, dualInWeek, dualPlace } from './calendar.js';
import { canTeach, availLabel, availOf } from './avail.js';
import { subjectRulesFor, slotAllowed } from './rules.js';
import { addDays } from './util.js';

const SHARED_ROOM = /с\/з|спорт|акт\.?зал|стадион/i;

// Время урока. П/П и П/О — весь учебный день группы (по её звонкам)
export function lessonInterval(l, group, lessonMinutes = 80) {
  if (l.allDay) { const sp = groupSpan(group, lessonMinutes); return [sp.s, sp.e]; }
  const s = toMin(l.start);
  return [s, l.end ? toMin(l.end) : s + lessonMinutes];
}

// Объединённое занятие (поток): один преподаватель, один предмет, одно время, один кабинет
const sameStream = (a, b) => a.subject === b.subject && a.start === b.start && (a.room || '') === (b.room || '');

export function validate(lessons, dir, settings = {}, weekId = null) {
  const groupsById = new Map((dir.groups || []).map((g) => [g.id, g]));
  const teachersById = new Map((dir.teachers || []).map((t) => [t.id, t]));
  const roomsByName = new Map((dir.rooms || []).map((r) => [r.name, r]));
  const out = [];
  const add = (type, severity, ls, msg, extra = {}) => out.push({ id: type + ':' + ls.map((l) => l.id).sort().join(','), type, severity, lessonIds: ls.map((l) => l.id), msg, day: ls[0] ? ls[0].day : null, ...extra });
  const gname = (id) => (groupsById.get(id) || {}).code || '?';
  const tname = (id) => (teachersById.get(id) || {}).short || '?';
  const when = (l) => `${DAYS_SHORT[l.day]} ${l.start || 'весь день'}`;
  const lm = settings.lessonMinutes || 80;
  const iv = (l) => lessonInterval(l, groupsById.get(l.groupId), lm);
  const strictDay = settings.strictDay !== false; // окно и лишняя пара — ошибка

  // группы
  const byGroupDay = new Map();
  for (const l of lessons) { const k = l.groupId + '|' + l.day; if (!byGroupDay.has(k)) byGroupDay.set(k, []); byGroupDay.get(k).push(l); }
  for (const ls of byGroupDay.values()) {
    const practice = ls.find((l) => l.allDay && l.kind === 'practice');
    const training = ls.find((l) => l.allDay && l.kind !== 'practice');
    const whole = ls.filter((l) => l.allDay);
    if (whole.length > 1) add('group', 'error', whole, `${gname(whole[0].groupId)}: в ${DAYS_SHORT[whole[0].day]} одновременно ${whole.map((l) => l.subject).join(' и ')}`, { groupId: whole[0].groupId });
    for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) {
      const a = ls[i], b = ls[j];
      if (a.allDay || b.allDay) continue;
      const [a1, a2] = iv(a), [b1, b2] = iv(b);
      if (!overlaps(a1, a2, b1, b2)) continue;
      if (a.subgroup && b.subgroup && a.subgroup !== b.subgroup) continue;
      add('group', 'error', [a, b], `${gname(a.groupId)}: два урока одновременно (${when(a)}) — ${a.subject} и ${b.subject}`, { groupId: a.groupId });
    }
    if (practice) {
      const other = ls.filter((l) => !l.allDay);
      if (other.length) add('practice', 'warn', [practice, ...other], `${gname(practice.groupId)}: уроки в ${practice.dual ? 'дуальный день — группа на предприятии' : 'день производственной практики'} (${DAYS_SHORT[practice.day]})`, { groupId: practice.groupId });
    } else if (training) {
      const other = ls.filter((l) => !l.allDay);
      if (other.length) add('group', 'error', [training, ...other], `${gname(training.groupId)}: в день П/О (${DAYS_SHORT[training.day]}) стоят уроки — ${other.map((l) => l.subject).join(', ')}`, { groupId: training.groupId });
    }
    // окна у группы
    {
      const g0 = groupsById.get(ls[0].groupId);
      const idx = [...new Set(ls.filter((l) => !l.allDay && g0 && g0.slots).map((l) => g0.slots.indexOf(l.start)).filter((x) => x >= 0))].sort((a, b) => a - b);
      if (idx.length > 1) { const holes = idx[idx.length - 1] - idx[0] + 1 - idx.length; if (holes > 0) add('window', strictDay ? 'error' : 'warn', ls.filter((l) => !l.allDay), `${g0.code}: ${holes} ${holes === 1 ? 'окно' : 'окна'} в ${DAYS_SHORT[ls[0].day]}`, { groupId: g0.id }); }
      const lim = dayLimits(g0 || {}, weekId ? addDays(weekId, ls[0].day) : null, settings);
      const minP = lim.min, maxP = lim.max;
      if (g0 && idx.length && !ls.some((l) => l.allDay)) {
        if (idx.length < Math.min(minP, (g0.slots || []).length)) add('dayload', 'warn', ls.filter((l) => !l.allDay), `${g0.code}: в ${DAYS_SHORT[ls[0].day]} всего ${idx.length} ${idx.length === 1 ? 'пара' : 'пары'} (минимум ${minP})`, { groupId: g0.id });
        if (idx.length > maxP) add('dayload', strictDay ? 'error' : 'warn', ls.filter((l) => !l.allDay), `${g0.code}: в ${DAYS_SHORT[ls[0].day]} ${idx.length} пар (максимум ${maxP}${lim.short ? ', сокращённый день' : ''})`, { groupId: g0.id });
      }
      if (g0 && training && weekId) {
        const tp = trainingPlan(g0, weekId, settings);
        if (tp && tp.days && !tp.days.includes(training.day)) add('graph', 'warn', [training], `${g0.code}: П/О в ${DAYS_SHORT[training.day]}, а по плану — ${tp.days.map((d) => DSHORT[d]).join(', ')}`, { groupId: g0.id });
      }
    }
    // время не по звонкам группы
    const g = groupsById.get(ls[0].groupId);
    if (g && g.bellId && g.slots && g.slots.length) {
      for (const l of ls) if (!l.allDay && l.start && !g.slots.includes(l.start)) add('bell', 'warn', [l], `${g.code}: ${l.subject} в ${l.start} — не по звонкам «${g.bellName || 'группы'}» (${g.slots.join(', ')})`, { groupId: g.id });
    }
  }

  // преподаватели
  const byTeacherDay = new Map();
  for (const l of lessons) for (const t of (l.allDay && l.kind === 'practice') || l.cancelled ? [] : l.teacherIds || []) {
    const k = t + '|' + l.day; if (!byTeacherDay.has(k)) byTeacherDay.set(k, []); byTeacherDay.get(k).push(l);
  }
  for (const [k, ls] of byTeacherDay) {
    const tid = k.split('|')[0];
    const t = teachersById.get(tid) || {};
    for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) {
      const a = ls[i], b = ls[j];
      const [a1, a2] = iv(a), [b1, b2] = iv(b);
      if (!overlaps(a1, a2, b1, b2)) continue;
      if (a.groupId === b.groupId && a.subgroup && b.subgroup && a.subgroup !== b.subgroup && a.subject === b.subject) continue;
      if (a.groupId !== b.groupId && sameStream(a, b)) {
        if (a.allDay) { add('stream', 'warn', [a, b], `${tname(tid)}: ${a.subject} одновременно у ${gname(a.groupId)} и ${gname(b.groupId)} (${DAYS_SHORT[a.day]}, весь день) — Kundoluk считает это конфликтом`, { teacherId: tid }); continue; }
        add('stream', 'info', [a, b], `${tname(tid)}: объединённое занятие ${gname(a.groupId)} + ${gname(b.groupId)} (${when(a)}, ${a.subject})`, { teacherId: tid });
        continue;
      }
      add('teacher', 'error', [a, b], `${tname(tid)} в двух местах: ${gname(a.groupId)} ${a.start || a.subject + ' весь день'} и ${gname(b.groupId)} ${b.start || b.subject + ' весь день'} (${DAYS_SHORT[a.day]})`, { teacherId: tid });
    }
    // уникальные занятия (поток считаем один раз)
    const uniq = new Set(ls.filter((l) => !l.allDay).map((l) => l.start + '|' + l.subject + '|' + (l.room || '')));
    const max = t.maxPerDay || settings.defaultMaxPerDay || 4;
    if (!ls.some((l) => l.allDay) && uniq.size > max) add('teacherDay', 'warn', ls, `${tname(tid)}: ${uniq.size} пар в ${DAYS_SHORT[ls[0].day]} (максимум ${max})`, { teacherId: tid });
    if ((t.offDays || []).includes(ls[0].day) || availOf(t, ls[0].day) === 'off') add('teacherOff', 'error', ls, `${tname(tid)}: ${DAYS_SHORT[ls[0].day]} — не приходит (явка)`, { teacherId: tid });
    else { const out2 = ls.filter((l) => { const [a1, a2] = iv(l); return !canTeach(t, l.day, a1, a2); }); if (out2.length) add('teacherOff', 'error', out2, `${tname(tid)}: ${DAYS_SHORT[ls[0].day]} ${out2.map((l) => l.start || 'весь день').join(', ')} — вне явки (${availLabel(availOf(t, ls[0].day))})`, { teacherId: tid }); }
  }

  // кабинеты
  const byRoomDay = new Map();
  for (const l of lessons) {
    if (!l.room || l.cancelled || (l.allDay && l.kind === 'practice')) continue;
    const k = l.room + '|' + l.day; if (!byRoomDay.has(k)) byRoomDay.set(k, []); byRoomDay.get(k).push(l);
  }
  for (const [k, ls] of byRoomDay) {
    const room = k.split('|')[0];
    const shared = SHARED_ROOM.test(room) || (roomsByName.get(room) || {}).shared;
    for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) {
      const a = ls[i], b = ls[j];
      if (a.groupId === b.groupId) continue;
      const [a1, a2] = iv(a), [b1, b2] = iv(b);
      if (!overlaps(a1, a2, b1, b2)) continue;
      const commonT = (a.teacherIds || []).some((t) => (b.teacherIds || []).includes(t));
      if (commonT && sameStream(a, b)) continue;
      add('room', shared ? 'info' : (settings.strictRooms ? 'error' : 'warn'), [a, b], `Кабинет ${room} занят дважды: ${gname(a.groupId)} ${a.start || a.subject} и ${gname(b.groupId)} ${b.start || b.subject} (${DAYS_SHORT[a.day]})`, { room });
    }
  }

  // правила предметов
  if ((settings.subjectRules || []).length) {
    for (const l of lessons) {
      if (l.allDay || l.cancelled) continue;
      const g = groupsById.get(l.groupId); if (!g) continue;
      const rs = subjectRulesFor(settings.subjectRules, l.subject, l.subjectFull, g);
      if (rs.length && !slotAllowed(rs, l.day, g.slots ? g.slots.indexOf(l.start) : -1)) add('rule', 'warn', [l], `${g.code}: ${l.subject} ${DAYS_SHORT[l.day]} ${l.start} — против правила предмета`, { groupId: g.id });
    }
  }

  // график П/П и каникулы
  if (weekId) {
    const st = new Map();
    for (const l of lessons) {
      const g = groupsById.get(l.groupId); if (!g) continue;
      const k = l.groupId + '|' + l.day;
      if (!st.has(k)) st.set(k, dayStatus(g, addDays(weekId, l.day), settings));
      const s = st.get(k);
      if (s === 'study') {
        if (dualInWeek(g, weekId) && dualPlace(l, settings) === 'work' && !l.cancelled) add('dual', 'info', [l], `${g.code}: ${l.subject} ${DAYS_SHORT[l.day]} ${l.start || ''} — в дуальный период этот предмет читают на предприятии`, { groupId: g.id });
        continue;
      }
      if (isAway(s) && l.allDay && l.kind === 'practice') continue;
      const why = s === 'dual' ? 'дуальный день, группа на предприятии' : s === 'practice' ? 'день практики П/П по графику' : s === 'holiday' ? 'каникулы' : 'по графику без занятий';
      add('graph', 'warn', [l], `${g.code}: ${l.subject} ${DAYS_SHORT[l.day]} ${l.start || ''} — ${why}`, { groupId: g.id });
    }
    for (const g of dir.groups || []) {
      if (!g.practice || !g.practice.length) continue;
      for (let d = 0; d < (settings.daysPerWeek || 6); d++) {
        const st1 = dayStatus(g, addDays(weekId, d), settings);
        if (!isAway(st1)) continue;
        if (!lessons.some((l) => l.groupId === g.id && l.day === d && l.allDay && l.kind === 'practice')) out.push({ id: 'graphPP:' + g.id + d, type: 'graph', severity: 'info', lessonIds: [], msg: `${g.code}: ${DAYS_SHORT[d]} по графику ${st1 === 'dual' ? 'дуальное обучение' : 'П/П'} — в черновике нет (кнопка «Расставить по графику»)`, day: d, groupId: g.id });
      }
    }
  }

  // без преподавателя
  for (const l of lessons) {
    if (l.kind === 'practice') continue;
    if (!(l.teacherIds || []).length) add('noTeacher', 'info', [l], `${gname(l.groupId)}: «${l.subject}» без преподавателя (${when(l)})`, { groupId: l.groupId });
  }
  const order = { error: 0, warn: 1, info: 2 };
  return out.sort((a, b) => order[a.severity] - order[b.severity] || (a.day ?? 9) - (b.day ?? 9));
}

export function conflictSummary(conflicts) {
  const s = { error: 0, warn: 0, info: 0 };
  for (const c of conflicts) s[c.severity]++;
  return s;
}
