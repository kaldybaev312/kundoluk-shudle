// Общие утилиты (работают и в Node, и в браузере)

export const DAYS = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
export const DAYS_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
export const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

export function uid(prefix = '') {
  const r = Math.random().toString(36).slice(2, 10);
  const t = Date.now().toString(36).slice(-4);
  return prefix + t + r;
}

export const clean = (s) => (s == null ? '' : String(s).replace(/ /g, ' ').replace(/\s+/g, ' ').trim());

export function deepClone(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }

// ---------- время ----------
export function parseTime(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') {
    if (v >= 0 && v < 1) { const m = Math.round(v * 1440); return pad(Math.floor(m / 60)) + ':' + pad(m % 60); }
    return null;
  }
  const s = clean(v);
  const m = s.match(/^(\d{1,2})\s*[-:.\s]\s*(\d{2})$/);
  if (!m) return null;
  const h = +m[1], mm = +m[2];
  if (h > 23 || mm > 59) return null;
  return pad(h) + ':' + pad(mm);
}
export const pad = (n) => String(n).padStart(2, '0');
export const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
export const fromMin = (m) => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
export const addMin = (t, d) => fromMin(toMin(t) + d);
export const overlaps = (a1, a2, b1, b2) => a1 < b2 && b1 < a2;

// ---------- даты/недели ----------
export function isoDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
export function parseIso(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
export function mondayOf(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const wd = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - wd);
  return d;
}
// Время лицея (Бишкек, UTC+6): сервер может стоять в другой стране и жить по Гринвичу
export const TZ_HOURS = 6;
export function localNow(now = Date.now()) {
  const iso = new Date(+now + TZ_HOURS * 3600000).toISOString(), date = iso.slice(0, 10), min = +iso.slice(11, 13) * 60 + +iso.slice(14, 16), dow = dowOf(date);
  return { date, time: iso.slice(11, 16), min, dow, weekId: addDays(date, -dow) };
}
export function weekIdOf(date) { return isoDate(mondayOf(date)); }
// запоминаем уже посчитанные даты: за один расчёт года их спрашивают сотни тысяч раз
const addCache = new Map();
export function addDays(iso, n) {
  let m = addCache.get(n); if (!m) addCache.set(n, m = new Map());
  let r = m.get(iso); if (r) return r;
  const d = parseIso(iso); d.setDate(d.getDate() + n); r = isoDate(d);
  if (m.size > 5000) m.clear();
  m.set(iso, r); return r;
}
const dowCache = new Map();
// день недели: Пн = 0 … Вс = 6
export function dowOf(iso) {
  let r = dowCache.get(iso); if (r !== undefined) return r;
  r = (parseIso(iso).getDay() + 6) % 7;
  if (dowCache.size > 5000) dowCache.clear();
  dowCache.set(iso, r); return r;
}
export function weekLabel(weekId) {
  const a = parseIso(weekId), b = parseIso(addDays(weekId, 5));
  if (a.getMonth() === b.getMonth()) return `${a.getDate()}–${b.getDate()} ${MONTHS_GEN[b.getMonth()]} ${b.getFullYear()}`;
  return `${a.getDate()} ${MONTHS_GEN[a.getMonth()]} – ${b.getDate()} ${MONTHS_GEN[b.getMonth()]} ${b.getFullYear()}`;
}
export function dayDate(weekId, day) { return addDays(weekId, day); }
export function fmtDM(iso) { const d = parseIso(iso); return pad(d.getDate()) + '.' + pad(d.getMonth() + 1); }

// ---------- строки ----------
const HOMO = { 'А': 'A', 'В': 'B', 'Е': 'E', 'Ё': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T', 'Х': 'X', 'У': 'Y', 'Б': 'B', 'Э': 'E', 'І': 'I' };
// Ключ кода группы: "ВЕБр-26" и "WEBp-26" дают одно и то же
export function groupCodeKey(code) {
  let s = clean(code).toUpperCase().replace(/\s+/g, '');
  s = s.replace(/[ВW][ЕЭE][БB]/g, 'WEB');
  s = s.replace(/\/{2,}/g, '/');
  s = s.split('').map((ch) => HOMO[ch] || ch).join('');
  // дефис и пробел не различаем: «ОПО 8/25» (Kundoluk) = «ОПО-8/25» (Excel)
  return s.replace(/[^A-ZА-Я0-9\/]/g, '');
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

// Детерминированный цвет для предмета
export function hueOf(str) {
  let h = 0; for (const ch of String(str)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
}

export function groupBy(arr, fn) {
  const m = new Map();
  for (const x of arr) { const k = fn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
}

// Простой seeded RNG (mulberry32) — чтобы автогенерацию можно было повторить
export function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
