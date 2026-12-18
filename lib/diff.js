// Сравнение двух версий расписания (черновик ↔ опубликованное, версия ↔ версия)
const slotKey = (l) => [l.groupId, l.day, l.allDay ? 'D' : l.start, l.subgroup || 0].join('|');
const sig = (l) => [l.subject, [...(l.teacherIds || [])].sort().join(','), l.room || ''].join('|');

export function diffLessons(prev = [], next = []) {
  const a = new Map(), b = new Map();
  for (const l of prev) { const k = slotKey(l); if (!a.has(k)) a.set(k, []); a.get(k).push(l); }
  for (const l of next) { const k = slotKey(l); if (!b.has(k)) b.set(k, []); b.get(k).push(l); }
  const added = [], removed = [], changed = [];
  for (const [k, ls] of b) {
    const old = a.get(k);
    if (!old) { added.push(...ls); continue; }
    const os = old.map(sig).sort().join('#'), ns = ls.map(sig).sort().join('#');
    if (os !== ns) {
      const before = old[0], after = ls[0];
      const fields = [];
      if (before.subject !== after.subject) fields.push('subject');
      if ([...(before.teacherIds || [])].sort().join() !== [...(after.teacherIds || [])].sort().join()) fields.push('teacher');
      if ((before.room || '') !== (after.room || '')) fields.push('room');
      changed.push({ before, after, fields, key: k });
    }
  }
  for (const [k, ls] of a) if (!b.has(k)) removed.push(...ls);
  return { added, removed, changed, total: added.length + removed.length + changed.length };
}

// Для подсветки: id урока → 'added' | 'changed'; плюс «призраки» удалённых
export function diffMarks(prev, next) {
  const d = diffLessons(prev, next);
  const marks = {};
  for (const l of d.added) marks[l.id] = 'added';
  for (const c of d.changed) marks[c.after.id] = 'changed';
  return { marks, removed: d.removed, diff: d };
}
