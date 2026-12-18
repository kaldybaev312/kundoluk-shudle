import XLSX from 'xlsx';
import fs from 'fs';
import { parseWorkbook } from '../lib/parser.js';
import { ScheduleService } from '../lib/service.js';
import { MemoryStore } from '../lib/stores.js';

const svc = new ScheduleService(new MemoryStore(), { defaults: { kundolukMaster: false } }); // без Kundoluk
const sheets = [];
const files = process.argv.slice(2);
if (!files.length) { console.log('Использование: node test/e2e.js файл1.xlsx …'); process.exit(0); }
for (const f of files) {
  const wb = XLSX.read(fs.readFileSync(f), { type: 'buffer', cellStyles: true });
  sheets.push(...parseWorkbook(wb, f.split('/').pop()));
}
const pv = await svc.previewImport(sheets);
console.log('week', pv.weekId, pv.weekLabel, 'groups', pv.groups.length, 'teachers', pv.teachers.length);
console.log('similar in import:', pv.teachers.filter(t => t.similarImport.length).map(t => t.short + ' ~ ' + t.similarImport.join(',')));
const res = await svc.applyImport({ weekId: pv.weekId, sheets, mode: 'replaceAll', updateLoad: true });
console.log('import', res);
const wk = await svc.getWeek(pv.weekId);
console.log('draft', wk.draft.length, 'conflicts', wk.conflictSummary);
for (const c of wk.conflicts.filter(c => c.severity !== 'info').slice(0, 25)) console.log('  ', c.severity, c.msg);
console.log('info sample:', wk.conflicts.filter(c => c.severity === 'info').slice(0, 5).map(c => c.msg));
const lr = await svc.loadReport(pv.weekId);
console.log('load rows', lr.rows.length, 'teachers', lr.teachers.length);
const pub = await svc.publish(pv.weekId, { note: 'из Excel', force: true });
console.log('published', pub);
for (const mode of ['fill', 'rebuild']) {
  const gen = await svc.generate(pv.weekId, { mode, iterations: 80000, seed: 7 });
  console.log(mode, 'gen stats', gen.stats, 'created', gen.created, 'kept', gen.kept, 'removed', gen.removed, 'conflicts', gen.conflictSummary, 'unplaced', gen.unplaced.length, gen.unplaced.slice(0, 5).map(u => u.subject + ' x' + u.count + ': ' + u.reason));
}
const gen = await svc.generate(pv.weekId, { mode: 'rebuild', iterations: 80000, seed: 7 });
await svc.applyGenerated(pv.weekId, gen.lessons);
const wk2 = await svc.getWeek(pv.weekId);
console.log('after gen: pending', wk2.pendingChanges, 'conflicts', wk2.conflictSummary);
for (const c of wk2.conflicts.filter(c => c.severity !== 'info').slice(0, 10)) console.log('  ', c.severity, c.msg);

