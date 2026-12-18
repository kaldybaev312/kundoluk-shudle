// Нормализация названий: преподаватели, предметы, группы
import { clean, groupCodeKey, levenshtein } from './util.js';

// ---------- преподаватели ----------
// "Касендеева Г. И." / "Ырыспай у. К." / "Абдыбек уулу Кутман" / "Усупов Э.А.."
export function parseTeacher(raw) {
  const s = clean(raw).replace(/\.{2,}/g, '.').replace(/\s*\.\s*/g, '. ').trim();
  if (!s) return null;
  const toks = s.split(/\s+/).filter(Boolean);
  let surname = toks.shift().replace(/\.$/, '');
  const initials = [];
  const rest = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i].toLowerCase().replace(/\.$/, '');
    // «Ырыспай у. К.» — маленькая «у»/«к» = уулу/кызы; «Жайчыбеков У.А.» — большая = инициалы
    const lower = toks[i][0] === toks[i][0].toLowerCase();
    const more = toks.length - i > 1 && rest.length === 0 && lower;
    if (t === 'уулу' || (t === 'у' && more)) { surname += ' уулу'; continue; }
    if (t === 'кызы' || (t === 'к' && more)) { surname += ' кызы'; continue; }
    rest.push(toks[i]);
  }
  for (const t of rest) {
    for (const part of t.split('.')) { const p = part.trim(); if (p) initials.push(p[0].toUpperCase()); }
  }
  const sn = surname.replace(/\s+/g, ' ');
  const nice = sn.charAt(0).toUpperCase() + sn.slice(1);
  return {
    surname: nice,
    i1: initials[0] || '',
    i2: initials[1] || '',
    key: teacherKeyOf(nice, initials[0] || ''),
    short: nice + (initials[0] ? ' ' + initials[0] + '.' : '') + (initials[1] ? ' ' + initials[1] + '.' : ''),
  };
}
export const teacherKeyOf = (surname, i1) => surname.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ') + '|' + (i1 || '').toLowerCase();

// Похожи ли два преподавателя (опечатки: Мактыбаева/Махтыбаева)
export function teacherSimilar(a, b) {
  if (!a || !b) return false;
  if (a.key === b.key) return true;
  const [sa, ia] = a.key.split('|'), [sb, ib] = b.key.split('|');
  if (ia && ib && ia !== ib) return false;
  if (sa.length < 5) return false;
  return levenshtein(sa, sb) <= 1;
}

// ---------- предметы ----------
const SUBJ = [
  [['русс.яз', 'русс яз', 'русский язык', 'рус.яз', 'русск.яз'], 'Русс.яз.', 'Русский язык'],
  [['русс.лит', 'русская литература', 'рус.лит'], 'Русс.лит.', 'Русская литература'],
  [['кырг.тил', 'кыргыз тили', 'кырг.яз', 'кыргызский язык'], 'Кырг.тил', 'Кыргызский язык'],
  [['кырг.ад', 'кырг.адаб', 'кыргыз адабияты', 'кыргызская литература'], 'Кырг.адаб.', 'Кыргызская литература'],
  [['англ.яз', 'англ.язык', 'английский язык', 'англ', 'иностранный язык', 'ин.яз'], 'Англ.яз.', 'Иностранный язык'],
  [['алгебра'], 'Алгебра', 'Алгебра'],
  [['геометрия'], 'Геометрия', 'Геометрия'],
  [['физика'], 'Физика', 'Физика'],
  [['химия'], 'Химия', 'Химия'],
  [['биология'], 'Биология', 'Биология'],
  [['география'], 'География', 'География'],
  [['история'], 'История', 'История'],
  [['право'], 'Право', 'Право'],
  [['чел.и общ', 'человек и общество', 'чел. и общ'], 'Чел.и общ.', 'Человек и общество'],
  [['ф/в', 'физ-ра', 'физкультура', 'физ.культура', 'физическая культура'], 'Ф/В', 'Физическая культура'],
  [['п/о', 'произв.обучение', 'производственное обучение'], 'П/О', 'Производственное обучение', 'training'],
  [['п/п', 'произв.практика', 'производственная практика'], 'П/П', 'Производственная практика', 'practice'],
  [['охрана', 'охрана труда'], 'Охрана', 'Охрана труда'],
  [['спецтех', 'спецтехнология', 'спец.тех'], 'Спецтех.', 'Спецтехнология'],
  [['дпм', 'допризывная подготовка', 'допризывная подготовка молодежи'], 'ДПМ', 'Допризывная подготовка'],
  [['черч', 'черчен', 'черчение'], 'Черчение', 'Черчение'],
  [['тех.черчен', 'тех.черч', 'техническое черчение'], 'Тех.черчение', 'Техническое черчение'],
  [['электротех', 'электротехника'], 'Электротех.', 'Электротехника'],
  [['электрооб', 'электрооборудование'], 'Электрооборуд.', 'Электрооборудование'],
  [['устр-во', 'устройство', 'устройство автомобиля'], 'Устройство', 'Устройство автомобиля'],
  [['допуск', 'допуски'], 'Допуски', 'Допуски и технические измерения'],
  [['технология'], 'Технология', 'Технология'],
  [['произ.граф', 'произв.графика', 'производственная графика'], 'Произв.граф.', 'Производственная графика'],
  [['то рем', 'то и рем', 'то и ремонт'], 'ТО и рем.', 'Техобслуживание и ремонт'],
];
export const subjKey = (s) => clean(s).toLowerCase().replace(/ё/g, 'е').replace(/\+/g, '').replace(/[.\s]/g, '');
const SUBJ_MAP = new Map();
for (const [aliases, short, full, kind] of SUBJ) for (const a of [...aliases, full]) SUBJ_MAP.set(subjKey(a), { short, full, kind: kind || 'lesson' });

