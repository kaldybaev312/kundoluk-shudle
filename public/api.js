// HTTP-клиент к server.js. Тот же набор методов реализует LocalApi (демо без сервера).
export class HttpApi {
  constructor(base = '') { this.base = base; this.mode = 'server'; this.token = (() => { try { return localStorage.getItem('ks-token') || ''; } catch { return ''; } })(); }
  async _r(method, url, body, raw) {
    const headers = { 'x-auth': this.token };
    let payload = body;
    if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(this.base + url, { method, headers, body: payload });
    if (raw) { if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText); return res; }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(json.error || res.statusText); e.code = json.code; e.auth = json.auth; throw e; }
    return json;
  }
  async login(password) { const r = await this._r('POST', '/api/login', { password }); this.token = r.token; try { localStorage.setItem('ks-token', r.token); } catch { /* */ } return r; }
  bootstrap() { return this._r('GET', '/api/bootstrap'); }
  getWeek(w) { return this._r('GET', `/api/weeks/${w}`); }
  getVersion(w, v) { return this._r('GET', `/api/weeks/${w}/versions/${v || ''}`); }
  async parseFiles(files) { const fd = new FormData(); for (const f of files) fd.append('files', f, f.name); return this._r('POST', '/api/import/parse', fd); }
  applyImport(p) { return this._r('POST', '/api/import/apply', p); }
  previewImport(p) { return this._r('POST', '/api/import/preview', p); }
  cleanupLocal(dry) { return this._r(dry ? 'GET' : 'POST', '/api/cleanup-local'); }
  forgetSubjectMap(groupId) { return this._r('POST', '/api/subject-map/forget', { groupId }); }
  upsertLesson(w, l) { return this._r('POST', `/api/weeks/${w}/lessons`, l); }
  deleteLessons(w, ids) { return this._r('POST', `/api/weeks/${w}/lessons/delete`, { ids }); }
  moveLesson(w, id, to) { return this._r('POST', `/api/weeks/${w}/lessons/${id}/move`, to); }
  lockLessons(w, ids, locked) { return this._r('POST', `/api/weeks/${w}/lock`, { ids, locked }); }
  undo(w) { return this._r('POST', `/api/weeks/${w}/undo`); }
  clearDraft(w, groupIds) { return this._r('POST', `/api/weeks/${w}/clear`, { groupIds }); }
  resetToPublished(w) { return this._r('POST', `/api/weeks/${w}/reset`); }
  copyWeek(from, to, source) { return this._r('POST', `/api/weeks/${to}/copy-from`, { fromWeek: from, source }); }
  publishPreview(w) { return this._r('GET', `/api/weeks/${w}/publish-preview`); }
  publish(w, opts) { return this._r('POST', `/api/weeks/${w}/publish`, opts); }
  generate(w, options) { return this._r('POST', `/api/weeks/${w}/generate`, options); }
  applyGenerated(w, lessons) { return this._r('POST', `/api/weeks/${w}/generate/apply`, { lessons }); }
  loadReport(w) { return this._r('GET', `/api/load?week=${w}`); }
  saveLoad(rows) { return this._r('PUT', '/api/load', { rows }); }
  deriveLoad(w, groupIds) { return this._r('POST', '/api/load/derive', { weekId: w, groupIds }); }
  saveDirectory(patch) { return this._r('PUT', '/api/directory', patch); }
  mergeTeachers(fromId, toId) { return this._r('POST', '/api/directory/merge-teachers', { fromId, toId }); }
  saveSettings(s) { return this._r('PUT', '/api/settings', s); }
  kundolukDirectory(data) { return this._r('POST', '/api/kundoluk/directory', data); }
  kundolukLoad(data) { return this._r('POST', '/api/kundoluk/load', data); }
  kundolukWeeks(data) { return this._r('POST', '/api/kundoluk/weeks', data); }
  graphFromKundoluk(types) { return this._r('POST', '/api/graph/from-kundoluk', { types }); }
  applyGraph(w) { return this._r('POST', `/api/weeks/${w}/apply-graph`); }
  paintGraph(o) { return this._r('POST', '/api/graph/paint', o); }
  async planReportDocx(w, o) {
    const res = await this._r('POST', `/api/weeks/${w}/plan-report.docx`, o || {}, true);
    const m = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('Content-Disposition') || '');
    return { blob: await res.blob(), name: m ? decodeURIComponent(m[1]) : `Выполнение_плана_${w}.docx` };
  }
  // заявки на замену, журнал замен
  requestList(status) { return this._r('GET', `/api/requests${status ? '?status=' + status : ''}`); }
  requestPlan(id) { return this._r('GET', `/api/requests/${encodeURIComponent(id)}/plan`); }
  requestAccept(id, o) { return this._r('POST', `/api/requests/${encodeURIComponent(id)}/accept`, o || {}); }
  requestDecline(id, note) { return this._r('POST', `/api/requests/${encodeURIComponent(id)}/decline`, { note }); }
  subsJournal(from, to) { return this._r('GET', `/api/subs?from=${from || ''}&to=${to || ''}`); }
  // П/П по дате начала, долгое отсутствие, «как прошёл день», новый год
  practiceStart(o) { return this._r('POST', '/api/graph/practice-start', o); }
  awayList() { return this._r('GET', '/api/away'); }
  awaySave(o) { return this._r('POST', '/api/away', o); }
  awayPlan(id) { return this._r('GET', `/api/away/${id}/plan`); }
  awayApply(id, o) { return this._r('POST', `/api/away/${id}/apply`, o); }
  awayEnd(id, to) { return this._r('POST', `/api/away/${id}/end`, { to }); }
  dayReport(d) { return this._r('GET', `/api/day?date=${d || ''}`); }
  dayMark(d, o) { return this._r('POST', `/api/day/${d}`, o); }
  roomsFromSheets(sheets) { return this._r('POST', '/api/rooms/from-sheets', { sheets }); }
  yearPreview() { return this._r('GET', '/api/year'); }
  yearStart(o) { return this._r('POST', '/api/year', o); }
  // вход руководства и ежедневные копии
  access() { return this._r('GET', '/api/access'); }
  accessManager(code) { return this._r('POST', '/api/access/manager', { code }); }
  backups() { return this._r('GET', '/api/backups'); }
  backupMake() { return this._r('POST', '/api/backups', {}); }
  backupGet(id) { return this._r('GET', `/api/backups/${encodeURIComponent(id)}`); }
  backupRestore(id) { return this._r('POST', `/api/backups/${encodeURIComponent(id)}/restore`, {}); }
  fillRooms(w, o) { return this._r('POST', `/api/weeks/${w}/fill-rooms`, o || {}); }
  async exportMonth(m, which) { const res = await this._r('GET', `/api/months/${m}/export.xlsx?which=${which || 'auto'}`, null, true); return { blob: await res.blob(), name: `Расписание_${m}.xlsx` }; }
  simulate(w, what) { return this._r('POST', `/api/weeks/${w}/simulate`, what || {}); }
  forecast(w, g) { return this._r('GET', `/api/weeks/${w}/forecast/${g}`); }
  substitutes(w, id) { return this._r('GET', `/api/weeks/${w}/lessons/${id}/substitutes`); }
  setSubstitute(w, id, teacherId) { return this._r('POST', `/api/weeks/${w}/lessons/${id}/substitute`, { teacherId }); }
  cancelLesson(w, id, reason) { return this._r('POST', `/api/weeks/${w}/lessons/${id}/cancel`, { reason }); }
  absence(w, teacherId, days) { return this._r('POST', `/api/weeks/${w}/absence`, { teacherId, days }); }
  applySubstitutes(w, pairs) { return this._r('POST', `/api/weeks/${w}/substitutes`, { pairs }); }
  saveLocalBells(bells) { return this._r('POST', '/api/bells/local', { bells }); }
  saveGroupRules(rules) { return this._r('POST', '/api/rules/groups', { rules }); }
  saveSubjectRules(rules) { return this._r('POST', '/api/rules/subjects', { rules }); }
  fixTaught(w, o) { return this._r('POST', `/api/weeks/${w}/fix-taught`, o); }
  importArchive(p) { return this._r('POST', '/api/import/archive', p); }
  prepareWeek(w, o) { return this._r('POST', `/api/weeks/${w}/prepare`, o || {}); }
  setup(w) { return this._r('GET', `/api/setup?week=${w}`); }
  surveyLinks() { return this._r('GET', '/api/survey-admin/links'); }
  surveyReview() { return this._r('GET', '/api/survey-admin/review'); }
  surveyDecide(teacherId, itemId, action) { return this._r('POST', '/api/survey-admin/review', { teacherId, itemId, action }); }
  pl3Status() { return this._r('GET', '/api/pl3/status'); }
  pl3Send(w) { return this._r('POST', `/api/pl3/send/${w}`); }
  pl3StaffDay(date) { return this._r('GET', '/api/pl3/staff-day' + (date ? '?date=' + date : '')); }
  surveyCommon(o) { return this._r('POST', '/api/survey-admin/common', o || {}); }
  // ---------- архив и отчёты ----------
  archive() { return this._r('GET', '/api/archive'); }
  archiveUnmatched() { return this._r('GET', '/api/archive/unmatched'); }
  archiveWeek(w) { return this._r('GET', `/api/archive/weeks/${w}`); }
  archiveImport(o) { return this._r('POST', '/api/archive/import', o); }
  archiveImportFile(file, mode) { const fd = new FormData(); fd.append('file', file, file.name); fd.append('mode', mode || 'replace'); return this._r('POST', '/api/archive/import-file', fd); }
  archiveEdit(w, o) { return this._r('POST', `/api/archive/weeks/${w}/edit`, o); }
  archiveMap(o) { return this._r('POST', '/api/archive/map', o); }
  archiveRematch() { return this._r('POST', '/api/archive/rematch', {}); }
  archiveReplaceTeacher(o) { return this._r('POST', '/api/archive/replace-teacher', o); }
  archiveDelete(weeks) { return this._r('POST', '/api/archive/delete', { weeks }); }
  archiveSuggest() { return this._r('GET', '/api/archive/suggest'); }
  archiveApplySuggest(ids) { return this._r('POST', '/api/archive/suggest', { ids }); }
  reportTeachers(from, to) { return this._r('GET', `/api/reports/teachers?from=${from || ''}&to=${to || ''}`); }
  reportTeacher(id, from, to) { return this._r('GET', `/api/reports/teacher/${encodeURIComponent(id)}?from=${from || ''}&to=${to || ''}`); }
  async reportXlsx(id, from, to, name) {
    const res = await this._r('GET', `/api/reports/teachers.xlsx?from=${from || ''}&to=${to || ''}${id ? '&teacher=' + encodeURIComponent(id) : ''}`, null, true);
    return { blob: await res.blob(), name: name || 'Часы_преподавателей.xlsx' };
  }
  reportGroups(from, to) { return this._r('GET', `/api/reports/groups?from=${from || ''}&to=${to || ''}`); }
  async reportGroupsXlsx(id, from, to, name) {
    const res = await this._r('GET', `/api/reports/groups.xlsx?from=${from || ''}&to=${to || ''}${id ? '&group=' + encodeURIComponent(id) : ''}`, null, true);
    return { blob: await res.blob(), name };
  }
  surveyAdminEdit(token, body) { return this._r('POST', `/api/survey-admin/edit/${token}`, body); }
  archiveFillSurveys(o) { return this._r('POST', '/api/archive/fill-surveys', o || {}); }
  archiveToDraft(w, target, o) { return this._r('POST', `/api/archive/weeks/${w}/to-draft`, { target, ...(o || {}) }); }
  archiveGroups() { return this._r('GET', '/api/archive/groups'); }
  archiveGroup(id) { return this._r('GET', `/api/archive/groups/${encodeURIComponent(id)}`); }
  archiveClashes() { return this._r('GET', '/api/archive/clashes'); }
  archiveMarkJoint(o) { return this._r('POST', '/api/archive/joint', o); }
  attention(w) { return this._r('GET', `/api/weeks/${w}/attention`); }
  journal() { return this._r('GET', '/api/journal'); }
  deleteGroups(ids) { return this._r('POST', '/api/groups/delete', { ids }); }
  restoreKdGroups(ids) { return this._r('POST', '/api/groups/restore-kd', { ids }); }
  kundolukPlan(w, v) { return this._r('GET', `/api/weeks/${w}/kundoluk-plan${v ? '?version=' + v : ''}`); }
  kundolukSubs(w, marks) { return this._r('POST', `/api/weeks/${w}/kundoluk-subs`, { marks }); }
  kundolukPushed(w, version, result) { return this._r('POST', `/api/weeks/${w}/kundoluk-pushed`, { version, result }); }
  backup() { return this._r('GET', '/api/backup'); }
  restore(data) { return this._r('POST', '/api/restore', data); }
  async exportXlsx(w, which, version) {
    const res = await this._r('GET', `/api/weeks/${w}/export.xlsx?which=${which}&version=${version || ''}`, null, true);
    const blob = await res.blob();
    return { blob, name: `Расписание_${w}${which === 'published' ? '' : '_черновик'}.xlsx` };
  }
  publicUrl() { return '/view'; }
}
