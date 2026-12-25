// Свойства группы и откуда они взялись — одна функция для сервера и интерфейса («почему так?»).
import { groupCourse, COURSE_NAMES, dayHoursOf, practiceHoursOf } from './calendar.js';

const BELL_SRC = { manual: 'вручную', rule: 'правило', kundoluk: 'Kundoluk', excel: 'время из Excel', shift: 'по смене' };
export function groupInfo(g = {}, settings = {}) {
  const shiftV = g.shiftManual || g.ruleShift || g.shift || null;
  const shiftSrc = g.shiftManual ? 'вручную' : g.ruleShift ? 'правило' : g.shift ? (g.kundolukId ? 'Kundoluk' : 'Excel') : 'не задана';
  const course = groupCourse(g);
  const courseSrc = g.courseManual ? 'вручную' : /\s\d\.\d\s+\d{4}\s*$/.test(g.kundolukName || '') ? 'Kundoluk' : g.section ? 'раздел Excel' : 'по умолчанию';
  const dh = dayHoursOf(g, settings);
  const dhSrc = +g.dayHours ? 'вручную' : +g.ruleDayHours ? 'правило' : `по курсу (${COURSE_NAMES[course]})`;
  return {
    shift: { v: shiftV, src: shiftSrc },
    bell: { v: g.bellName || null, src: g.bellId ? BELL_SRC[g.bellHow] || '' : 'нет звонков', times: (g.slots || []).map((t, i) => t + '–' + ((g.ends || [])[i] || '')) },
    course: { v: course, label: COURSE_NAMES[course], src: courseSrc },
    dayHours: { v: dh, src: dhSrc },
    practiceHours: { v: practiceHoursOf(g, settings), src: +g.practiceHours ? 'вручную' : +g.rulePracticeHours ? 'правило' : `по курсу (${COURSE_NAMES[course]})` },
    practice: (g.practice || []).length,
  };
}
