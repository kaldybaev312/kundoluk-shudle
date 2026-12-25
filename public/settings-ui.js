// Вкладка «Настройки»: всё, что задаётся один раз, — в одном месте. Каждое изменение сохраняется сразу.
import { DAYS, DAYS_SHORT, addDays, weekLabel, weekIdOf } from '../lib/util.js';
import { COURSE_NAMES, SCOPES, workDaysOf, inScope, dualPeriods } from '../lib/calendar.js';
import { dualSubjectList, renderDualSubjects } from './dual-ui.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SECT = [['start', '🚀 С чего начать'], ['week', '📅 Рабочая неделя'], ['pairs', '⏱ Пары и окна'], ['prac', '🛠 П/О, П/П, дуальное'], ['hours', '📈 Часы и план года'], ['rooms', '🚪 Кабинеты и предметы'], ['access', '👥 Вход и доступ'], ['auto', '⚡ Автопилот'], ['print', '🖨 Печать Excel'], ['data', '💾 Данные и журнал']];
// Праздники с постоянной датой — только подсказка: завуч проверяет по приказу и добавляет сам
const FIXED = [['01-01', 'Новый год'], ['01-07', 'Рождество'], ['02-23', 'День защитника Отечества'], ['03-08', 'Международный женский день'], ['03-21', 'Нооруз'], ['04-07', 'День народной Апрельской революции'], ['05-01', 'Праздник труда'], ['05-05', 'День Конституции'], ['05-09', 'День Победы'], ['11-07', 'Дни истории и памяти предков'], ['11-08', 'Дни истории и памяти предков']];

