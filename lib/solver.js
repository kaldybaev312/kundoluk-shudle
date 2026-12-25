// Автогенерация расписания — «блочная» модель.
// У каждой группы в учебный день занятия идут ОДНИМ БЛОКОМ подряд (окон нет по построению),
// в блоке от minPairs до maxPairs пар (по умолчанию 3…4), блок начинается с 1-й пары смены.
// Сначала решаем, сколько пар в какой день (ровно по нагрузке), потом раскладываем предметы
// по местам в блоках и улучшаем имитацией отжига. Ходы сохраняют структуру:
//   • обмен двух занятий группы местами;
//   • перенос крайней пары из длинного дня в короткий (4→3, 3→4);
//   • сдвиг короткого дня на пару позже (только если это убирает конфликт преподавателя).
// Жёстко: преподаватель и кабинет не в двух местах по реальному времени звонков (1 смена 12:30–13:50
// пересекается со 2 сменой 13:00), явка преподавателя, дни П/П и каникулы, день П/О занимает весь день.
// «Без окон» и «не больше N пар в день» — жёсткие: если пару некуда поставить без окна, она попадает в список
// «не поместилось» с причиной. Лимиты по дням приходят от сервиса: group.limits = [{min,max}] × 6 (сокращённые дни,
// суббота, свой максимум группы), group.trainDays — дни, в которые группе можно ставить П/О.
// Мягко: ≤ N одинаковых предметов в день, лимит пар преподавателя, окна у преподавателя, приход ради одной пары,
// правила предметов, «оставить как было» (режим дозаполнения).
import { toMin, rng, uid, overlaps } from './util.js';
import { groupSpan, slotEnd } from './bells.js';
import { canTeach, availOf } from './avail.js';
import { subjectRulesFor, slotAllowed, ruleRoom } from './rules.js';
import { roomFor } from './rooms.js';

const H = 1000;
const SHARED_ROOM = /с\/з|спорт|акт\.?зал|стадион/i;

