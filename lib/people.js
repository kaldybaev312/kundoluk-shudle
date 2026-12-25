// Люди вокруг расписания: заявки преподавателей на замену, страницы руководства, мастера и ученика.
// Методы подключаются к ScheduleService (см. конец service.js) — здесь this — это сервис.
//   requests.items = [{ id, teacherId, at, date, weekId, day, lessons:[{id,start,end,allDay,groupId,group,subject}], reason, comment,
//                       proposeTeacherId, status:'new'|'accepted'|'declined'|'withdrawn', decidedAt, note, result }]
// Заявка сама расписание не меняет: решение принимает завуч.
import { uid, deepClone, addDays, toMin, weekLabel, dayDate, localNow } from './util.js';
import { groupSpan } from './bells.js';
import { lessonState } from './lesson.js';
import { lessonHours } from './needs.js';
import { parseTeacher } from './names.js';

export const REASONS = ['болезнь', 'командировка', 'семейные обстоятельства', 'курсы или совещание', 'другое'];
const bad = (text, status = 400) => Object.assign(new Error(text), { status });
const shorts = (ids, tm) => (ids || []).map((i) => (tm.get(i) || {}).short).filter(Boolean);
const okDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const dmy = (d) => `${d.slice(8)}.${d.slice(5, 7)}`;
const weekOf = (date) => localNow(Date.parse(date + 'T00:00:00Z')).weekId;