export function createSettingsUI(ctx) {
  const { S, api, $, $$, toast, act, render, refreshDir } = ctx;
  const get = (key) => { const [k, sub] = key.split('.'); return sub ? (S.settings[k] || {})[sub] : S.settings[k]; };
  const field = (label, body, hint = '') => `<div class="sfield"><div class="sl"><b>${label}</b>${hint ? `<span>${hint}</span>` : ''}</div><div class="sc">${body}</div></div>`;
  const num = (key, label, hint, min, max, unit = '') => field(label, `<input class="inp num" type="number" min="${min}" max="${max}" data-set="${key}" value="${esc(get(key) ?? '')}">${unit ? ` <span class="muted">${unit}</span>` : ''}`, hint);
  const txt = (key, label, hint = '') => field(label, `<input class="inp" type="text" data-set="${key}" value="${esc(get(key) ?? '')}" style="width:100%">`, hint);
  const chk = (key, label, hint, def = false) => field(label, `<label class="switch"><input type="checkbox" data-set="${key}" ${(get(key) ?? def) ? 'checked' : ''}><i></i></label>`, hint);
  const sel = (key, label, hint, opts) => field(label, `<select class="inp" data-set="${key}">${opts.map(([v, n]) => `<option value="${v}" ${String(get(key) ?? '') === String(v) ? 'selected' : ''}>${n}</option>`).join('')}</select>`, hint);
  const days = (key, val) => `<span class="daychips" data-days="${key}">${DAYS_SHORT.map((d, i) => `<label><input type="checkbox" value="${i}" ${(val || []).includes(i) ? 'checked' : ''}><span>${d}</span></label>`).join('')}</span>`;
  const card = (title, body, right = '') => `<div class="card sset"><div class="hd"><h3>${title}</h3><div class="spacer"></div>${right}</div><div class="bd">${body}</div></div>`;
  const scopeSel = (v, attr) => `<select class="inp" ${attr}>${Object.entries(SCOPES).map(([k, n]) => `<option value="${k}" ${(v || 'all') === k ? 'selected' : ''}>${n}</option>`).join('')}<optgroup label="Одна группа">${S.dir.groups.filter((g) => !g.inactive).sort((a, b) => a.code.localeCompare(b.code, 'ru', { numeric: true })).map((g) => `<option value="g:${g.id}" ${v === 'g:' + g.id ? 'selected' : ''}>${esc(g.code)}</option>`).join('')}</optgroup>${v && v.startsWith('g:') && v.includes(',') ? `<option value="${esc(v)}" selected>несколько групп</option>` : ''}</select>`;

  function sectWeek() {
    const s = S.settings, all = workDaysOf(null, { ...s, workDaysByCourse: {} }), by = s.workDaysByCourse || {}, ey = s.eduYear || {}, mx = s.maxPairsByDay || [];
    const y0 = +weekIdOf(new Date(S.weekId)).slice(0, 4) - (+S.weekId.slice(5, 7) >= 8 ? 0 : 1);
    const onPractice = (h) => S.dir.groups.filter((g) => !g.inactive && inScope(g, h.scope) && (g.practice || []).some((p) => (p.days || []).length && p.from <= h.to && p.to >= h.from)).length;
    const full = (md) => (md ? `${+md.slice(0, 2) >= 8 ? y0 : y0 + 1}-${md}` : '');
    const hol = s.holidays || [], sp = s.specialDays || [];
    const miss = FIXED.map(([md, n]) => [full(md), n]).filter(([d]) => new Date(d).getDay() !== 0 && !hol.some((h) => h.from <= d && h.to >= d));
    return card('Учебные дни', `${field('Все группы', days('workDays', all), 'В остальные дни занятия не ставятся')}
      ${Object.entries(COURSE_NAMES).map(([k, n]) => field(n, `${days('workDaysByCourse.' + k, by[k] || all)} ${by[k] ? `<button class="btn sm ghost" data-act="st-wdclear" data-k="${k}">↺ как у всех</button>` : '<span class="src">как у всех</span>'}`)).join('')}
      <p class="hint">Отдельной группе — в её карточке или «План на год → Настройка групп». Важнее всего то, что задано у группы, потом правило групп, потом курс, потом «все группы».</p>`)
      + card('Пар в день недели — не больше', `<div class="maxday">${DAYS.map((d, i) => `<label><span>${d}</span><input class="inp num" type="number" min="0" max="8" data-maxday="${i}" value="${mx[i] || ''}" placeholder="${s.maxPairsPerDay}"></label>`).join('')}</div><p class="hint">Пусто — общий максимум (${s.maxPairsPerDay}). Например, в субботу 3.</p>`)
      + card('Каникулы и праздники', `<table class="tlist ed" id="st-hol"><thead><tr><th>С</th><th>По</th><th>Название</th><th>Кому</th><th title="Отметьте, если в эти каникулы практика и дуальные дни продолжаются">П/П идёт</th><th></th></tr></thead><tbody>${hol.map((h, i) => `<tr data-i="${i}"><td><input type="date" class="inp" data-h="from" value="${h.from}"></td><td><input type="date" class="inp" data-h="to" value="${h.to}"></td><td><input class="inp" data-h="name" value="${esc(h.name || '')}" placeholder="Зимние каникулы"></td><td>${scopeSel(h.scope, 'data-h="scope"')}</td><td class="nowrap"><input type="checkbox" data-h="keepPractice" ${h.keepPractice ? 'checked' : ''} aria-label="П/П в каникулы продолжается">${onPractice(h) ? ` <span class="${h.keepPractice ? 'hint' : 'st-under'}" title="Групп, у которых в эти дни П/П или дуальное">${h.keepPractice ? '' : '−'}${onPractice(h)} гр.</span>` : ''}</td><td><button class="btn sm ghost" data-act="st-holdel" data-i="${i}" title="Удалить">✕</button></td></tr>`).join('') || `<tr><td colspan="6" class="muted">Не заданы — программа берёт примерно ${s.holidayWeeks} нед. каникул в год</td></tr>`}</tbody></table>
        ${miss.length ? `<details class="adv"><summary>Праздники с постоянной датой, которых нет в списке (${miss.length})</summary><p class="hint">Проверьте по приказу и добавьте нужные. Даты Орозо айт и Курман айт каждый год разные — добавьте их кнопкой «+ каникулы».</p>${miss.map(([d, n]) => `<button class="btn sm" data-act="st-holfix" data-d="${d}" data-n="${esc(n)}">+ ${d.slice(8)}.${d.slice(5, 7)} ${esc(n)}</button>`).join(' ')}</details>` : ''}`, '<button class="btn sm" data-act="st-holadd">+ каникулы</button>')
      + card('Особые дни: рабочая суббота, сокращённый день', `<table class="tlist ed" id="st-sp"><thead><tr><th>С</th><th>По</th><th>Что это</th><th>Пар не больше</th><th>Название</th><th>Кому</th><th></th></tr></thead><tbody>${sp.map((h, i) => `<tr data-i="${i}"><td><input type="date" class="inp" data-h="from" value="${h.from}"></td><td><input type="date" class="inp" data-h="to" value="${h.to}"></td><td><select class="inp" data-h="kind"><option value="work" ${h.kind === 'work' ? 'selected' : ''}>рабочий день (хотя обычно выходной)</option><option value="short" ${h.kind === 'short' ? 'selected' : ''}>сокращённый день</option></select></td><td>${h.kind === 'short' ? `<input type="number" class="inp num" min="1" max="8" data-h="maxPairs" value="${h.maxPairs || 2}">` : '<span class="muted">—</span>'}</td><td><input class="inp" data-h="name" value="${esc(h.name || '')}" placeholder="отработка"></td><td>${scopeSel(h.scope, 'data-h="scope"')}</td><td><button class="btn sm ghost" data-act="st-spdel" data-i="${i}" title="Удалить">✕</button></td></tr>`).join('') || '<tr><td colspan="7" class="muted">Нет</td></tr>'}</tbody></table>`, '<button class="btn sm" data-act="st-spadd" data-v="work">+ рабочий день</button><button class="btn sm" data-act="st-spadd" data-v="short">+ сокращённый</button>')
      + card('Учебный год по курсам', `<table class="tlist ed"><thead><tr><th>Курс</th><th>Начало</th><th>Конец</th></tr></thead><tbody>${Object.entries(COURSE_NAMES).map(([k, n]) => `<tr><td>${n}</td><td><input type="date" class="inp" data-ey="${k}.start" value="${full((ey[k] || {}).start)}"></td><td><input type="date" class="inp" data-ey="${k}.end" value="${full((ey[k] || {}).end)}"></td></tr>`).join('')}</tbody></table><p class="hint">Пусто — даты из Kundoluk, а если их нет — 1 сентября – 30 июня. От конца года зависит, сколько пар ставить каждую неделю.</p>`);
  }
  function sectPairs() {
    const s = S.settings;
    return card('Сколько пар в день у группы', `${num('minPairsPerDay', 'Не меньше', 'Меньше — только если по нагрузке больше ставить нечего', 1, 8, 'пар')}${num('maxPairsPerDay', 'Не больше', 'Для всех групп; у группы, дня недели и сокращённого дня можно задать своё', 1, 8, 'пар')}
        ${chk('strictDay', 'Окна и лишние пары — ошибка', 'Такое расписание нельзя опубликовать без отдельного подтверждения. Выключено — только предупреждение', true)}
        ${chk('topUpDays', 'Добирать неделю до полных дней', `Если пар выходит неудобное число (5 не делится на дни по ${s.minPairsPerDay}–${s.maxPairsPerDay}), одна-две пары берутся вперёд, следующая неделя станет легче`, true)}
        ${sel('dayShape', 'Как делить пары по дням', '', [['even', 'ровно — больше учебных дней, но короче'], ['dense', 'плотно — меньше учебных дней, но длиннее']])}
        ${num('maxSamePerDay', 'Одинаковых предметов в день, не больше', '', 1, 8, 'пар')}`)
      + card('Преподаватели', num('defaultMaxPerDay', 'Пар в день у преподавателя, не больше', 'Своё число — в карточке преподавателя', 1, 10, 'пар') + chk('teacherCompact', 'Не вызывать ради одной пары', 'Программа собирает занятия преподавателя в меньшее число дней, когда это не создаёт окон у групп', true))
      + card('Пара', `${num('hoursPerPair', 'Академических часов в паре', '', 1, 4, 'ч')}${num('lessonMinutes', 'Длительность пары', 'Нужна, только если у группы не заданы звонки', 20, 240, 'мин')}`)
      + `<p class="hint">Время пар берётся из звонков: Справочники → Группы → <a href="#" data-act="goto-grp" data-v="shifts">Смены и звонки</a>.</p>`;
  }
  function sectPrac() {
    const t = S.settings.trainingDefault || { days: [], perWeek: null };
    const cs = Object.entries(COURSE_NAMES), hrs = (key, k) => `<input class="inp num" type="number" min="1" max="12" data-set="${key}.${k}" value="${esc(get(key + '.' + k) ?? '')}"> <span class="muted">ч</span>`;
    const dg = S.dir.groups.filter((g) => !g.inactive && dualPeriods(g).length);
    const loadRows = (S.load && S.load.rows) || null;
    if (dg.length && !loadRows && !S._ldDual) { S._ldDual = true; api.loadReport(S.weekId).then((x) => { S.load = x; if (S.tab === 'settings') render(); }).catch(() => {}).finally(() => { S._ldDual = false; }); }
    return card('Сколько часов в одном дне', `<table class="tlist ed hrs"><thead><tr><th></th>${cs.map(([, n]) => `<th>${n}</th>`).join('')}</tr></thead><tbody><tr><td><b>День П/О</b><div class="hint">производственное обучение в лицее</div></td>${cs.map(([k]) => `<td>${hrs('dayHoursByCourse', k)}</td>`).join('')}</tr><tr><td><b>День П/П</b><div class="hint">практика и дуальный день на предприятии</div></td>${cs.map(([k]) => `<td>${hrs('practiceHoursByCourse', k)}</td>`).join('')}</tr></tbody></table><p class="hint">Важнее — то, что задано у периода П/П, потом у группы (карточка), потом «Правила групп».</p>`)
      + card('Дуальное обучение', `<p style="margin-top:0">${dg.length ? `Дуальных групп: <b>${dg.length}</b> — ${dg.map((g) => esc(g.code)).join(', ')}.` : 'Дуальных групп пока нет.'} В дуальный период группа часть дней на предприятии: там читают спецпредметы, П/О и П/П. В лицей приходит на общие предметы.</p>${dg.length ? (loadRows ? renderDualSubjects(dualSubjectList(loadRows.filter((r) => dg.some((g) => g.id === r.groupId)), S.settings)) + '<p class="hint">Нажмите на предмет, чтобы перенести его.</p>' : '<span class="spinner"></span>') : ''}<button class="btn primary" data-act="pl-goto" data-v="po">${dg.length ? 'Изменить сроки и дни' : 'Задать дуальное обучение'}</button>`)
      + card('План П/О для всех групп', `${field('Дни, в которые можно ставить П/О', days('trainingDefault.days', t.days), 'Ничего не отмечено — в любые учебные дни')}${field('Дней П/О в неделю', `<select class="inp" data-act="st-pon"><option value="">сколько нужно по часам</option>${[1, 2, 3, 4, 5, 6].map((n) => `<option ${t.perWeek === n ? 'selected' : ''}>${n}</option>`).join('')}</select>`, 'Лучше оставить «по часам» — тогда план закончится вовремя')}<p class="hint">У отдельных групп и на отдельные периоды — «План на год → Настройка групп». План группы важнее общего.</p>`)
      + card('График П/П', '<p style="margin-top:0">П/П ставится целыми днями по графику: Пн–Чт, Пн–Пт, Пн–Сб или в свои дни. График можно посчитать по часам нагрузки или закрасить мышью.</p><button class="btn primary" data-act="pl-goto" data-v="po">Посчитать по часам</button> <button class="btn" data-act="pl-goto" data-v="graph">Закрасить на графике года</button> <button class="btn" data-act="goto-grp" data-v="graph">Коды недель Kundoluk</button>');
  }
  const sectHours = () => card('План года', `${num('reserveWeeks', 'Закончить план раньше на', 'Запас на пропуски и праздники в конце года', 0, 12, 'нед.')}${num('maxMissHours', 'Можно не провести без замены', 'На один предмет; дальше программа требует замену', 0, 200, 'ч')}${(S.settings.holidays || []).length ? '' : num('holidayWeeks', 'Каникул в году, если даты не заданы', '', 0, 20, 'нед.')}`)
    + card('Откуда берутся прочитанные часы', '<p style="margin-top:0">Архив (как занятия прошли на самом деле) → введённое вручную или зафиксированное → опубликованные недели. Если ничего нет — по плану, по доле прошедших учебных дней.</p><button class="btn" data-act="tab" data-v="archive">Архив</button> <button class="btn" data-act="goto-load" data-v="rows">Ввести вручную</button> <button class="btn primary" data-act="pl-goto" data-v="sim">Проверить, успеем ли</button>');
  const sectRooms = () => card('Кабинеты', chk('strictRooms', 'Два занятия в одном кабинете — ошибка', 'Выключено — предупреждение, публикации не мешает. Спортзал и актовый зал не проверяются'))
    + card('Правила предметов и групп', '<p style="margin-top:0">«Физкультура — в спортзал и не 1-й парой», «1 курс — 2 смена» и подобное.</p><button class="btn" data-act="goto-dir" data-dir="subjects">Предметы и кабинеты</button> <button class="btn" data-act="goto-grp" data-v="rules">Правила групп</button>');
  function sectAuto() {
    const r = S.settings.autopilotResult;
    return card('Готовить следующую неделю самостоятельно', `${chk('autopilot.enabled', 'Автопилот включён', 'Берёт прошлую неделю, ставит П/П и каникулы по графику, добавляет недостающее по нагрузке. Непустой черновик не трогает')}
      ${sel('autopilot.weekday', 'В какой день', '', DAYS.map((d, i) => [i, d]))}${num('autopilot.hour', 'После какого часа', '', 0, 23, ':00')}
      ${sel('autopilot.basis', 'За основу', '', [['prev', 'прошлая неделя — меняется только нужное'], ['empty', 'с нуля по нагрузке']])}
      ${chk('autopilot.autoPublish', 'Публиковать сразу, если нет ошибок', 'Преподаватели увидят расписание без вашей проверки')}
      ${r ? `<div class="note">Последний раз: ${esc(weekLabel(r.weekId))} — ${r.skipped ? esc(r.skipped) : `${r.lessons} занятий, ошибок ${r.errors}${r.unplaced ? `, не поместилось ${r.unplaced}` : ''}${r.published ? ', опубликовано' : ''}`}</div>` : ''}`)
      + card('Сделать сейчас', '<button class="btn primary" data-act="prep-next">Подготовить следующую неделю</button> <button class="btn" data-act="multi-open">Составить несколько недель…</button>');
  }
  const sectPrint = () => card('Шапка и подпись в Excel', `${txt('schoolName', 'Название')}${txt('approve', 'Гриф «Утверждаю»')}${txt('director', 'Строка директора')}${txt('signature', 'Подпись внизу листа')}`);
  function sectData() {
    return (ctx.renderBackups() ? card('Ежедневные копии', ctx.renderBackups()) : '') + card('Копия в файл', `<button class="btn" data-act="backup">⬇ Скачать копию</button> <label class="btn">⬆ Восстановить из файла<input type="file" accept=".json" id="restoreFile" hidden></label><p class="hint">Хранилище: ${S.boot.storage === 'mongo' ? 'MongoDB' : S.boot.storage === 'browser' ? 'этот браузер (демо)' : 'файлы на сервере'}. Перед большими изменениями скачайте копию.</p>`)
      + card(`Черновик ${esc(weekLabel(S.weekId))}`, `<button class="btn danger" data-act="clear-draft">Очистить (кроме 🔒)</button> ${S.week.published ? '<button class="btn" data-act="reset-pub">Вернуть к опубликованной</button>' : ''}`)
      + ctx.renderPl3Card()
      + card('Новый учебный год', ctx.renderYear())
      + `<div style="height:14px"></div>` + card('Журнал изменений', S.journal ? (S.journal.length ? `<div class="journal">${S.journal.slice(0, 120).map((j) => `<div><span class="muted">${new Date(j.at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span> ${j.weekId ? `<span class="badge">${esc(weekLabel(j.weekId))}</span> ` : ''}${esc(j.text)}</div>`).join('')}</div>` : '<p class="hint" style="margin:0">Пока пусто.</p>') : '<span class="spinner"></span>', '<button class="btn sm" data-act="journal-load">⟳ Обновить</button>');
  }

  function renderSettings() {
    const k = S.setTab || (S.setTab = 'week');
    if (k === 'start' && !S.setup) api.setup(S.weekId).then((x) => { S.setup = x; if (S.tab === 'settings') render(); }).catch(() => {});
    if (k === 'data' && !S.journal) api.journal().then((x) => { S.journal = x; if (S.tab === 'settings') render(); }).catch(() => { S.journal = []; });
    const body = { start: () => ctx.renderSetup(), week: sectWeek, pairs: sectPairs, prac: sectPrac, hours: sectHours, rooms: sectRooms, access: () => ctx.renderAccess(), auto: sectAuto, print: sectPrint, data: sectData }[k];
    return `<div class="setwrap"><nav class="setnav">${SECT.map(([v, n]) => `<button class="${k === v ? 'on' : ''}" data-act="st-tab" data-v="${v}">${n}</button>`).join('')}<div class="hint" id="set-state">${S.setSaved ? '✓ Сохранено' : 'Изменения сохраняются сразу'}</div></nav><div class="setbody">${body()}</div></div>`;
  }

  // сохранить и перерисовать, не сбивая поле, в котором сейчас курсор
  async function save(patch) {
    const f = document.activeElement, id = f && (f.dataset.set ? `[data-set="${f.dataset.set}"]` : f.dataset.maxday ? `[data-maxday="${f.dataset.maxday}"]` : null);
    try { S.settings = await api.saveSettings(patch); if (S.dir.groups.some((g) => g.ppAuto)) await refreshDir(); S.setSaved = true; S.stale = true; ctx.onSaved(); } catch (e) { S.setSaved = false; toast(e.message || String(e), 'err'); }
    render();
    if (id && $(id)) $(id).focus();
  }
  const readRows = (box) => $$(`${box} tbody tr[data-i]`).map((tr) => { const src = (box === '#st-hol' ? S.settings.holidays : S.settings.specialDays)[+tr.dataset.i] || {}; const o = { ...src }; for (const el of $$('[data-h]', tr)) o[el.dataset.h] = el.type === 'checkbox' ? el.checked : el.dataset.h === 'maxPairs' ? +el.value : el.value; if (o.kind === 'short' && !o.maxPairs) o.maxPairs = 2; return o; });

  async function onAct(a, el) {
    const s = S.settings, v = el.dataset.v, i = +el.dataset.i;
    const nid = () => 'D' + Date.now().toString(36);
    switch (a) {
      case 'st-tab': S.setTab = v; S.setSaved = false; if (v === 'start') S.setup = null; if (v === 'data') { S.journal = null; S.backups = null; } if (v === 'access') S.access = null; render(); return true;
      case 'st-wdclear': { const by = { ...(s.workDaysByCourse || {}) }; delete by[el.dataset.k]; await save({ workDaysByCourse: by }); return true; }
      case 'st-holadd': await save({ holidays: [...(s.holidays || []), { from: S.weekId, to: addDays(S.weekId, 5), name: '' }] }); return true;
      case 'st-holfix': await save({ holidays: [...(s.holidays || []), { from: el.dataset.d, to: el.dataset.d, name: el.dataset.n }] }); return true;
      case 'st-holdel': await save({ holidays: (s.holidays || []).filter((_, x) => x !== i) }); return true;
      case 'st-spadd': { const d = addDays(S.weekId, v === 'work' ? 5 : 4); await save({ specialDays: [...(s.specialDays || []), { id: nid(), from: d, to: d, kind: v, name: '', ...(v === 'short' ? { maxPairs: 2 } : {}) }] }); return true; }
      case 'st-spdel': await save({ specialDays: (s.specialDays || []).filter((_, x) => x !== i) }); return true;
      default: return false;
    }
  }
  async function onChange(el) {
    const s = S.settings;
    if (el.dataset.set) {
      const val = el.type === 'checkbox' ? el.checked : el.value, [k, sub] = el.dataset.set.split('.');
      if (el.type === 'number' && val === '') { toast('Введите число — оставили прежнее значение', 'err'); render(); return true; }
      const v = el.type === 'number' || k === 'autopilot' && sub === 'weekday' ? +val : val;
      await save({ [k]: sub ? { ...(s[k] || {}), [sub]: v } : v }); return true;
    }
    if (el.dataset.maxday) { await save({ maxPairsByDay: $$('[data-maxday]').map((x) => +x.value || 0) }); return true; }
    if (el.dataset.ey) { const [k, w] = el.dataset.ey.split('.'); const ey = { ...(s.eduYear || {}) }; ey[k] = { ...(ey[k] || {}), [w]: el.value ? el.value.slice(5) : null }; await save({ eduYear: ey }); return true; }
    if (el.dataset.act === 'st-pon') { await save({ trainingDefault: { ...(s.trainingDefault || { days: [] }), perWeek: el.value === '' ? null : +el.value } }); return true; }
    const box = el.closest && el.closest('[data-days]');
    if (box) {
      const [k, sub] = box.dataset.days.split('.'), list = $$('input:checked', box).map((x) => +x.value);
      if (k === 'trainingDefault') { await save({ trainingDefault: { ...(s.trainingDefault || { perWeek: null }), days: list } }); return true; }
      if (!list.length) { toast('Нужен хотя бы один учебный день', 'err'); render(); return true; }
      await save(sub ? { [k]: { ...(s[k] || {}), [sub]: list } } : { [k]: list }); return true;
    }
    if (el.dataset.h && el.closest('#st-hol, #st-sp')) {
      const tr = el.closest('tr'), from = $('[data-h=from]', tr), to = $('[data-h=to]', tr);
      if (!from.value) { toast('Укажите дату начала', 'err'); render(); return true; }
      if (el === from && to.value < from.value) to.value = from.value;
      const hol = !!el.closest('#st-hol');
      await save(hol ? { holidays: readRows('#st-hol') } : { specialDays: readRows('#st-sp') }); return true;
    }
    return false;
  }
  return { renderSettings, onAct, onChange };
}
