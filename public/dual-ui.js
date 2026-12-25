// Дуальное обучение: переключатель «предмет читают в лицее / на предприятии». Общий для «Плана на год» и «Настроек».
import { dualKey, dualPlace } from '../lib/calendar.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Предметы дуальных групп без повторов; П/П не показываем — она всегда на предприятии
export function dualSubjectList(rows, settings) {
  const m = new Map();
  for (const r of rows) {
    if (r.kind === 'practice') continue;
    const k = dualKey(r); if (!k) continue;
    const x = m.get(k) || { key: k, name: r.subjectFull || r.subject, hours: 0, place: dualPlace(r, settings), own: !!(settings.dualSubjects || {})[k] };
    x.hours = Math.max(x.hours, +r.hoursYear || 0); m.set(k, x);
  }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}
export function renderDualSubjects(list) {
  const col = (place, title, hint) => {
    const xs = list.filter((x) => x.place === place);
    return `<div class="dcol ${place}"><h4>${title} <span class="badge">${xs.length}</span></h4><p class="hint">${hint}</p><div class="dlist">${xs.map((x) => `<button type="button" class="dsub" data-act="pl-dsub" data-k="${esc(x.key)}" data-to="${place === 'lyceum' ? 'work' : 'lyceum'}" title="Нажмите, чтобы перенести ${place === 'lyceum' ? 'на предприятие' : 'в лицей'}">${place === 'work' ? '<i>←</i> ' : ''}${esc(x.name)}${place === 'lyceum' ? ' <i>→</i>' : ''}</button>`).join('') || '<span class="muted">пусто</span>'}</div></div>`;
  };
  return `<div class="dcols">${col('lyceum', '🏫 Читают в лицее', 'Общеобразовательные и общие для всех предметы')}${col('work', '🏭 Читают на предприятии', 'Спецпредметы и П/О. П/П всегда здесь')}</div>`;
}
