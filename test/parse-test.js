import XLSX from 'xlsx';
import fs from 'fs';
import { parseWorkbook } from '../lib/parser.js';
const files = process.argv.slice(2);
if (!files.length) { console.log('Использование: npm test -- файл1.xlsx файл2.xlsx'); process.exit(0); }
for (const f of files) {
  const wb = XLSX.read(fs.readFileSync(f), { type: 'buffer', cellStyles: true });
  for (const s of parseWorkbook(wb, f)) {
    console.log('\n=====', f, s.sheet, s.ok ? '' : s.error, '| week', s.weekId, '(labels', s.weekFromLabels, 'title', s.weekFromTitle + ')');
    console.log('section:', s.section, '| title:', s.title);
    for (const g of s.groups) console.log('  G', g.code.padEnd(12), g.key.padEnd(12), 'shift', g.shift, 'slots', g.slots.join(','), 'room', g.homeRoom, '|', g.name);
    console.log('  lessons', s.lessons.length, 'teachers', (s.teachers||[]).length);
    for (const w of s.warnings) console.log('  ⚠', w.ref, w.msg);
  }
}
