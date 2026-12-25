// Ошибки архива, которые видно по нагрузке. Часы группы и преподавателя не меняются — меняется только предмет занятия.
//   subject — предмета нет в нагрузке группы, но понятно, какой это (у преподавателя там один такой предмет или похожее название)
//   over    — предмета прочитано больше, чем положено за год, а у соседнего предмета того же преподавателя часов не хватает:
//             «Спецтех» на бумаге, «кыргызский» вместо литературы, «алгебра» вместо геометрии → лишнее переносится туда
import { clean } from './util.js';

const FAMILY = [/кыргыз|адабият|манас/i, /русск/i, /алгебр|геометр|математ/i];
const family = (r) => FAMILY.findIndex((x) => x.test(r.subjectFull || r.subject || ''));
const spec = (l) => /спец\.?\s*тех/i.test(l.subjectPaper || '');
const norm = (s) => clean(s).toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яөүң0-9]/gi, '').slice(0, -2);
const plan = (r) => +r.hoursYear || 0;

export function archiveFixes(weeks, rows, { gm, tm }) {
  const all = [], items = [], read = new Map(), rowOf = new Map(rows.map((r) => [r.id, r])), byG = new Map();
  for (const r of rows) { if (!byG.has(r.groupId)) byG.set(r.groupId, []); byG.get(r.groupId).push(r); }
  for (const w of weeks) for (const l of w.lessons) { all.push(l); if (l.loadRowId && !l.cancelled) read.set(l.loadRowId, (read.get(l.loadRowId) || 0) + (+l.hours || 0)); }
  const code = (gid) => (gm.get(gid) || {}).code || '?', who = (l) => (l.teacherIds.length ? (tm.get(l.teacherIds[0]) || {}).short : l.teacher) || '?';
  const sum = (ls) => ls.reduce((n, l) => n + (+l.hours || 0), 0), leads = (r, t) => !!t && (r.teacherIds || []).includes(t);
  // 1) предмета нет в нагрузке
  const lost = new Map();
  for (const l of all) if (l.groupId && !l.loadRowId && l.kind !== 'practice') { const k = [l.groupId, clean(l.subjectFull || l.subject).toLowerCase(), l.teacherIds[0] || l.teacher].join('|'); if (!lost.has(k)) lost.set(k, []); lost.get(k).push(l); }
  const taken = [];
  for (const [k, ls] of lost) {
    const l = ls[0], t = l.teacherIds[0], h = sum(ls), own = (byG.get(l.groupId) || []).filter((r) => r.kind === l.kind), n = norm(l.subjectFull || l.subject);
    const alike = own.filter((r) => { const m = norm(r.subjectFull || r.subject); return n.length > 5 && m.length > 5 && (m.includes(n) || n.includes(m)); });
    const mine = own.filter((r) => leads(r, t) && family(r) < 0), r = alike.length === 1 ? alike[0] : mine.length === 1 && (read.get(mine[0].id) || 0) + h <= plan(mine[0]) ? mine[0] : null;
    const name = `${code(l.groupId)}: «${l.subjectFull || l.subject}»${spec(l) ? ' (на бумаге «Спецтех»)' : ''}, ${who(l)} — ${ls.length} зан., ${h} ч`;
    if (r) { items.push({ id: 'sub|' + k, kind: 'subject', rowId: r.id, lessonIds: ls.map((x) => x.id), hours: h, text: `${name}. В нагрузке такого предмета нет → «${r.subjectFull || r.subject}»` }); read.set(r.id, (read.get(r.id) || 0) + h); taken.push(...ls.map((x) => ({ l: x, r }))); } else items.push({ id: 'q|' + k, kind: 'info', text: `${name}. В нагрузке такого предмета нет, и непонятно, какой это — выберите во вкладке «Ошибки и сопоставление»` });
  }
  // 2) перебор при нехватке у соседнего предмета
  for (const a of rows) {
    let over = (read.get(a.id) || 0) - plan(a); if (a.kind !== 'lesson' || !plan(a) || over < 2) continue;
    const rs = byG.get(a.groupId), ls = all.filter((l) => l.loadRowId === a.id && !l.cancelled && !l.manualRow && !l.locked).sort((x, y) => y.date.localeCompare(x.date) || y.pair - x.pair);
    const need = (r) => plan(r) - (read.get(r.id) || 0);
    for (const b of rs.filter((r) => r !== a && r.kind === 'lesson' && need(r) >= 2).sort((x, y) => need(y) - need(x))) {
      if (over < 2) break;
      const kin = family(a) >= 0 && family(a) === family(b), pick = [];
      if (!kin && family(a) >= 0) continue;
      for (const l of ls) {
        if (over < 2 || need(b) < +l.hours) break;
        // тот же преподаватель ведёт оба предмета; или прежний, которого в нагрузке группы уже нет, — тогда оба ведёт его преемник
        const t = l.teacherIds[0], same = leads(b, t) || (!rs.some((r) => leads(r, t)) && (a.teacherIds || []).some((x) => leads(b, x)));
        if (!same || !(kin || (spec(l) && family(b) < 0)) || taken.some((x) => x.l === l)) continue;
        pick.push(l); taken.push({ l, r: b }); over -= +l.hours; read.set(b.id, (read.get(b.id) || 0) + +l.hours); read.set(a.id, read.get(a.id) - +l.hours);
      }
      if (pick.length) items.push({ id: `over|${a.id}|${b.id}`, kind: 'over', rowId: b.id, lessonIds: pick.map((l) => l.id), hours: sum(pick), text: `${code(a.groupId)}: «${a.subject}» прочитано ${(read.get(a.id) || 0) + sum(pick)} ч при норме ${plan(a)}, а «${b.subject}» — ${read.get(b.id) - sum(pick)} из ${plan(b)}. Последние ${pick.length} зан. (${sum(pick)} ч) → в «${b.subject}»` });
    }
    const left = (read.get(a.id) || 0) - plan(a);
    if (left > 4) items.push({ id: 'ov|' + a.id, kind: 'info', text: `${code(a.groupId)} «${a.subject}»: прочитано ${read.get(a.id)} ч при норме ${plan(a)} — на ${left} ч больше. Переносить некуда, проверьте нагрузку` });
  }
  // 3) преподавателя нет в Kundoluk: часы группе идут, а ему — нет
  const gone = new Map(); for (const l of all) if (!l.teacherIds.length && l.teacher && l.kind !== 'practice') { const x = gone.get(l.teacher) || { n: 0, h: 0 }; x.n++; x.h += +l.hours || 0; gone.set(l.teacher, x); }
  for (const [t, x] of gone) items.push({ id: 'gone|' + t, kind: 'info', text: `${t}: ${x.n} зан., ${x.h} ч. В Kundoluk такого преподавателя нет — группам часы засчитаны, в его отчёт они не попадут` });
  return items;
}
// Применить: занятие → строка нагрузки. Отметка manualRow сохраняет исправление при повторном сопоставлении
export function applyFix(l, r) {
  l.note = `${l.note ? l.note + '; ' : ''}исправлено: было «${l.subjectFull || l.subject}»`; l.loadRowId = r.id; l.subject = r.subject; l.subjectFull = r.subjectFull || r.subject; l.kind = r.kind; l.manualRow = true;
}
