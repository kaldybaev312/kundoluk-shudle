// Состояние урока — в одном месте: по плану, не проведён, замена преподавателем, замена другим предметом.
export function lessonState(l) {
  if (!l) return 'planned';
  if (l.cancelled) return 'cancelled';
  if (l.substituteSubject) return 'subjectSwap';
  if (l.substituteFor) return 'substitute';
  return 'planned';
}
export const STATE_LABEL = { planned: 'по плану', cancelled: 'не проведён', substitute: 'замена', subjectSwap: 'замена предметом' };

// Вернуть урок «как было по плану»: снять отмену и замены (для копирования недели, отмены замены)
export function restoreOriginal(l) {
  const x = { ...l };
  delete x.cancelled;
  if (x.substituteFor) { x.teacherIds = x.substituteFor; delete x.substituteFor; }
  if (x.substituteSubject) {
    Object.assign(x, { subject: x.substituteSubject.subject, subjectFull: x.substituteSubject.subjectFull || x.subjectFull, kind: x.substituteSubject.kind || x.kind, loadRowId: x.substituteSubject.loadRowId });
    delete x.substituteSubject;
  }
  return x;
}
