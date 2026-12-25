// Каждый день: долгое отсутствие преподавателя, «как прошёл день», счёт замен; раз в год — новый учебный год.
//   away.items = [{ id, teacherId, from, to, reason, at }]
//   days = { '2027-01-12': { at, cancelled, subs } } — дни, которые завуч отметил
import { uid, deepClone, addDays, weekLabel, localNow, clean } from './util.js';
import { lessonState, restoreOriginal } from './lesson.js';
import { groupCourse } from './calendar.js';
import { REASONS } from './people.js';

const bad = (text, status = 400) => Object.assign(new Error(text), { status });
const okDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const dmy = (d) => `${d.slice(8)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
const at = (date) => localNow(Date.parse(date + 'T00:00:00Z'));
const AWAY = 'преподаватель отсутствует';

export const Daily = {
  // ---------- долгое отсутствие: больничный, отпуск, командировка ----------
  async _away() { return (await this.store.get('away')) || { items: [] }; },
  async awayList() {
    const d = await this.dir(), tm = new Map(d.teachers.map((t) => [t.id, t.short])), n = localNow().date;
    return (await this._away()).items.map((x) => ({ ...x, teacher: tm.get(x.teacherId) || '?', state: x.to < n ? 'past' : x.from > n ? 'next' : 'now' })).sort((a, b) => (a.state === 'past') - (b.state === 'past') || a.from.localeCompare(b.from));
  },
  async awaySave({ id = null, teacherId, from, to, reason = REASONS[0] } = {}) {
    const d = await this.dir(), t = d.teachers.find((x) => x.id === teacherId); if (!t) throw bad('Выберите преподавателя');
    if (!okDate(from) || !okDate(to)) throw bad('Укажите обе даты'); if (to < from) throw bad('Последний день раньше первого'); if (to > addDays(from, 366)) throw bad('Больше года — проверьте даты');
    if (!REASONS.includes(reason)) reason = 'другое';
    const x = await this._with('away', async () => {
      const a = await this._away(); if (a.items.some((y) => y.id !== id && y.teacherId === teacherId && y.from <= to && y.to >= from)) throw bad('На эти дни отсутствие уже записано');
      let y = a.items.find((q) => q.id === id); if (!y) { y = { id: uid('W'), at: new Date().toISOString() }; a.items.push(y); }
      Object.assign(y, { teacherId, from, to, reason }); await this.store.set('away', a); return y;
    });
    this._log('week', `Отсутствует ${t.short}: ${dmy(from)} – ${dmy(to)}`); return x;
  },
  _awayDays(x, weekId) { return [0, 1, 2, 3, 4, 5].filter((i) => { const d = addDays(weekId, i); return d >= x.from && d <= x.to; }); },
  // Занятия, которые он должен вести в эти дни, по неделям — с вариантами замен. Прошедшие дни не трогаем
  async awayPlan(id) {
    const x = (await this._away()).items.find((y) => y.id === id); if (!x) throw bad('Запись не найдена', 404);
    const today = localNow().date, weeks = [], t = (await this.dir()).teachers.find((y) => y.id === x.teacherId) || {};
    for (const wk of await this.weeks()) {
      const days = this._awayDays(x, wk).filter((i) => addDays(wk, i) >= today); if (!days.length) continue;
      const w = await this._week(wk), mine = new Set(w.draft.filter((l) => (l.teacherIds || []).includes(x.teacherId)).map((l) => l.id)); if (!mine.size) continue;
      const r = await this.absence(wk, x.teacherId, days), lessons = r.lessons.filter((l) => mine.has(l.lessonId)).map((l) => ({ ...l, date: addDays(wk, l.day) }));
      if (lessons.length) weeks.push({ weekId: wk, label: weekLabel(wk), published: !!(w.versions || []).length, lessons });
    }
    return { away: { ...x, teacher: t.short || '?' }, weeks };
  },
  async awayApply(id, { weeks = [], publish = true } = {}) {
    if (!(await this._away()).items.some((y) => y.id === id)) throw bad('Запись не найдена', 404);
    const out = { count: 0, cancelled: 0, published: [] };
    for (const w of weeks) if ((w.pairs || []).length) {
      const r = await this.applySubstitutes(w.weekId, w.pairs.map((p) => ({ ...p, reason: AWAY }))); out.count += r.count; out.cancelled += r.cancelled;
      if (publish && await this.publishLessons(w.weekId, w.pairs.map((p) => p.lessonId), 'Замены')) out.published.push(w.weekId);
    }
    return out;
  },
  // Вышел раньше (to — последний день отсутствия) или запись ошибочная (to = null): его будущие занятия возвращаются ему
  async awayEnd(id, to = null, { publish = true } = {}) {
    const x = (await this._away()).items.find((y) => y.id === id); if (!x) throw bad('Запись не найдена', 404);
    const keep = okDate(to) && to >= x.from; if (keep && to > x.to) throw bad('Продлить можно в самой записи: измените последний день');
    const since = [keep ? addDays(to, 1) : x.from, localNow().date].sort()[1]; let back = 0;
    for (const wk of await this.weeks()) {
      const days = this._awayDays({ from: since, to: x.to }, wk); if (!days.length) continue; const ids = [];
      const his = (l) => days.includes(l.day) && ((l.substituteFor || []).includes(x.teacherId) || (l.cancelled && l.cancelled.reason === AWAY && (l.teacherIds || []).includes(x.teacherId)));
      if (!(await this._week(wk)).draft.some(his)) continue;
      await this._mutate(wk, 'Преподаватель вышел', (w) => { w.draft = w.draft.map((l) => { if (!his(l)) return l; ids.push(l.id); const o = restoreOriginal(l); delete o.cancelled; return o; }); return {}; });
      back += ids.length; if (publish) await this.publishLessons(wk, ids, 'Преподаватель вышел');
    }
    await this._with('away', async () => { const a = await this._away(); if (keep) a.items.find((y) => y.id === id).to = to; else a.items = a.items.filter((y) => y.id !== id); await this.store.set('away', a); });
    return { back };
  },

  // ---------- сколько раз преподаватель уже заменял (28 дней до этой недели и она сама) ----------
  async _subCounts(weekId) {
    const m = new Map();
    for (let i = 0; i <= 4; i++) {
      const wk = addDays(weekId, -7 * i), pub = i ? await this._published(wk) : null, ls = i ? (pub ? pub.lessons : []) : (await this._week(wk)).draft;
      for (const l of ls) if (['substitute', 'subjectSwap'].includes(lessonState(l))) for (const t of l.teacherIds || []) m.set(t, (m.get(t) || 0) + 1);
    }
    return m;
  },

  // ---------- как прошёл день ----------
  async _days() { return (await this.store.get('days')) || {}; },
  // дни с опубликованными занятиями за две недели, которые ещё не отмечены (сегодня — после 18:00)
  async unmarkedDays(now = Date.now()) {
    const n = localNow(now), marks = await this._days(), out = [];
    for (let i = 14; i >= 0; i--) {
      const d = addDays(n.date, -i), x = at(d); if (x.dow > 5 || marks[d] || (!i && n.min < 18 * 60)) continue;
      const pub = await this._published(x.weekId); if (pub && pub.lessons.some((l) => l.day === x.dow && l.kind !== 'practice')) out.push(d);
    }
    return out;
  },
  async dayReport(date, now = Date.now()) {
    const n = localNow(now); date = okDate(date) ? date : (await this.unmarkedDays(now))[0] || n.date; if (date > n.date) throw bad('Этот день ещё не наступил');
    const x = at(date), c = await this._viewCtx(), pub = await this._published(x.weekId), marks = await this._days();
    const lessons = (pub ? pub.lessons : []).filter((l) => l.day === x.dow && l.kind !== 'practice').map((l) => ({ ...this._viewLesson(l, { ...c, weekId: x.weekId }), teacherId: (l.teacherIds || [])[0] || null, reason: l.cancelled ? l.cancelled.reason || '' : '' }));
    return { date, day: x.dow, weekId: x.weekId, today: n.date, published: !!pub, mark: marks[date] || null, unmarked: await this.unmarkedDays(now),
      lessons: lessons.sort((a, b) => a.group.localeCompare(b.group, 'ru', { numeric: true }) || this._byTime(a, b)) };
  },
  // changes: [{ id, type:'cancel'|'teacher'|'ok', reason, teacherId }] — только исключения; остальное прошло по расписанию
  async dayMark(date, { changes = [] } = {}, now = Date.now()) {
    if (!okDate(date) || date > localNow(now).date) throw bad('Отметить можно сегодняшний или прошедший день');
    const x = at(date), by = new Map((changes || []).map((c) => [c.id, c])), tids = new Set((await this.dir()).teachers.map((t) => t.id));
    const fix = (l) => {
      const c = l.day === x.dow && by.get(l.id); if (!c) return l;
      if (c.type === 'cancel') return { ...l, cancelled: { reason: clean(c.reason || 'не проведён').slice(0, 100), at: new Date().toISOString() } };
      if (c.type === 'ok') { const o = restoreOriginal(l); delete o.cancelled; return o; }
      if (c.type !== 'teacher' || !tids.has(c.teacherId)) return l;
      const o = { ...l, substituteFor: l.substituteFor || [...(l.teacherIds || [])], teacherIds: [c.teacherId] }; delete o.cancelled; return o;
    };
    const n = await this._with('week:' + x.weekId, async () => {
      const w = await this._week(x.weekId), pub = await this._published(x.weekId, w); if (!pub) throw bad('Расписание этого дня не опубликовано — отмечать нечего');
      if (!by.size) return 0;
      let k = 0; const lessons = deepClone(pub.lessons).map((l) => { const q = fix(l); if (q !== l) k++; return q; }); if (!k) return 0;
      this._snapshot(w, 'Как прошёл день'); w.draft = w.draft.map(fix);
      const version = w.versions[w.versions.length - 1].version + 1; await this.store.set(`ver:${x.weekId}:${version}`, { lessons });
      w.versions.push({ version, publishedAt: new Date().toISOString(), note: `Как прошёл день ${dmy(date)}`, by: '', count: lessons.length, changes: { added: 0, removed: 0, changed: k } });
      await this._saveWeek(w); return k;
    });
    await this._with('days', async () => { const m = await this._days(); m[date] = { at: new Date().toISOString(), changed: ((m[date] || {}).changed || 0) + n }; await this.store.set('days', m); });
    this._log('week', `День ${dmy(date)} отмечен${n ? `: изменено занятий ${n}` : ': всё по расписанию'}`, x.weekId);
    return { date, changed: n, unmarked: await this.unmarkedDays(now) };
  },

  // ---------- кабинеты групп из расписания лицея (Excel) ----------
  async roomsFromSheets(sheets) {
    const d = await this.dir(), p = await this.previewImport(sheets), gid = new Map(p.groups.map((g) => [g.key, (g.match || {}).id])), out = new Map(), unknown = [];
    for (const s of sheets) for (const g of s.groups || []) {
      if (!g.homeRoom) continue; const x = d.groups.find((q) => q.id === gid.get(g.key));
      if (!x) { if (!unknown.some((u) => u.code === g.code)) unknown.push({ code: g.code, room: g.homeRoom }); } else if (!out.has(x.id)) out.set(x.id, { groupId: x.id, code: x.code, room: g.homeRoom, now: x.homeRoom || '' });
    }
    return { items: [...out.values()], unknown };
  },

  // ---------- новый учебный год ----------
  // Кто выпускается: 2 курс и 10-месячные. Остальные переходят на следующий курс. Старые данные остаются в архиве и в копии «учебный год»
  async yearPreview(now = Date.now()) {
    const n = localNow(now), y = +n.date.slice(0, 4), m = +n.date.slice(5, 7), d = await this.dir(), rows = await this.loadRows(), act = d.groups.filter((g) => !g.inactive);
    const info = (g) => ({ id: g.id, code: g.code, course: groupCourse(g), leaves: groupCourse(g) !== 'c1' });
    return { can: m >= 6 && m <= 9, year: `${y}/${y + 1}`, groups: act.map(info).sort((a, b) => a.leaves - b.leaves || a.code.localeCompare(b.code, 'ru', { numeric: true })), rows: rows.length, holidays: ((await this.settings()).holidays || []).filter((h) => h.to < `${y}-08-15`).length };
  },
  async yearStart({ leave = [] } = {}, now = Date.now()) {
    const p = await this.yearPreview(now); if (!p.can) throw bad('Новый учебный год можно начать с июня по сентябрь: текущий ещё идёт');
    const y = +p.year.slice(0, 4), out = new Set(leave), cut = `${y}-08-15`;
    await this._with('dir', async () => {
      const d = await this.dir();
      for (const g of d.groups) {
        if (g.inactive) continue;
        if (out.has(g.id)) { Object.assign(g, { inactive: true, hiddenManual: true, graduated: `${y - 1}/${y}` }); continue; }
        if (groupCourse(g) === 'c1') g.courseManual = 'c2';
        Object.assign(g, { practice: [], ppAuto: null, training: [], yearStart: null, yearEnd: null });
      }
      await this._saveDir(d);
    });
    await this.store.set('load', { rows: [] });
    const s = await this.settings(); await this.saveSettings({ holidays: (s.holidays || []).filter((h) => h.to >= cut), specialDays: (s.specialDays || []).filter((h) => h.to >= cut), eduYear: {}, kundolukLoadAt: null });
    const sv = await this._surveys(); sv.byTeacher = {}; await this.store.set('surveys', sv); // ответы прошлого года: часы в них уже не верны
    this._log('dir', `Начат учебный год ${p.year}: выпущено групп ${out.size}`);
    return { year: p.year, left: out.size, stay: p.groups.length - out.size };
  },
};