export function generate({ lessons = [], load = [], dir, settings = {}, options = {} }) {
  const t0 = Date.now();
  const lm = settings.lessonMinutes || 80;
  const maxSame = options.maxSamePerDay || settings.maxSamePerDay || 2;
  const MINP = Math.max(1, +options.minPairs || +settings.minPairsPerDay || 3);
  const MAXP = Math.max(MINP, +options.maxPairs || +settings.maxPairsPerDay || 4);
  const days = options.days || [0, 1, 2, 3, 4, 5];
  const rand = rng(options.seed || 12345);
  const iterations = options.iterations || 80000;
  const mode = options.mode || 'fill';
  const groupsById = new Map(dir.groups.map((g) => [g.id, g]));
  const teachersById = new Map(dir.teachers.map((t) => [t.id, t]));
  const rowsById = new Map(load.map((r) => [r.id, r]));
  const scope = new Set(options.groupIds && options.groupIds.length ? options.groupIds : load.map((a) => a.groupId));
  const countOf = (a) => (a.need ? a.need.count : +a.pairsPerWeek || 0);
  const isDay = (a) => (a.need ? a.need.unit === 'day' : a.kind === 'training');
  const sameAssign = (l, a) => l.groupId === a.groupId && l.subject === a.subject && (l.subgroup || 0) === (a.subgroup || 0)
    && (a.teacherIds || []).every((t) => (l.teacherIds || []).includes(t));
  const rowOf = (l) => (l.loadRowId && rowsById.get(l.loadRowId)) || load.find((a) => sameAssign(l, a)) || null;
  const slotsOf = (g) => (g.slots && g.slots.length ? g.slots : ['08:00', '09:30', '11:00', '12:30']);

  // ---------- 1. что оставляем, что расставляем ----------
  const fixed = [], units = [], unplaced = [], extra = [];
  const used = new Set();
  for (const l of lessons) {
    if (!scope.has(l.groupId) || l.locked || l.cancelled || (l.allDay && l.kind === 'practice')) { fixed.push(l); used.add(l.id); }
  }
  for (const a of load) {
    if (!scope.has(a.groupId) || !groupsById.get(a.groupId)) continue;
    const whole = isDay(a);
    const mine = (l) => !used.has(l.id) && rowOf(l) === a && !!l.allDay === whole;
    const existing = lessons.filter(mine);
    const lockedCnt = lessons.filter((l) => l.locked && !l.cancelled && rowOf(l) === a && !!l.allDay === whole).length;
    const need = Math.max(0, countOf(a) - lockedCnt);
    for (const l of existing) used.add(l.id);
    // в режиме дозаполнения прежнее место урока — «пожелание» (держим, если не мешает)
    const prefs = mode === 'fill' ? existing.slice(0, need).map((l) => ({ day: l.day, start: l.start, room: l.room || '' })) : [];
    if (mode === 'fill' && existing.length > need) extra.push({ assignmentId: a.id, groupId: a.groupId, subject: a.subject, count: existing.length - need });
    for (let i = 0; i < need; i++) {
      units.push({
        id: uid('L'), aid: a.id, groupId: a.groupId, subject: a.subject, subjectFull: a.subjectFull || a.subject, kind: a.kind || 'lesson',
        teacherIds: [...(a.teacherIds || [])], room: a.room || '', subgroup: a.subgroup || 0, whole, lag: (a.need && a.need.lag) || 0, pref: prefs[i] || null,
      });
    }
  }
  for (const l of lessons) if (!used.has(l.id) && options.keepUnmanaged !== false) { fixed.push(l); used.add(l.id); }

  // правила предметов: кабинет и разрешённые пары/дни
  for (const u of units) {
    u.rules = subjectRulesFor(settings.subjectRules, u.subject, u.subjectFull, groupsById.get(u.groupId));
    u.roomFixed = !!(u.room || ruleRoom(u.rules)); // кабинет задан нагрузкой или правилом предмета
    if (!u.room && u.pref && u.pref.room) u.room = u.pref.room; // кабинет, который уже стоит в черновике, не меняем
    else u.room = roomFor({ ...u, row: { room: u.room } }, groupsById.get(u.groupId), teachersById.get(u.teacherIds[0]), settings);
  }

  // ---------- 2. занятость (преподаватели, кабинеты) ----------
  // Клетка = преподаватель / кабинет / группа в один день: кто стоит и сколько это «стоит» (cost < 0 — пересчитать).
  // Клетки, а не ключи-строки: улучшение расписания обращается к ним миллионы раз.
  const cellsOf = (kind) => { const m = new Map(); return { m, at: (id, day) => { let a = m.get(id); if (!a) m.set(id, a = [0, 1, 2, 3, 4, 5].map((d) => ({ kind, id, day: d, items: [], cost: -1 }))); return a[day]; } }; };
  const TC = cellsOf(0), RC = cellsOf(1), GC = cellsOf(2);
  const tItems = (t, day) => TC.at(t, day).items, rItems = (r, day) => RC.at(r, day).items;
  const push = (c, it) => { c.items.push(it); c.cost = -1; };
  const pull = (c, it) => { const i = c.items.indexOf(it); if (i >= 0) c.items.splice(i, 1); c.cost = -1; };
  const addItem = (it) => { for (const t of it.teacherIds) push(TC.at(t, it.day), it); if (it.room && !it.practice) push(RC.at(it.room, it.day), it); GC.at(it.groupId, it.day).cost = -1; };
  const remItem = (it) => { for (const t of it.teacherIds) pull(TC.at(t, it.day), it); if (it.room && !it.practice) pull(RC.at(it.room, it.day), it); GC.at(it.groupId, it.day).cost = -1; };
  const fixedItem = (l) => {
    const g = groupsById.get(l.groupId) || {};
    if (l.allDay) {
      const sp = groupSpan(g, lm); const practice = l.kind === 'practice';
      return { fixed: true, groupId: l.groupId, day: l.day, s: sp.s, e: sp.e, idx: -1, whole: true, practice, subject: l.subject, subgroup: 0, room: practice ? '' : l.room || '', teacherIds: practice ? [] : l.teacherIds || [] };
    }
    const s = toMin(l.start), e = l.end ? toMin(l.end) : s + lm;
    return { fixed: true, groupId: l.groupId, day: l.day, s, e, idx: g.slots ? g.slots.indexOf(l.start) : -1, whole: false, subject: l.subject, subgroup: l.subgroup || 0, room: l.room || '', teacherIds: l.cancelled ? [] : l.teacherIds || [] };
  };
  const fixedItems = fixed.map(fixedItem);
  for (const it of fixedItems) addItem(it);

  // поток (объединённое занятие нескольких групп) — только если он уже стоит в расписании; новые потоки не создаём
  const stream = (a, b) => (a.fixed || b.fixed) && a.subject === b.subject && a.s === b.s && a.room === b.room;
  const clash = (a, b) => overlaps(a.s, a.e, b.s, b.e) && !(a.groupId !== b.groupId && stream(a, b));
  function teacherCost(tid, day) {
    const items = tItems(tid, day);
    if (!items.length) return 0;
    const t = teachersById.get(tid) || {};
    let c = 0;
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (a.fixed && b.fixed) continue;
      if (clash(a, b)) c += H;
    }
    if (availOf(t, +day)) for (const x of items) if (!x.fixed && !canTeach(t, +day, x.s, x.e)) c += H;
    // поток (одно занятие у нескольких групп) считаем один раз
    const uniq = [];
    let pairs = 0;
    for (const x of items) if (!uniq.some((y) => y.s === x.s && y.subject === x.subject && y.room === x.room)) { uniq.push(x); pairs += x.whole ? 3 : 1; }
    if (uniq.length > 1) uniq.sort((a, b) => a.s - b.s);
    const max = t.maxPerDay || settings.defaultMaxPerDay || 4;
    if (pairs > max) c += (pairs - max) * 60;
    if (settings.teacherCompact !== false && uniq.length === 1 && !uniq[0].whole) c += 4; // не вызывать преподавателя ради одной пары
    for (let i = 1; i < uniq.length; i++) { const gap = uniq[i].s - uniq[i - 1].e; if (gap > 30) c += Math.min(6, Math.round(gap / 90)) * 6; }
    return c;
  }
  function roomCost(room, day) {
    if (SHARED_ROOM.test(room)) return 0;
    const items = rItems(room, day);
    let c = 0;
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (a.groupId === b.groupId || !overlaps(a.s, a.e, b.s, b.e)) continue;
      if (stream(a, b) && a.teacherIds.some((t) => b.teacherIds.includes(t))) continue;
      if (a.fixed && b.fixed) continue;
      c += H * 0.6;
    }
    return c;
  }

  // ---------- 3. дни П/О (весь день) ----------
  const G = new Map(); // состояние групп
  for (const g of dir.groups) {
    if (!scope.has(g.id)) continue;
    const S = slotsOf(g).length;
    const blocked = new Set(g.offDays || []);
    for (const l of fixed) if (l.groupId === g.id && l.allDay) blocked.add(l.day);
    const fx = new Map(); // день → занятые закреплёнными номера пар
    for (const it of fixedItems) if (it.groupId === g.id && !it.whole && it.idx >= 0) { if (!fx.has(it.day)) fx.set(it.day, new Set()); fx.get(it.day).add(it.idx); }
    const lim = [0, 1, 2, 3, 4, 5].map((d) => { const l = (g.limits || [])[d] || {}; const max = Math.min(S, +l.max || MAXP); return { max, min: Math.min(+l.min || MINP, max) }; });
    const free = days.filter((d) => !blocked.has(d));
    // мест впритык: если П/О займёт самые «ёмкие» дни, пары не поместятся — тогда П/О ставим в сокращённые дни в первую очередь
    const mine = units.filter((u) => u.groupId === g.id), nWhole = mine.filter((u) => u.whole).length, sub2 = mine.filter((u) => !u.whole && u.subgroup === 2).length;
    const caps = free.map((d) => lim[d].max).sort((a, b) => a - b);
    const tight = nWhole > 0 && mine.length - nWhole - sub2 + [...fx.values()].reduce((n, x) => n + x.size, 0) > caps.slice(0, Math.max(0, caps.length - nWhole)).reduce((n, x) => n + x, 0);
    G.set(g.id, { g, S, lim, free, fx, tight, sus: [], day: new Map(), wholeDays: [] });
  }
  const minD = (st, d) => st.lim[d].min, maxD = (st, d) => Math.max(st.lim[d].max, (st.fx.get(d) || new Set()).size);
  const wholeItems = new Map();
  const wholeUnits = units.filter((u) => u.whole);
  const wHard = (u, day, skip = null) => {
    const sp = groupSpan(groupsById.get(u.groupId), lm);
    let c = 0;
    for (const t of u.teacherIds) {
      if (!canTeach(teachersById.get(t), day, sp.s, sp.e)) c++;
      for (const x of tItems(t, day)) if (x.unit !== u && x.unit !== skip && overlaps(x.s, x.e, sp.s, sp.e)) c++;
    }
    return c;
  };
  const wCost = (u, day) => {
    const st = G.get(u.groupId);
    let c = wHard(u, day) * H;
    if (u.rules.length && !slotAllowed(u.rules, day, -1)) c += H * 0.8;
    if (u.pref && u.pref.day !== day) c += 15;
    if ((st.fx.get(day) || new Set()).size) c += H; // в этот день у группы закреплены пары
    if (wholeUnits.some((x) => x !== u && x.groupId === u.groupId && x.day != null && Math.abs(x.day - day) === 1)) c += 3; // П/О лучше не подряд
    c += st.lim[day].max * (st.tight ? 20 : 1); // П/О охотнее в сокращённый день: полные дни оставляем парам
    return c;
  };
  const putWhole = (u, day) => {
    const sp = groupSpan(groupsById.get(u.groupId), lm);
    const it = { fixed: false, unit: u, groupId: u.groupId, day, s: sp.s, e: sp.e, idx: -1, whole: true, subject: u.subject, subgroup: 0, room: u.room, teacherIds: u.teacherIds };
    u.day = day; wholeItems.set(u.id, it); addItem(it);
  };
  const dropWhole = (u) => { const it = wholeItems.get(u.id); if (it) remItem(it); wholeItems.delete(u.id); u.day = null; };
  const dayOpts = (u) => {
    const st = G.get(u.groupId);
    const taken = new Set(wholeUnits.filter((x) => x !== u && x.groupId === u.groupId && x.day != null).map((x) => x.day));
    const plan = Array.isArray(st.g.trainDays) ? st.g.trainDays : null;
    return st.free.filter((d) => !taken.has(d) && (!plan || plan.includes(d)));
  };
  const bestDay = (u) => { let best = null, bc = Infinity; for (const d of dayOpts(u)) { const c = wCost(u, d) + rand(); if (c < bc) { bc = c; best = d; } } return best; };
  // сначала — у кого меньше вариантов; потом несколько проходов «переставить конфликтный день»
  const order0 = [...wholeUnits].sort((a, b) => dayOpts(a).length - dayOpts(b).length || b.teacherIds.length - a.teacherIds.length || rand() - 0.5);
  for (const u of order0) { const d = bestDay(u); if (d == null) u.whyNot = 'нет свободного дня для П/О'; else putWhole(u, d); }
  for (let pass = 0; pass < 200; pass++) {
    const bad = wholeUnits.filter((u) => u.day != null && wHard(u, u.day) > 0);
    if (!bad.length) break;
    const u = bad[(rand() * bad.length) | 0], from = u.day;
    // переставить сам день или потеснить день другой группы того же мастера
    const rivals = u.teacherIds.flatMap((t) => tItems(t, from)).map((x) => x.unit).filter((x) => x && x.whole && x !== u);
    const v = rivals.length && rand() < 0.5 ? rivals[(rand() * rivals.length) | 0] : u;
    const old = v.day; dropWhole(v);
    const d = rand() < 0.15 ? (() => { const o = dayOpts(v); return o[(rand() * o.length) | 0]; })() : bestDay(v);
    putWhole(v, d == null ? old : d);
  }
  for (const u of wholeUnits) if (u.day != null && wHard(u, u.day) > 0) { // мастер занят или не приходит — не ставим с ошибкой
    const away = u.teacherIds.every((t) => { const sp = groupSpan(groupsById.get(u.groupId), lm); return dayOpts(u).every((d) => !canTeach(teachersById.get(t), d, sp.s, sp.e)); });
    dropWhole(u); u.whyNot = away ? 'мастер не приходит в учебные дни группы (явка)' : 'мастер занят во все подходящие дни';
  }
  for (const u of wholeUnits) if (u.day == null) unplaced.push({ ...u, reason: u.whyNot || 'нет свободного дня для П/О' }); else G.get(u.groupId).wholeDays.push(u.day);

  // ---------- 4. пары: места-«слоты» (подгруппы 1 и 2 — в одной паре) ----------
  const SUs = [];
  for (const [gid, st] of G) {
    const us = units.filter((u) => !u.whole && u.groupId === gid);
    const s1 = us.filter((u) => u.subgroup === 1), s2 = us.filter((u) => u.subgroup === 2), rest = us.filter((u) => u.subgroup !== 1 && u.subgroup !== 2);
    const sus = rest.map((u) => [u]);
    // пары подгрупп: сначала одинаковый предмет, потом любые
    const okPair = (a, b) => !a.teacherIds.some((t) => b.teacherIds.includes(t));
    for (const a of s1) { const k = s2.findIndex((b) => b.subject === a.subject && okPair(a, b)); if (k >= 0) sus.push([a, s2.splice(k, 1)[0]]); else sus.push([a]); }
    for (let i = sus.length - 1; i >= 0; i--) if (sus[i].length === 1 && sus[i][0].subgroup === 1) { const k = s2.findIndex((b) => okPair(sus[i][0], b)); if (k >= 0) sus[i].push(s2.splice(k, 1)[0]); }
    for (const b of s2) sus.push([b]);
    st.sus = sus.map((ls) => ({ id: uid('S'), groupId: gid, ls, day: -1, idx: -1 }));
  }

  // ---------- 5. сколько пар в какой день ----------
  // Точный перебор (динамика по дням): сумма пар = сколько нужно, в каждом дне 0 или от минимума до максимума.
  // Короткий день (меньше минимума) — только если иначе число пар не разложить: 5 пар → 3 + 2, 2 пары → один день.
  const dense = (options.dayShape || settings.dayShape) === 'dense';
  for (const [, st] of G) {
    const pairDays = st.free.filter((d) => !st.wholeDays.includes(d));
    const fxIn = (d) => [...(st.fx.get(d) || new Set())].filter((i) => i < st.S);
    const span = (d) => { const F = fxIn(d); return F.length ? Math.max(...F) - Math.min(...F) + 1 : 0; };
    const target = new Map(pairDays.map((d) => [d, fxIn(d).length]));
    for (const su of st.sus) { const u = su.ls.find((x) => x.pref); if (u && target.has(u.pref.day)) target.set(u.pref.day, target.get(u.pref.day) + 1); }
    const keep = mode === 'fill' && st.sus.some((su) => su.ls.some((u) => u.pref));
    const fixedN = pairDays.reduce((s, d) => s + fxIn(d).length, 0);
    const want = st.sus.length + fixedN;
    const cost = (d, n) => {
      const F = fxIn(d), lo = minD(st, d);
      if (n < F.length) return Infinity;
      if (!n) return keep ? target.get(d) * 3 : 0;
      let c = d === 5 ? 1.5 : 0;
      if (n < span(d)) c += 5000; // между закреплёнными останется окно
      if (n < lo) c += 400 * (lo - n);
      if (F.length && n < Math.max(...F) + 1) c += 30; // день начнётся не с 1-й пары
      c += dense ? 6 : (n - lo) * 0.9; // плотно — меньше учебных дней, ровно — больше дней по минимуму
      if (keep) c += Math.abs(n - target.get(d)) * 3;
      return c;
    };
    // best[t] = [стоимость, [n по дням]]
    let best = new Map([[0, [0, []]]]);
    for (const d of pairDays) {
      const next = new Map();
      for (const [t, [c, ns]] of best) for (let n = 0; n <= maxD(st, d); n++) {
        const cc = c + cost(d, n); if (cc === Infinity || t + n > want) continue;
        const cur = next.get(t + n);
        if (!cur || cc < cur[0]) next.set(t + n, [cc, [...ns, n]]);
      }
      best = next;
    }
    const T = Math.max(-1, ...best.keys());
    const ns = T >= 0 ? best.get(T)[1] : pairDays.map((d) => fxIn(d).length);
    let cap = 0;
    pairDays.forEach((d, i) => {
      const len = ns[i]; if (!len) return;
      const F = fxIn(d);
      // блок — с 1-й пары, но так, чтобы закрыть закреплённые
      const start = F.length ? Math.max(0, Math.min(Math.max(...F) - len + 1, st.S - len)) : 0;
      st.day.set(d, { start, n: len });
      for (let k = start; k < start + len; k++) if (!F.includes(k)) cap++;
    });
    // лишние занятия — в «не поместилось», сначала те, кто меньше отстаёт
    const sus = [...st.sus].sort((a, b) => b.ls.reduce((s, u) => s + u.lag, 0) - a.ls.reduce((s, u) => s + u.lag, 0));
    if (sus.length > cap) {
      const mx = Math.max(0, ...pairDays.map((d) => maxD(st, d)));
      for (const su of sus.slice(cap)) for (const u of su.ls) unplaced.push({ ...u, reason: pairDays.length ? `не хватает мест у группы (не больше ${mx} пар в день)` : 'у группы нет учебных дней на этой неделе' });
      st.sus = sus.slice(0, cap);
    }
  }

  // ---------- 6. начальная раскладка ----------
  const itemsOf = new Map(); // su.id → [items]
  const times = new Map(); // группа → время пар (в минутах); считаем один раз
  const timeOf = (g, idx) => {
    let a = times.get(g); if (!a) times.set(g, a = slotsOf(g).map((t) => { const end = slotEnd(g, t, lm); return { start: t, end, s: toMin(t), e: toMin(end) }; }));
    return a[idx];
  };
  const placeSU = (su, day, idx) => {
    su.day = day; su.idx = idx;
    const g = groupsById.get(su.groupId); const tm = timeOf(g, idx);
    const its = su.ls.map((u) => ({ fixed: false, su, unit: u, groupId: su.groupId, day, s: tm.s, e: tm.e, idx, whole: false, subject: u.subject, subgroup: u.subgroup, room: u.room, teacherIds: u.teacherIds }));
    itemsOf.set(su.id, its); for (const it of its) addItem(it);
  };
  const unplaceSU = (su) => { for (const it of itemsOf.get(su.id) || []) remItem(it); itemsOf.delete(su.id); su.day = -1; su.idx = -1; };
  const freePos = (st) => {
    const out = [];
    for (const [d, b] of st.day) for (let i = b.start; i < b.start + b.n; i++) if (!(st.fx.get(d) || new Set()).has(i)) out.push({ day: d, idx: i });
    return out;
  };
  for (const st of G.values()) {
    const pos = freePos(st);
    const taken = new Set();
    const key = (p) => p.day + '|' + p.idx;
    const g = st.g;
    // сначала — на прежние места
    for (const su of st.sus) {
      const pr = su.ls.map((u) => u.pref).find(Boolean);
      if (!pr) continue;
      const idx = slotsOf(g).indexOf(pr.start);
      const p = pos.find((x) => x.day === pr.day && x.idx === idx && !taken.has(key(x)));
      if (p) { taken.add(key(p)); placeSU(su, p.day, p.idx); }
    }
    const rest = pos.filter((p) => !taken.has(key(p))).sort(() => rand() - 0.5);
    for (const su of st.sus) if (su.day < 0) { const p = rest.pop(); if (p) placeSU(su, p.day, p.idx); }
  }

  // ---------- 7. стоимость ----------
  const groupCost = (gid, day) => {
    const st = G.get(gid); if (!st) return 0;
    const sus = st.sus.filter((x) => x.day === +day);
    let c = 0;
    const cnt = {};
    for (const su of sus) for (const u of su.ls) {
      cnt[u.subject] = (cnt[u.subject] || 0) + 1 / su.ls.length;
      if (u.rules.length && !slotAllowed(u.rules, +day, su.idx)) c += H * 0.8;
      if (u.pref && (u.pref.day !== +day || slotsOf(st.g)[su.idx] !== u.pref.start)) c += 10;
    }
    for (const v of Object.values(cnt)) if (v > maxSame) c += (v - maxSame) * 45;
    // одинаковые предметы лучше рядом («пара по 2 часа»), а не через пару
    const bl = st.day.get(+day); if (bl) c += bl.start * 25;
    return c;
  };
  const getCost = (c) => {
    if (c.cost < 0) c.cost = c.kind === 0 ? teacherCost(c.id, c.day) : c.kind === 1 ? roomCost(c.id, c.day) : groupCost(c.id, c.day);
    return c.cost;
  };
  const cellsSU = (su, day, out) => { out.add(GC.at(su.groupId, day)); for (const u of su.ls) { for (const t of u.teacherIds) out.add(TC.at(t, day)); if (u.room) out.add(RC.at(u.room, day)); } };
  const totalCost = () => {
    let c = 0;
    for (const K of [TC, RC]) for (const row of K.m.values()) for (const x of row) c += getCost(x);
    for (const [gid, st] of G) for (const d of st.day.keys()) c += getCost(GC.at(gid, d));
    return c;
  };
  const costStart = totalCost();

  // ---------- 8. отжиг ----------
  const allSU = [...G.values()].flatMap((st) => st.sus.filter((x) => x.day >= 0));
  const groupsWithSU = [...G.values()].filter((st) => st.sus.some((x) => x.day >= 0));
  const hardOfSU = (su) => {
    let c = 0;
    for (const it of itemsOf.get(su.id) || []) {
      for (const t of it.teacherIds) {
        for (const x of tItems(t, it.day)) if (x !== it && x.su !== su && clash(x, it)) c++;
        if (!canTeach(teachersById.get(t), it.day, it.s, it.e)) c += 2;
      }
      if (it.room && !SHARED_ROOM.test(it.room)) for (const x of rItems(it.room, it.day)) if (x !== it && x.groupId !== it.groupId && overlaps(x.s, x.e, it.s, it.e) && !(stream(x, it) && x.teacherIds.some((t) => it.teacherIds.includes(t)))) c++;
    }
    return c;
  };
  // выполнить ход: moves = [[su, day, idx]...], blocks = [[st, day, {start,n}]...]; вернуть откат
  const doMove = (moves, blocks) => {
    const keys = new Set();
    const back = moves.map(([su]) => [su, su.day, su.idx]);
    const bBack = blocks.map(([st, d]) => [st, d, { ...st.day.get(d) }]);
    for (const [su, d] of moves) { cellsSU(su, su.day, keys); cellsSU(su, d, keys); }
    for (const [st, d] of blocks) keys.add(GC.at(st.g.id, d));
    let before = 0; for (const k of keys) before += getCost(k);
    for (const [su] of moves) unplaceSU(su);
    for (const [st, d, b] of blocks) { st.day.set(d, b); GC.at(st.g.id, d).cost = -1; }
    for (const [su, d, i] of moves) placeSU(su, d, i);
    let after = 0; for (const k of keys) after += getCost(k);
    const undo = () => {
      for (const [su] of moves) unplaceSU(su);
      for (const [st, d, b] of bBack) { st.day.set(d, b); GC.at(st.g.id, d).cost = -1; }
      for (const [su, d, i] of back) if (d >= 0) placeSU(su, d, i);
    };
    return { d: after - before, undo };
  };
  const suAt = (st, day, idx) => st.sus.find((x) => x.day === day && x.idx === idx);
  const isFx = (st, day, idx) => (st.fx.get(day) || new Set()).has(idx);
  // ход «перенос крайней пары»: из дня A (n>min) в день B (n<max)
  const resizeMove = (st) => {
    const ds = [...st.day.keys()];
    const A = ds.filter((d) => st.day.get(d).n > minD(st, d)), B = ds.filter((d) => st.day.get(d).n < maxD(st, d));
    if (!A.length || !B.length) return null;
    const a = A[(rand() * A.length) | 0], b = B[(rand() * B.length) | 0];
    if (a === b) return null;
    const ba = st.day.get(a), bb = st.day.get(b);
    let fromIdx, na;
    if (!isFx(st, a, ba.start + ba.n - 1)) { fromIdx = ba.start + ba.n - 1; na = { start: ba.start, n: ba.n - 1 }; }
    else if (!isFx(st, a, ba.start)) { fromIdx = ba.start; na = { start: ba.start + 1, n: ba.n - 1 }; }
    else return null;
    let toIdx, nb;
    if (bb.start + bb.n < st.S) { toIdx = bb.start + bb.n; nb = { start: bb.start, n: bb.n + 1 }; }
    else if (bb.start > 0) { toIdx = bb.start - 1; nb = { start: bb.start - 1, n: bb.n + 1 }; }
    else return null;
    const su = suAt(st, a, fromIdx); if (!su) return null;
    return doMove([[su, b, toIdx]], [[st, a, na], [st, b, nb]]);
  };
  // ход «сдвиг дня»: короткий день на пару позже/раньше
  const shiftMove = (st) => {
    const ds = [...st.day.keys()].filter((d) => !(st.fx.get(d) || new Set()).size);
    if (!ds.length) return null;
    const d = ds[(rand() * ds.length) | 0], b = st.day.get(d);
    const dir0 = rand() < 0.5 ? -1 : 1;
    const ns = b.start + dir0;
    if (ns < 0 || ns + b.n > st.S) return null;
    const sus = st.sus.filter((x) => x.day === d);
    return doMove(sus.map((su) => [su, d, su.idx + dir0]), [[st, d, { start: ns, n: b.n }]]);
  };
  const T0 = options.t0 || 120, T1 = 0.05;
  let hot = [], gainAt = 0;
  if (allSU.length) for (let it = 0; it < iterations; it++) {
    const T = T0 * Math.pow(T1 / T0, it / iterations);
    if (it % 2000 === 0) {
      hot = allSU.filter((x) => x.day >= 0 && hardOfSU(x) > 0);
      if (T < 3 && !hot.length && it - gainAt > 8000) break; // накладок нет и улучшать больше нечего
    }
    const r = rand();
    let res = null;
    if (r < 0.72) {
      const su = hot.length && rand() < 0.5 ? hot[(rand() * hot.length) | 0] : allSU[(rand() * allSU.length) | 0];
      if (su.day < 0) continue;
      const st = G.get(su.groupId);
      const mates = st.sus.filter((x) => x.day >= 0 && x !== su);
      if (!mates.length) continue;
      const v = mates[(rand() * mates.length) | 0];
      if (v.day === su.day && v.idx === su.idx) continue;
      res = doMove([[su, v.day, v.idx], [v, su.day, su.idx]], []);
    } else {
      const pick = hot.length && rand() < 0.5 ? G.get(hot[(rand() * hot.length) | 0].groupId) : groupsWithSU[(rand() * groupsWithSU.length) | 0];
      if (!pick) continue;
      res = r < 0.92 ? resizeMove(pick) : shiftMove(pick);
      if (!res) continue;
    }
    if (res.d < 0) gainAt = it;
    if (res.d <= 0 || rand() < Math.exp(-res.d / T)) continue;
    res.undo();
  }

  const hardAfterAnneal = allSU.filter((x) => x.day >= 0 && hardOfSU(x) > 0).length; const costAnneal = totalCost();
  // ---------- 9. кабинет при конфликте ----------
  const busyRoom = (room, it) => rItems(room, it.day).some((x) => x !== it && x.groupId !== it.groupId && overlaps(x.s, x.e, it.s, it.e) && !(stream(x, it) && x.teacherIds.some((t) => it.teacherIds.includes(t))));
  const roomPool = (dir.rooms || []).filter((r) => r.name && !SHARED_ROOM.test(r.name) && r.isAvailable !== false && !r.shared).map((r) => r.name);
  for (const su of allSU) {
    for (const it of itemsOf.get(su.id) || []) {
      const u = it.unit;
      if (u.room && !SHARED_ROOM.test(u.room) && !busyRoom(u.room, it)) continue;
      if (u.room && SHARED_ROOM.test(u.room)) continue;
      const g = groupsById.get(u.groupId) || {}; const t = teachersById.get(u.teacherIds[0]) || {};
      for (const r of [g.homeRoom, t.room, ...(u.roomFixed ? roomPool : [])].filter(Boolean)) {
        if (!busyRoom(r, it)) { const d = su.day, i = su.idx; unplaceSU(su); u.room = r; placeSU(su, d, i); break; }
      }
    }
  }

  // ---------- 10. ремонт: что осталось с жёстким конфликтом ----------
  // Правило ремонта: окно не оставляем никогда. Снятую пару пробуем вернуть в любой день, переставив пары этого дня;
  // не получилось — «не поместилось» с причиной.
  const strictRooms = !!settings.strictRooms;
  const hardT = (su) => { // преподаватель и явка (кабинет — только в строгом режиме)
    let c = 0;
    for (const it of itemsOf.get(su.id) || []) for (const t of it.teacherIds) {
      for (const x of tItems(t, it.day)) if (x !== it && x.su !== su && clash(x, it)) c++;
      if (!canTeach(teachersById.get(t), it.day, it.s, it.e)) c += 2;
    }
    return c;
  };
  const hard = (su) => (strictRooms ? hardOfSU(su) : hardT(su));
  const fits = (su, day, idx) => { // можно ли поставить занятие в эту пару без жёстких конфликтов (само оно сейчас снято)
    const tm = timeOf(groupsById.get(su.groupId), idx);
    return su.ls.every((u) => u.teacherIds.every((t) => canTeach(teachersById.get(t), day, tm.s, tm.e)
      && !tItems(t, day).some((x) => clash(x, { groupId: su.groupId, s: tm.s, e: tm.e, subject: u.subject, room: u.room })))
      && !(strictRooms && u.room && !SHARED_ROOM.test(u.room) && rItems(u.room, day).some((x) => x.groupId !== su.groupId && overlaps(x.s, x.e, tm.s, tm.e))));
  };
  const softAt = (su, day, idx) => su.ls.reduce((c, u) => c + (u.rules.length && !slotAllowed(u.rules, day, idx) ? 50 : 0) + (u.pref && (u.pref.day !== day || slotsOf(groupsById.get(u.groupId))[idx] !== u.pref.start) ? 1 : 0), 0);
  // Разложить занятия list в день подряд, без окон и без конфликтов. Возвращает true, если получилось.
  const packDay = (st, day, list) => {
    const F = [...(st.fx.get(day) || new Set())].filter((i) => i < st.S);
    const len = list.length + F.length;
    if (len > maxD(st, day)) return false;
    const was = st.sus.filter((x) => x.day === day).map((x) => [x, x.idx]);
    const others = list.filter((x) => x.day >= 0 && x.day !== day).map((x) => [x, x.day, x.idx]);
    for (const [x] of was) unplaceSU(x);
    for (const [x] of others) unplaceSU(x);
    let best = null, bc = Infinity;
    for (let start = 0; start + len <= st.S; start++) {
      if (F.some((i) => i < start || i >= start + len)) continue;
      const pos = []; for (let i = start; i < start + len; i++) if (!F.includes(i)) pos.push(i);
      const usedL = new Set(), cur = [];
      const rec = (k, c) => {
        if (c >= bc) return;
        if (k === pos.length) { bc = c; best = { start, map: [...cur] }; return; }
        for (const su of list) { if (usedL.has(su) || !fits(su, day, pos[k])) continue; usedL.add(su); cur.push([su, pos[k]]); rec(k + 1, c + softAt(su, day, pos[k])); cur.pop(); usedL.delete(su); }
      };
      rec(0, start * 25);
    }
    if (!best) {
      for (const [x, i] of was) placeSU(x, day, i);
      for (const [x, d, i] of others) placeSU(x, d, i);
      return false;
    }
    if (len) st.day.set(day, { start: best.start, n: len }); else st.day.delete(day);
    for (const [su, i] of best.map) placeSU(su, day, i);
    GC.at(st.g.id, day).cost = -1;
    return true;
  };
  const inDay = (st, d) => st.sus.filter((x) => x.day === d);
  const reasonOf = (su) => {
    const st = G.get(su.groupId);
    const ds = [...st.day.keys()];
    let away = 0, busy = 0, n = 0;
    for (const d of ds) for (let i = 0; i < st.S; i++) {
      n++; const tm = timeOf(st.g, i);
      for (const u of su.ls) for (const t of u.teacherIds) {
        if (!canTeach(teachersById.get(t), d, tm.s, tm.e)) { away++; continue; }
        if (tItems(t, d).some((x) => x.su !== su && clash(x, { groupId: su.groupId, s: tm.s, e: tm.e, subject: u.subject, room: u.room }))) busy++;
      }
    }
    if (n && away >= n) return 'преподаватель не приходит в учебные дни группы (явка)';
    if (n && away + busy >= n) return 'преподаватель занят или не приходит во все пары группы';
    return 'нельзя поставить без окна или накладки преподавателя';
  };
  // снять занятие и закрыть место, при необходимости сняв ещё крайние
  const removed = [];
  const takeOut = (su) => {
    const st = G.get(su.groupId), day = su.day;
    unplaceSU(su); removed.push(su);
    for (let guard = 0; guard < 8; guard++) {
      const list = inDay(st, day);
      if (packDay(st, day, list)) return;
      // подряд не складывается — снимаем ту, без которой день складывается (или крайнюю)
      const cand = [...list].sort((a, b) => b.idx - a.idx);
      const v = cand.find((x) => { const d0 = x.day, i0 = x.idx; unplaceSU(x); const ok = packDay(st, day, inDay(st, day)); if (!ok) placeSU(x, d0, i0); return ok; });
      if (v) { removed.push(v); return; }
      if (!cand.length) { return; }
      unplaceSU(cand[0]); removed.push(cand[0]);
    }
  };
  for (let guard = 0; guard < allSU.length + 5; guard++) {
    let worst = null, wc = 0;
    for (const su of allSU) { if (su.day < 0) continue; const c = hard(su); if (c > wc) { wc = c; worst = su; } }
    if (!worst) break;
    const st = G.get(worst.groupId), day = worst.day;
    if (packDay(st, day, inDay(st, day))) continue; // хватило перестановки внутри дня
    takeOut(worst);
  }
  // вернуть снятые: в день, где есть место; иначе — обменом с другим днём; иначе — открыть новый день двумя-тремя снятыми
  const tryBack = (su) => {
    const st = G.get(su.groupId);
    const ds = [...st.day.keys()].sort((a, b) => st.day.get(a).n - st.day.get(b).n);
    for (const d of ds) if (st.day.get(d).n < maxD(st, d) && packDay(st, d, [...inDay(st, d), su])) return true;
    for (const d of ds) for (const v of inDay(st, d)) {
      const list = [...inDay(st, d).filter((x) => x !== v), su];
      const vi = v.idx; unplaceSU(v);
      if (packDay(st, d, list)) {
        for (const d2 of ds) if (d2 !== d && st.day.get(d2).n < maxD(st, d2) && packDay(st, d2, [...inDay(st, d2), v])) return true;
        unplaceSU(su); // не вышло — вернуть как было
        if (packDay(st, d, [...inDay(st, d), v])) continue;
        removed.push(v); return false;
      }
      placeSU(v, d, vi);
    }
    return false;
  };
  let queue = removed.splice(0), lost = [];
  const removedRepair = queue.length;
  for (let pass = 0; pass < 3 && queue.length; pass++) {
    const next = [];
    for (const su of queue) if (su.day < 0 && !tryBack(su)) next.push(su);
    queue = [...next, ...removed.splice(0)];
  }
  lost = queue;
  // свободный день у группы: если снятых хватает на полноценный день — открываем его
  for (const st of G.values()) {
    const mine = lost.filter((x) => x.groupId === st.g.id);
    if (!mine.length) continue;
    for (const d of st.free) {
      if (st.day.has(d) || st.wholeDays.includes(d)) continue;
      const pool = mine.filter((x) => x.day < 0);
      if (pool.length < minD(st, d)) break;
      for (let k = Math.min(pool.length, maxD(st, d)); k >= minD(st, d); k--) { st.day.set(d, { start: 0, n: 0 }); if (packDay(st, d, pool.slice(0, k))) break; st.day.delete(d); }
    }
  }
  // день, начинающийся не с 1-й пары, — попробовать вернуть к началу смены
  for (const st of G.values()) for (const [d, b] of [...st.day]) if (b.start > 0 && !(st.fx.get(d) || new Set()).size) packDay(st, d, inDay(st, d));
  for (const su of lost) if (su.day < 0) { const reason = reasonOf(su); for (const u of su.ls) unplaced.push({ ...u, reason }); }

  // ---------- 11. результат ----------
  const created = [];
  for (const u of wholeUnits) {
    if (u.day == null) continue;
    created.push({ id: u.id, groupId: u.groupId, day: u.day, start: null, end: null, pair: 0, allDay: true, subject: u.subject, subjectFull: u.subjectFull, kind: u.kind, teacherIds: u.teacherIds, room: u.room, subgroup: 0, loadRowId: rowsById.has(u.aid) ? u.aid : null, locked: false, source: 'auto' });
  }
  for (const su of allSU) {
    if (su.day < 0) continue;
    const g = groupsById.get(su.groupId); const tm = timeOf(g, su.idx);
    for (const u of su.ls) created.push({ id: u.id, groupId: u.groupId, day: su.day, start: tm.start, end: tm.end, pair: su.idx + 1, subject: u.subject, subjectFull: u.subjectFull, kind: u.kind, teacherIds: u.teacherIds, room: u.room, subgroup: u.subgroup, loadRowId: rowsById.has(u.aid) ? u.aid : null, locked: false, source: 'auto' });
  }
  const out = [...fixed, ...created];
  // проверка структуры: окна, короткие и длинные дни у групп в работе
  let windows = 0, shortDays = 0, longDays = 0;
  const dayInfo = [];
  for (const [gid, st] of G) {
    for (const d of days) {
      const ls = out.filter((l) => l.groupId === gid && l.day === d);
      if (!ls.length || ls.some((l) => l.allDay)) continue;
      const idx = [...new Set(ls.map((l) => slotsOf(st.g).indexOf(l.start)).filter((x) => x >= 0))];
      if (!idx.length) continue;
      const mn = Math.min(...idx), mx = Math.max(...idx);
      const holes = mx - mn + 1 - idx.length;
      windows += holes;
      if (idx.length < minD(st, d)) shortDays++;
      if (idx.length > st.lim[d].max) longDays++;
      if (holes || idx.length < minD(st, d) || idx.length > st.lim[d].max) dayInfo.push({ groupId: gid, day: d, pairs: idx.length, windows: holes });
    }
  }
  const summary = new Map();
  for (const u of unplaced) {
    const k = u.aid + '|' + u.reason;
    if (!summary.has(k)) summary.set(k, { assignmentId: u.aid, groupId: u.groupId, subject: u.subject, teacherIds: u.teacherIds, reason: u.reason, whole: u.whole, count: 0 });
    summary.get(k).count++;
  }
  return {
    lessons: out,
    created: created.length, kept: fixed.length, removed: lessons.length - fixed.length,
    unplaced: [...summary.values()], extra,
    stats: { costStart: Math.round(costStart), costEnd: Math.round(totalCost()), iterations, ms: Date.now() - t0, units: units.length, hardAfterAnneal, costAnneal: Math.round(costAnneal), removedRepair, windows, shortDays, longDays, minPairs: MINP, maxPairs: MAXP, badDays: dayInfo.slice(0, 40) },
  };
}
