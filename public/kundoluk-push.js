// Запись опубликованного расписания в Kundoluk через мост.
//
// Эндпоинт сохранения урока в расписании Kundoluk («Жүгүртмө», /mon/uas/…) пока неизвестен.
// Его ловит сам мост: включите «⚡ Мост расписания», в Kundoluk сохраните один урок в расписании
// и нажмите там «Опубликовать» — запросы появятся в «Справочники → Kundoluk → Пойманные запросы».
// По ним заполняется PUSH ниже; до этого публикация пишет только на сайт программы и в API журнала.
import { KD } from './kundoluk.js';

// Что уже поймано (25.12.2026): создание недели, заполнение дня, проверка накладок и публикация. Среди них нет сохранения урока
// («предмет в клетку»), а без него публиковать нельзя: неделя перезапишется старым жүгүртмө.
export const KNOWN = [[/insertnewunischeduleweek/i, 'создание недели'], [/filljugurtmoday/i, 'заполнение дня (кнопкой)'], [/analyzeunischedulepublishconflicts/i, 'проверка накладок'], [/publishunischeduleweek/i, 'публикация недели'], [/gradeschedulepublishdata/i, 'список недель группы']];
// Разобрать пойманное: что известно, а что похоже на сохранение урока
export function sortCaptures(xs) {
  const known = KNOWN.map(([re, name]) => ({ name, n: xs.filter((c) => re.test(c.path)).length })).filter((k) => k.n);
  const fresh = xs.filter((c) => String(c.method).toUpperCase() !== 'GET' && !KNOWN.some(([re]) => re.test(c.path)));
  return { known, fresh };
}
export const PUSH = null; // { savePath, buildBody(item, ctx), publishPath?, buildPublishBody?(ctx) }

export const pushReady = () => !!PUSH;

/** plan = ответ /kundoluk-plan: items с gradeId, subjectId, staffId, day, start, pair, room. */
export async function pushSchedule(plan, { onProgress = () => {} } = {}) {
  if (!PUSH) throw new Error('Запись в Kundoluk ещё не подключена: нужен запрос сохранения расписания (поймайте его мостом).');
  let ok = 0; const errors = [];
  for (const [i, it] of plan.items.entries()) {
    try { await KD.api(PUSH.savePath, PUSH.buildBody(it, plan)); ok++; } catch (e) { errors.push({ lessonId: it.lessonId, error: e.message }); }
    onProgress(i + 1, plan.items.length);
  }
  if (PUSH.publishPath) await KD.api(PUSH.publishPath, PUSH.buildPublishBody(plan));
  return { ok, errors };
}