export const People = {
  async _requests() { return (await this.store.get('requests')) || { items: [] }; },
  // начало занятия в минутах от полуночи (П/О — начало первой пары группы)
  _startOf(l, g) { return l.allDay ? groupSpan(g || {}).s : toMin(l.start); },

  // Урок для просмотра: без причин отсутствия и служебных полей
  _viewLesson(l, { gm, tm, weekId }) {
    const g = gm.get(l.groupId) || {}, st = lessonState(l), sp = l.allDay ? groupSpan(g) : null;
    return { id: l.id, day: l.day, date: dayDate(weekId, l.day), start: sp ? sp.start : l.start, end: sp ? sp.end : l.end, allDay: !!l.allDay, kind: l.kind, dual: !!l.dual, group: g.code || '?', groupId: l.groupId, subject: l.subject, subjectFull: l.subjectFull || l.subject, subgroup: l.subgroup || 0,
      teachers: shorts(l.teacherIds, tm), room: l.room || '', state: st, was: st === 'substitute' || st === 'subjectSwap' ? shorts(l.substituteFor, tm) : [], wasSubject: l.substituteSubject ? l.substituteSubject.subject : '' };
  },
  async _viewCtx() { const dir = await this.dir(); return { dir, gm: new Map(dir.groups.map((g) => [g.id, g])), tm: new Map(dir.teachers.map((t) => [t.id, t])) }; },
  _byTime(a, b) { return a.day - b.day || String(a.start).localeCompare(String(b.start)) || a.subgroup - b.subgroup; },

  // Неделя группы — ученику и мастеру
  async groupWeek(groupId, weekId) {
    weekId = okDate(weekId) ? weekOf(weekId) : localNow().weekId;
    const c = await this._viewCtx(), g = c.gm.get(groupId); if (!g || g.inactive) throw bad('Группа не найдена', 404);
    const pub = await this._published(weekId);
    return { weekId, label: weekLabel(weekId), today: localNow().date, group: { id: g.id, code: g.code, name: g.name || g.program || '', room: g.homeRoom || '' }, published: !!pub, publishedAt: pub ? pub.publishedAt : null,
      lessons: (pub ? pub.lessons : []).filter((l) => l.groupId === groupId).map((l) => this._viewLesson(l, { ...c, weekId })).sort(this._byTime) };
  },

  // ---------- страница преподавателя ----------
  // Группы, где преподаватель — мастер (ведёт П/О) или куратор
  _masterGroups(dir, load, t) {
    const po = new Set(load.filter((r) => r.kind === 'training' && (r.teacherIds || []).includes(t.id)).map((r) => r.groupId));
    const isCur = (g) => { const p = g.curator && parseTeacher(g.curator); return !!p && p.key === (t.key || (parseTeacher(t.full || t.short) || {}).key); };
    return dir.groups.filter((g) => !g.inactive && (po.has(g.id) || isCur(g))).map((g) => ({ id: g.id, code: g.code })).sort((a, b) => a.code.localeCompare(b.code, 'ru', { numeric: true }));
  },
  async teacherHome(token, now = Date.now()) {
    const { d, t } = await this._surveyTeacher(token), rq = await this._requests(), today = localNow(now).date;
    return { teacher: t.short, reasons: REASONS, groups: this._masterGroups(d, await this.loadRows(), t), today,
      requests: rq.items.filter((x) => x.teacherId === t.id && (x.status === 'new' || x.date >= addDays(today, -30))).sort((a, b) => b.date.localeCompare(a.date)).map((x) => this._viewRequest(x, d)) };
  },
  async teacherGroupWeek(token, groupId, weekId) {
    const { d, t } = await this._surveyTeacher(token);
    if (!this._masterGroups(d, await this.loadRows(), t).some((g) => g.id === groupId)) throw bad('Это не ваша группа', 403);
    return this.groupWeek(groupId, weekId);
  },

  // ---------- заявки ----------
  _viewRequest(x, d) {
    const tm = new Map(d.teachers.map((t) => [t.id, t]));
    return { ...x, teacher: (tm.get(x.teacherId) || {}).short || '?', propose: x.proposeTeacherId ? (tm.get(x.proposeTeacherId) || {}).short || '' : '', weekLabel: weekLabel(x.weekId),
      result: (x.result || []).map((r) => ({ ...r, teacher: r.teacherId ? (tm.get(r.teacherId) || {}).short || '' : '' })) };
  },
  // Свободные преподаватели на эти занятия — чтобы предложить замену
  async requestCandidates(token, date, lessonIds = []) {
    const { d, t } = await this._surveyTeacher(token); if (!okDate(date)) throw bad('Укажите дату');
    const pub = await this._published(weekOf(date)); const [settings, load] = [await this.settings(), await this.loadRows()];
    const ls = (pub ? pub.lessons : []).filter((l) => lessonIds.includes(l.id) && (l.teacherIds || []).includes(t.id)); if (!ls.length) return [];
    const dx = await this._dirFor(weekOf(date), d), cnt = await this._subCounts(weekOf(date)), lists = ls.map((l) => this._subsFor(l, pub.lessons, dx, settings, load, [t.id], cnt));
    return lists[0].filter((c) => lists.every((xs) => xs.some((y) => y.teacherId === c.teacherId))).slice(0, 12).map((c) => ({ teacherId: c.teacherId, short: c.short, why: c.reasons[0] || '' }));
  },
  // Преподаватель сообщает заранее: конкретные занятия или весь день. Начавшееся занятие заявить нельзя
  async requestCreate(token, { date, lessonIds = [], reason, comment = '', proposeTeacherId = null } = {}, now = Date.now()) {
    const { d, t } = await this._surveyTeacher(token), n = localNow(now);
    if (!okDate(date)) throw bad('Укажите дату');
    if (date < n.date) throw bad('Этот день уже прошёл');
    if (date > addDays(n.date, 120)) throw bad('Слишком далёкая дата: можно не дальше чем на 4 месяца вперёд');
    if (!REASONS.includes(reason)) throw bad('Выберите причину');
    const weekId = weekOf(date), day = localNow(Date.parse(date + 'T00:00:00Z')).dow; if (day > 5) throw bad('В воскресенье занятий нет');
    const pub = await this._published(weekId), gm = new Map(d.groups.map((g) => [g.id, g]));
    const mine = (pub ? pub.lessons : []).filter((l) => l.day === day && l.kind !== 'practice' && !l.cancelled && (l.teacherIds || []).includes(t.id));
    const ahead = mine.filter((l) => date > n.date || this._startOf(l, gm.get(l.groupId)) > n.min);
    if (mine.length && !ahead.length) throw bad('Занятия этого дня уже начались или прошли — позвоните завучу');
    const ids = new Set(lessonIds || []), pick = ids.size ? ahead.filter((l) => ids.has(l.id)) : ahead;
    if (ids.size && pick.length < ids.size) throw bad('Одно из занятий уже началось или изменилось — обновите страницу');
    if (pub && !mine.length) throw bad('В этот день у вас нет занятий');
    if (proposeTeacherId && (proposeTeacherId === t.id || !d.teachers.some((x) => x.id === proposeTeacherId))) proposeTeacherId = null;
    return this._with('requests', async () => {
      const rq = await this._requests(), open = rq.items.filter((x) => x.teacherId === t.id && x.status === 'new');
      if (open.length >= 15) throw bad('Слишком много заявок ждут ответа — дождитесь решения завуча');
      if (open.some((x) => x.date === date && (!x.lessons.length || !pick.length || x.lessons.some((l) => pick.some((p) => p.id === l.id))))) throw bad('Заявка на это время уже отправлена');
      const x = { id: uid('Q'), teacherId: t.id, at: new Date(+now).toISOString(), date, weekId, day, whole: !ids.size && pick.length === mine.length, reason, comment: String(comment || '').slice(0, 300).trim(), proposeTeacherId, status: 'new', // whole — не будет весь день: на такие дни программа занятия не ставит
        lessons: pick.map((l) => { const g = gm.get(l.groupId) || {}, sp = l.allDay ? groupSpan(g) : null; return { id: l.id, start: sp ? sp.start : l.start, end: sp ? sp.end : l.end, allDay: !!l.allDay, groupId: l.groupId, group: g.code || '?', subject: l.subject }; }).sort((a, b) => String(a.start).localeCompare(String(b.start))) };
      rq.items.unshift(x); if (rq.items.length > 1500) rq.items.length = 1500;
      await this.store.set('requests', rq);
      this._log('request', `Заявка на замену: ${t.short}, ${dmy(date)}${pick.length ? `, занятий ${pick.length}` : ', весь день'}`, weekId);
      return this._viewRequest(x, d);
    });
  },
  async _requestSet(id, fn) {
    return this._with('requests', async () => {
      const rq = await this._requests(), x = rq.items.find((y) => y.id === id); if (!x) throw bad('Заявка не найдена', 404);
      await fn(x); await this.store.set('requests', rq); return this._viewRequest(x, await this.dir());
    });
  },
  async requestWithdraw(token, id) {
    const { t } = await this._surveyTeacher(token);
    return this._requestSet(id, (x) => { if (x.teacherId !== t.id) throw bad('Заявка не найдена', 404); if (x.status !== 'new') throw bad('Завуч уже ответил на эту заявку'); x.status = 'withdrawn'; x.decidedAt = new Date().toISOString(); });
  },
  async requestList({ status = null, from = null, to = null } = {}) {
    const d = await this.dir();
    return (await this._requests()).items.filter((x) => (!status || x.status === status) && (!from || x.date >= from) && (!to || x.date <= to)).sort((a, b) => (a.status === 'new' ? 0 : 1) - (b.status === 'new' ? 0 : 1) || (a.status === 'new' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date))).map((x) => this._viewRequest(x, d));
  },
  // Варианты замен для заявки: те же, что в «Отсутствует преподаватель», сверху — кого предложил сам преподаватель
  async requestPlan(id) {
    const x = (await this._requests()).items.find((y) => y.id === id); if (!x) throw bad('Заявка не найдена', 404);
    const d = await this.dir(), w = await this._week(x.weekId), r = await this.absence(x.weekId, x.teacherId, [x.day]);
    const mine = (l) => !x.lessons.length || x.whole || x.lessons.some((q) => q.id === l.lessonId || (q.start === l.start && q.group === l.groupCode) || (q.allDay && l.allDay && q.group === l.groupCode));
    const lessons = r.lessons.filter(mine), [settings, load] = [await this.settings(), await this.loadRows()];
    if (x.proposeTeacherId) for (const l of lessons) {
      const src = w.draft.find((q) => q.id === l.lessonId), who = (d.teachers.find((t) => t.id === x.proposeTeacherId) || {}).short;
      if (l.options.some((o) => o.type === 'teacher' && o.teacherId === x.proposeTeacherId)) { l.best = l.options.findIndex((o) => o.type === 'teacher' && o.teacherId === x.proposeTeacherId); l.options[l.best].label += ' · предлагает сам преподаватель'; } else {
        const free = src && this._subsFor(src, w.draft, d, settings, load, [x.teacherId]).some((c) => c.teacherId === x.proposeTeacherId);
        l.options.unshift({ type: 'teacher', teacherId: x.proposeTeacherId, label: `${who} — предлагает сам преподаватель${free ? '' : ' (в это время занят)'}`, score: 0, disabled: !free }); l.best = free ? 0 : l.best + 1;
      }
    }
    return { request: this._viewRequest(x, d), lessons, maxMissHours: r.maxMissHours, published: !!(w.versions || []).length };
  },
  // Принять: поставить замены в черновик и (по желанию) сразу показать их всем — только эти занятия, без остальных правок черновика
  async requestAccept(id, { pairs = [], note = '', publish = true } = {}) {
    const x = (await this._requests()).items.find((y) => y.id === id); if (!x) throw bad('Заявка не найдена', 404);
    if (x.status !== 'new') throw bad('На эту заявку уже ответили');
    const r = pairs.length ? await this.applySubstitutes(x.weekId, pairs.map((p) => ({ ...p, reason: 'преподаватель отсутствует' }))) : { count: 0, cancelled: 0 };
    let version = null;
    if (publish && pairs.length) version = await this.publishLessons(x.weekId, pairs.map((p) => p.lessonId), 'Замены');
    const v = await this._requestSet(id, (y) => { Object.assign(y, { status: 'accepted', decidedAt: new Date().toISOString(), note: String(note).slice(0, 300), result: pairs.map((p) => ({ lessonId: p.lessonId, type: p.type || 'teacher', teacherId: p.teacherId || null })) }); });
    return { ...r, version, request: v };
  },
  async requestDecline(id, note = '') { return this._requestSet(id, (x) => { if (x.status !== 'new') throw bad('На эту заявку уже ответили'); Object.assign(x, { status: 'declined', decidedAt: new Date().toISOString(), note: String(note || '').slice(0, 300) }); }); },
  // Кого точно не будет на неделе: долгое отсутствие и принятые заявки «на весь день» → Map(teacherId → Set дней)
  async _absentDays(weekId) {
    const m = new Map();
    const off = (id, d) => { if (!m.has(id)) m.set(id, new Set()); m.get(id).add(d); };
    for (const x of (await this._away()).items) for (const d of this._awayDays(x, weekId)) off(x.teacherId, d); // больничный, отпуск — на срок
    for (const x of (await this._requests()).items) if (x.status === 'accepted' && x.whole && x.weekId === weekId) off(x.teacherId, x.day);
    return m;
  },
  // Справочник на эту неделю: отпросившиеся на весь день в этот день не приходят
  async _dirFor(weekId, dir = null) {
    const d = dir || await this.dir(), abs = await this._absentDays(weekId); if (!abs.size) return d;
    return { ...d, teachers: d.teachers.map((t) => (abs.has(t.id) ? { ...t, avail: [0, 1, 2, 3, 4, 5].map((i) => (abs.get(t.id).has(i) ? 'off' : (t.avail || [])[i] || null)) } : t)) };
  },
  // Новая версия недели = последняя опубликованная + только эти уроки из черновика
  async publishLessons(weekId, lessonIds, note = '') {
    return this._with('week:' + weekId, async () => {
      const w = await this._week(weekId), pub = await this._published(weekId, w); if (!pub) return null;
      const ids = new Set(lessonIds), lessons = deepClone(pub.lessons); let n = 0;
      for (const l of w.draft) {
        if (!ids.has(l.id)) continue;
        const i = lessons.findIndex((q) => q.id === l.id || (q.groupId === l.groupId && q.day === l.day && q.start === l.start && !!q.allDay === !!l.allDay && (q.subgroup || 0) === (l.subgroup || 0)));
        if (i >= 0) { lessons[i] = deepClone(l); n++; }
      }
      if (!n) return null;
      const version = w.versions[w.versions.length - 1].version + 1;
      await this.store.set(`ver:${weekId}:${version}`, { lessons });
      w.versions.push({ version, publishedAt: new Date().toISOString(), note, by: '', count: lessons.length, changes: { added: 0, removed: 0, changed: n } });
      await this._saveWeek(w);
      this._log('publish', `Опубликовано v${version} — ${note || 'замены'}: ${n} занятий`, weekId);
      return version;
    });
  },

  // ---------- руководство ----------
  // День лицея: группы по разделам и их занятия
  async dayOverview(date) {
    date = okDate(date) ? date : localNow().date;
    const weekId = weekOf(date), day = localNow(Date.parse(date + 'T00:00:00Z')).dow, c = await this._viewCtx(), pub = await this._published(weekId);
    const by = new Map(); for (const l of pub ? pub.lessons : []) if (l.day === day) { if (!by.has(l.groupId)) by.set(l.groupId, []); by.get(l.groupId).push(this._viewLesson(l, { ...c, weekId })); }
    const sec = new Map();
    for (const g of c.dir.groups.filter((x) => !x.inactive).sort((a, b) => (a.sectionOrder ?? 99) - (b.sectionOrder ?? 99) || a.code.localeCompare(b.code, 'ru', { numeric: true }))) { const k = g.section || 'Группы'; if (!sec.has(k)) sec.set(k, []); sec.get(k).push({ id: g.id, code: g.code, room: g.homeRoom || '', lessons: (by.get(g.id) || []).sort(this._byTime) }); }
    const all = [...by.values()].flat();
    return { date, day, weekId, label: weekLabel(weekId), today: localNow().date, published: !!pub, marked: !!(await this._days())[date], sections: [...sec].map(([name, groups]) => ({ name, groups })),
      counts: { lessons: all.filter((l) => l.kind !== 'practice').length, subs: all.filter((l) => l.state === 'substitute' || l.state === 'subjectSwap').length, cancelled: all.filter((l) => l.state === 'cancelled').length, practice: all.filter((l) => l.kind === 'practice').length } };
  },
  // Журнал замен за период: что заменили, кем, что не проведено; итоги по людям и заявки
  async subsJournal({ from, to } = {}) {
    const n = localNow(); from = okDate(from) ? from : addDays(n.date, -30); to = okDate(to) ? to : addDays(n.date, 14); if (to < from) throw bad('Конец периода раньше начала');
    const c = await this._viewCtx(), settings = await this.settings(), rows = [], absent = new Map(), subs = new Map();
    const inc = (m, id, h) => { const x = m.get(id) || { teacherId: id, short: (c.tm.get(id) || {}).short || '?', lessons: 0, hours: 0 }; x.lessons++; x.hours += h; m.set(id, x); };
    for (let wk = weekOf(from); wk <= to; wk = addDays(wk, 7)) {
      const pub = await this._published(wk); if (!pub) continue;
      for (const l of pub.lessons) {
        const st = lessonState(l), date = dayDate(wk, l.day); if (st === 'planned' || date < from || date > to) continue;
        const v = this._viewLesson(l, { ...c, weekId: wk }), h = lessonHours(l, settings, c.gm.get(l.groupId), date), who = st === 'cancelled' ? l.substituteFor || l.teacherIds || [] : l.substituteFor || [];
        rows.push({ ...v, hours: h, was: shorts(who, c.tm), now: st === 'cancelled' ? [] : v.teachers });
        for (const id of who) inc(absent, id, h); if (st !== 'cancelled') for (const id of l.teacherIds || []) inc(subs, id, h);
      }
    }
    const top = (m) => [...m.values()].sort((a, b) => b.hours - a.hours || a.short.localeCompare(b.short, 'ru'));
    return { from, to, rows: rows.sort((a, b) => b.date.localeCompare(a.date) || String(a.start).localeCompare(String(b.start))), absent: top(absent), subs: top(subs), requests: await this.requestList({ from, to }),
      total: { subs: rows.filter((r) => r.state !== 'cancelled').length, cancelled: rows.filter((r) => r.state === 'cancelled').length } };
  },
  // Выполнение плана коротко — для страницы руководства
  async planBrief(weekId) {
    const r = await this.planReport(okDate(weekId) ? weekOf(weekId) : localNow().weekId);
    return { weekId: r.weekId, label: weekLabel(r.weekId), sum: r.sum, estimated: r.groups.filter((g) => g.fact === 'plan').length,
      groups: r.groups.map((g) => ({ groupId: g.groupId, code: g.code, course: g.course, status: g.status, progress: g.progress, tips: g.tips.map((t) => t.text).slice(0, 2) })), teachers: r.teachers.map((t) => ({ short: t.short, over: t.over.length })) };
  },
};
