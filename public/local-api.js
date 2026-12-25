// Демо-режим: весь сервис работает в браузере, данные — в localStorage.
// Нужны глобальные XLSX (SheetJS) и ExcelJS (подключаются с CDN).
import { ScheduleService } from '../lib/service.js';
import { LocalStore } from '../lib/stores.js';
import { parseWorkbook } from '../lib/parser.js';
import { buildWorkbook, buildMonthWorkbook } from '../lib/export-xlsx.js';
import { buildTeacherReport, buildGroupReport } from '../lib/report-xlsx.js';
import { buildPlanReport, planReportName } from '../lib/report-docx.js';
import { weekIdOf } from '../lib/util.js';

export class LocalApi {
  constructor() { this.svc = new ScheduleService(new LocalStore('kschedule:'), { historyMax: 6, defaults: { kundolukMaster: false } }); this.mode = 'local'; }
  async bootstrap() { return { ...(await this.svc.bootstrap()), mode: 'local', storage: 'browser' }; }
  getWeek(w) { return this.svc.getWeek(w); }
  getVersion(w, v) { return this.svc.getVersion(w, v); }
  async parseFiles(files) {
    const sheets = [];
    for (const f of files) {
      try {
        const buf = await f.arrayBuffer();
        const wb = window.XLSX.read(new Uint8Array(buf), { type: 'array', cellStyles: true });
        sheets.push(...parseWorkbook(wb, f.name));
      } catch (e) { sheets.push({ file: f.name, sheet: '-', ok: false, error: 'Не удалось прочитать файл: ' + e.message, groups: [], lessons: [], warnings: [] }); }
    }
    return { ...(await this.svc.previewImport(sheets)), parsed: sheets };
  }
  applyImport(p) { return this.svc.applyImport(p); }
  previewImport(p) { return this.svc.previewImport(p.sheets || [], p); }
  cleanupLocal(dry) { return this.svc.cleanupLocal({ dry }); }
  forgetSubjectMap(groupId) { return this.svc.forgetSubjectMap(groupId); }
  upsertLesson(w, l) { return this.svc.upsertLesson(w, l); }
  deleteLessons(w, ids) { return this.svc.deleteLessons(w, ids); }
  moveLesson(w, id, to) { return this.svc.moveLesson(w, id, to); }
  lockLessons(w, ids, locked) { return this.svc.lockLessons(w, ids, locked); }
  undo(w) { return this.svc.undo(w); }
  clearDraft(w, g) { return this.svc.clearDraft(w, g); }
  resetToPublished(w) { return this.svc.resetToPublished(w); }
  copyWeek(from, to, source) { return this.svc.copyWeek(from, to, source); }
  publishPreview(w) { return this.svc.publishPreview(w); }
  publish(w, o) { return this.svc.publish(w, o); }
  generate(w, o) { return new Promise((res, rej) => setTimeout(() => this.svc.generate(w, o).then(res, rej), 30)); }
  applyGenerated(w, l) { return this.svc.applyGenerated(w, l); }
  loadReport(w) { return this.svc.loadReport(w || weekIdOf(new Date())); }
  saveLoad(rows) { return this.svc.saveLoad(rows); }
  deriveLoad(w, g) { return this.svc.deriveLoad(w, g); }
  saveDirectory(p) { return this.svc.saveDirectory(p); }
  mergeTeachers(a, b) { return this.svc.mergeTeachers(a, b); }
  saveSettings(s) { return this.svc.saveSettings(s); }
  kundolukDirectory(d) { return this.svc.applyKundolukDirectory(d); }
  kundolukLoad(d) { return this.svc.importKundolukLoad(d); }
  kundolukWeeks(d) { return this.svc.applyKundolukWeeks(d); }
  graphFromKundoluk(t) { return this.svc.graphFromKundoluk(t); }
  applyGraph(w) { return this.svc.applyGraphToWeek(w); }
  paintGraph(o) { return this.svc.paintGraph(o); }
  async planReportDocx(w, o = {}) {
    const docx = await import('docx'), data = await this.svc.planReport(w, { groupIds: o.groupIds });
    if (!data.groups.length) throw new Error('В отчёт не попала ни одна группа: нужна нагрузка с часами в год');
    return { blob: await docx.Packer.toBlob(buildPlanReport(docx, data, { detail: o.detail !== false })), name: planReportName(data) };
  }
  requestList(status) { return this.svc.requestList({ status }); }
  requestPlan(id) { return this.svc.requestPlan(id); }
  requestAccept(id, o) { return this.svc.requestAccept(id, o); }
  requestDecline(id, note) { return this.svc.requestDecline(id, note); }
  subsJournal(from, to) { return this.svc.subsJournal({ from, to }); }
  practiceStart(o) { return this.svc.practiceStart(o); }
  awayList() { return this.svc.awayList(); }
  awaySave(o) { return this.svc.awaySave(o); }
  awayPlan(id) { return this.svc.awayPlan(id); }
  awayApply(id, o) { return this.svc.awayApply(id, o); }
  awayEnd(id, to) { return this.svc.awayEnd(id, to); }
  dayReport(d) { return this.svc.dayReport(d); }
  dayMark(d, o) { return this.svc.dayMark(d, o); }
  roomsFromSheets(sheets) { return this.svc.roomsFromSheets(sheets); }
  yearPreview() { return this.svc.yearPreview(); }
  yearStart(o) { return this.svc.yearStart(o); }
  async access() { return { open: true, manager: null }; }
  accessManager() { throw new Error('В демо-версии входа по ролям нет'); }
  async backups() { return []; }
  backupMake() { throw new Error('В демо-версии копию можно только скачать'); }
  backupGet() { return this.backupMake(); }
  backupRestore() { return this.backupMake(); }
  fillRooms(w, o) { return this.svc.fillRooms(w, o || {}); }
  async exportMonth(m, which) { const wb = await buildMonthWorkbook(window.ExcelJS, await this.svc.exportMonth(m, which)); return { blob: new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name: `Расписание_${m}.xlsx` }; }
  simulate(w, what) { return this.svc.simulate(w, what || {}); }
  forecast(w, g) { return this.svc.forecast(w, g); }
  substitutes(w, id) { return this.svc.substitutes(w, id); }
  setSubstitute(w, id, t) { return this.svc.setSubstitute(w, id, t); }
  cancelLesson(w, id, r) { return this.svc.cancelLesson(w, id, r); }
  absence(w, t, d) { return this.svc.absence(w, t, d); }
  applySubstitutes(w, p) { return this.svc.applySubstitutes(w, p); }
  saveLocalBells(b) { return this.svc.saveLocalBells(b); }
  saveGroupRules(r) { return this.svc.saveGroupRules(r); }
  saveSubjectRules(r) { return this.svc.saveSubjectRules(r); }
  fixTaught(w, o) { return this.svc.fixTaught(w, o); }
  importArchive(p) { return this.svc.importArchive(p); }
  prepareWeek(w, o) { return this.svc.prepareWeek(w, o || {}); }
  setup(w) { return this.svc.setupStatus(w); }
  surveyLinks() { return this.svc.surveyLinks(); }
  surveyReview() { return this.svc.surveyReview(); }
  surveyDecide(t, i, a) { return this.svc.surveyDecide(t, i, a); }
  async pl3Status() { return { configured: false, demo: true }; }
  async pl3Send() { throw new Error('В демо-версии связи с pl3service нет'); }
  async pl3StaffDay() { throw new Error('В демо-версии связи с pl3service нет'); }
  async surveyCommon() { return { token: '', enabled: false }; }
  // ---------- архив и отчёты ----------
  archive() { return this.svc.archiveList(); }
  archiveUnmatched() { return this.svc.archiveUnmatched(); }
  archiveWeek(w) { return this.svc.archiveWeek(w); }
  archiveImport(o) { return this.svc.archiveImport(o); }
  async archiveImportFile(file, mode) {
    const txt = await file.text();
    if (/\.json$/i.test(file.name) || txt.trim().startsWith('{')) return this.svc.archiveImport({ format: 'paper', data: JSON.parse(txt), mode });
    if (!window.XLSX) throw new Error('В демо-версии архив загружается из JSON; Excel — на сервере');
    const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
    const n = wb.SheetNames.find((x) => /все занятия/i.test(x)) || wb.SheetNames[0];
    return this.svc.archiveImport({ format: 'rows', data: window.XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null }), mode });
  }
  archiveEdit(w, o) { return this.svc.archiveEdit(w, o); }
  archiveMap(o) { return this.svc.archiveMap(o); }
  archiveRematch() { return this.svc.archiveRematch(); }
  archiveReplaceTeacher(o) { return this.svc.archiveReplaceTeacher(o); }
  archiveDelete(weeks) { return this.svc.archiveDeleteWeeks(weeks); }
  archiveSuggest() { return this.svc.archiveSuggest(); }
  archiveApplySuggest(ids) { return this.svc.archiveApplySuggest(ids); }
  reportTeachers(from, to) { return this.svc.teachersSummary({ from, to }); }
  reportTeacher(id, from, to) { return this.svc.teacherLessons(id, { from, to }); }
  async reportXlsx(id, from, to, name) {
    const ids = id ? [id] : (await this.svc.teachersSummary({ from, to })).map((x) => x.teacherId);
    const reps = []; for (const t of ids) { const r = await this.svc.teacherLessons(t, { from, to }); if (r.rows.length) reps.push(r); }
    const wb = await buildTeacherReport(window.ExcelJS, reps, { from, to });
    return { blob: new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name: name || 'Часы_преподавателей.xlsx' };
  }
  reportGroups(from, to) { return this.svc.groupsMonthly({ from, to }); }
  async reportGroupsXlsx(id, from, to, name) {
    const wb = await buildGroupReport(window.ExcelJS, await this.svc.groupsMonthly({ from, to, groupId: id || undefined }), { from, to });
    return { blob: new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name };
  }
  surveyAdminEdit() { throw new Error('В демо-версии анкет нет'); }
  archiveFillSurveys(o) { return this.svc.archiveFillSurveys(o); }
  archiveToDraft(w, target, o) { return this.svc.archiveToDraft(w, target, o); }
  archiveGroups() { return this.svc.archiveGroups(); }
  archiveGroup(id) { return this.svc.archiveGroup(id); }
  archiveClashes() { return this.svc.archiveClashes(); }
  archiveMarkJoint(o) { return this.svc.archiveMarkJoint(o); }
  attention(w) { return this.svc.attention(w); }
  journal() { return this.svc.journal(); }
  deleteGroups(ids) { return this.svc.deleteGroups(ids); }
  restoreKdGroups(ids) { return this.svc.restoreKdGroups(ids); }
  kundolukPlan(w, v) { return this.svc.kundolukPlan(w, v); }
  kundolukSubs(w, marks) { return this.svc.markKundolukSubs(w, marks); }
  kundolukPushed(w, v, r) { return this.svc.markKundolukPushed(w, v, r); }
  backup() { return this.svc.backup(); }
  restore(d) { return this.svc.restore(d); }
  async exportXlsx(w, which, version) {
    const data = await this.svc.exportData(w, which, version);
    const wb = await buildWorkbook(window.ExcelJS, data);
    const buf = await wb.xlsx.writeBuffer();
    return { blob: new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name: `Расписание_${w}${which === 'published' ? '' : '_черновик'}.xlsx` };
  }
  publicUrl() { return null; }
}