export function normSubject(raw, customAliases = {}) {
  const r = clean(raw).replace(/\+$/, '').trim();
  if (!r) return null;
  const k = subjKey(r);
  if (customAliases[k]) return { ...customAliases[k], key: k, raw: r };
  const hit = SUBJ_MAP.get(k);
  if (hit) return { ...hit, key: subjKey(hit.short), raw: r };
  const full = r.replace(/\s+\./g, '.').replace(/\s{2,}/g, ' ');
  return { short: shortName(full), full, kind: /практика/i.test(full) ? 'practice' : /обучение/i.test(full) && /производ/i.test(full) ? 'training' : 'lesson', key: k, raw: r };
}
// Короткое имя для сетки: «Объектно-ориентированное программирование (ООП)» → «ООП»,
// «Библиотеки языков программирования» → «Библ. яз. прогр.»
export function shortName(full) {
  if (full.length <= 22) return full;
  const ab = full.match(/\(([A-ZА-ЯЁ0-9.\-/ ]{2,8})\)/);
  if (ab) return ab[1].trim();
  const out = full.replace(/\(.*?\)/g, '').split(/\s+/).filter(Boolean).map((w) => (w.length > 5 ? w.slice(0, /[аеёиоуыэюяaeiou]/i.test(w[3]) ? 3 : 4) + '.' : w)).join(' ');
  return out.length > 26 ? out.slice(0, 25) + '…' : out;
}
export const subjectList = () => SUBJ.map(([, short, full, kind]) => ({ short, full, kind: kind || 'lesson' }));

// ---------- группы ----------
export function parseGroupHeader(raw) {
  let s = clean(raw).replace(/^группа\s*/i, '');
  const toks = s.split(/\s+/);
  let code = '';
  for (let i = toks.length - 1; i >= 0; i--) { if (/\d/.test(toks[i])) { code = toks[i]; toks.splice(i, 1); break; } }
  if (!code) { code = s; }
  code = code.replace(/,$/, '').replace(/\/{2,}/g, '/');
  const name = toks.join(' ').replace(/[,\s]+$/, '').replace(/\s+/g, ' ').trim();
  return { code, name, key: groupCodeKey(code) };
}

// Kundoluk: "WEB-6/25 2.2 2025" → код "WEB-6/25"
export function kundolukGradeCode(gradeName) {
  const s = clean(gradeName).replace(/\s+\d\.\d\s+\d{4}$/, '').trim(); // «ОПО 8/25 2.2 2025» → «ОПО 8/25»
  return s || clean(gradeName);
}
