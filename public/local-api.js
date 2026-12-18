// Демо-режим: весь сервис работает в браузере, данные — в localStorage.
// Нужны глобальные XLSX (SheetJS) и ExcelJS (подключаются с CDN).
import { ScheduleService } from '../lib/service.js';
import { LocalStore } from '../lib/stores.js';
import { parseWorkbook } from '../lib/parser.js';
import { buildWorkbook } from '../lib/export-xlsx.js';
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
  attention(w) { return this.svc.attention(w); }
  journal() { return this.svc.journal(); }
  deleteGroups(ids) { return this.svc.deleteGroups(ids); }
  restoreKdGroups(ids) { return this.svc.restoreKdGroups(ids); }
  kundolukPlan(w, v) { return this.svc.kundolukPlan(w, v); }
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
