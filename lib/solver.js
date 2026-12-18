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
// Мягко: ≤ N одинаковых предметов в день, лимит пар преподавателя, окна у преподавателя,
// правила предметов, «оставить как было» (режим дозаполнения).
import { toMin, rng, uid, overlaps } from './util.js';
import { groupSpan, slotEnd } from './bells.js';
import { canTeach } from './avail.js';
import { subjectRulesFor, slotAllowed, ruleRoom } from './rules.js';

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
    const lockedCnt = lessons.filter((l) => l.locked && rowOf(l) === a && !!l.allDay === whole).length;
    const need = Math.max(0, countOf(a) - lockedCnt);
    for (const l of existing) used.add(l.id);
    // в режиме дозаполнения прежнее место урока — «пожелание» (держим, если не мешает)
    const prefs = mode === 'fill' ? existing.slice(0, need).map((l) => ({ day: l.day, start: l.start })) : [];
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
    if (!u.room && u.rules.length) u.room = ruleRoom(u.rules);
  }

  // ---------- 2. занятость (преподаватели, кабинеты) ----------
  const td = new Map(), rd = new Map(), gdc = new Map(), cache = new Map();
  const push = (m, k, it) => { if (!m.has(k)) m.set(k, []); m.get(k).push(it); cache.delete((m === td ? 't|' : 'r|') + k); };
  const pull = (m, k, it) => { const a = m.get(k); const i = a ? a.indexOf(it) : -1; if (i >= 0) a.splice(i, 1); cache.delete((m === td ? 't|' : 'r|') + k); };
  const addItem = (it) => { for (const t of it.teacherIds) push(td, t + '|' + it.day, it); if (it.room && !it.practice) push(rd, it.room + '|' + it.day, it); cache.delete('g|' + it.groupId + '|' + it.day); };
  const remItem = (it) => { for (const t of it.teacherIds) pull(td, t + '|' + it.day, it); if (it.room && !it.practice) pull(rd, it.room + '|' + it.day, it); cache.delete('g|' + it.groupId + '|' + it.day); };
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
    const items = td.get(tid + '|' + day) || [];
    const t = teachersById.get(tid) || {};
    let c = 0;
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (a.fixed && b.fixed) continue;
      if (clash(a, b)) c += H;
    }
    c += H * items.filter((x) => !x.fixed && !canTeach(t, +day, x.s, x.e)).length;
    const uniq = [...new Map(items.map((x) => [x.s + '|' + x.subject + '|' + x.room, x])).values()].sort((a, b) => a.s - b.s);
    const pairs = uniq.reduce((s, x) => s + (x.whole ? 3 : 1), 0);
    const max = t.maxPerDay || settings.defaultMaxPerDay || 4;
    if (pairs > max) c += (pairs - max) * 60;
    for (let i = 1; i < uniq.length; i++) { const gap = uniq[i].s - uniq[i - 1].e; if (gap > 30) c += Math.min(6, Math.round(gap / 90)) * 6; }
    return c;
  }
  function roomCost(room, day) {
    if (SHARED_ROOM.test(room)) return 0;
    const items = rd.get(room + '|' + day) || [];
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
    G.set(g.id, { g, S, maxD: Math.min(MAXP, S), minD: Math.min(MINP, S, MAXP), free: days.filter((d) => !blocked.has(d)), fx, sus: [], day: new Map(), wholeDays: [] });
  }
  const wholeItems = new Map();
  const wholeUnits = units.filter((u) => u.whole);
  const wCost = (u, day) => {
    const g = groupsById.get(u.groupId); const sp = groupSpan(g, lm);
    let c = 0;
    for (const t of u.teacherIds) {
      if (!canTeach(teachersById.get(t), day, sp.s, sp.e)) c += H;
      for (const x of td.get(t + '|' + day) || []) if (overlaps(x.s, x.e, sp.s, sp.e) && !(x.whole && x.subject === u.subject)) c += H;
    }
    if (u.rules.length && !slotAllowed(u.rules, day, -1)) c += H * 0.8;
    if (u.pref && u.pref.day !== day) c += 15;
    return c;
  };
  for (const u of wholeUnits.sort((a, b) => b.teacherIds.length - a.teacherIds.length || rand() - 0.5)) {
    const st = G.get(u.groupId);
    const opts = st.free.filter((d) => !st.wholeDays.includes(d));
    if (!opts.length) { unplaced.push({ ...u, reason: 'нет свободного дня для П/О' }); continue; }
    // спред: П/О лучше не подряд и ближе к середине недели — мелкий бонус
    let best = null, bc = Infinity;
    for (const d of opts) { const c = wCost(u, d) + (st.wholeDays.some((x) => Math.abs(x - d) === 1) ? 3 : 0) + rand(); if (c < bc) { bc = c; best = d; } }
    st.wholeDays.push(best); u.day = best;
    const sp = groupSpan(st.g, lm);
    const it = { fixed: false, unit: u, groupId: u.groupId, day: best, s: sp.s, e: sp.e, idx: -1, whole: true, subject: u.subject, subgroup: 0, room: u.room, teacherIds: u.teacherIds };
    wholeItems.set(u.id, it); addItem(it);
  }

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
  for (const [gid, st] of G) {
    const pairDays = st.free.filter((d) => !st.wholeDays.includes(d));
    const fxIn = (d) => (st.fx.get(d) || new Set());
    const fxCnt = (d) => [...fxIn(d)].filter((i) => i < st.S).length;
    let T = st.sus.length + pairDays.reduce((s, d) => s + fxCnt(d), 0);
    const target = new Map(pairDays.map((d) => [d, fxCnt(d)]));
    for (const su of st.sus) for (const u of su.ls) if (u.pref && target.has(u.pref.day)) { target.set(u.pref.day, target.get(u.pref.day) + 1 / su.ls.length); }
    const hasTarget = [...target.values()].some((v) => v > 0) && mode === 'fill';
    const n = new Map(pairDays.map((d) => [d, 0]));
    const lo = (d) => Math.max(st.minD, fxCnt(d)), hi = (d) => Math.max(st.maxD, fxCnt(d));
    const sum = () => [...n.values()].reduce((a, b) => a + b, 0);
    // порядок дней: с закреплёнными — первыми; суббота — последней
    const pri = (d) => (fxCnt(d) ? -100 : 0) + (hasTarget ? -Math.round(target.get(d) * 10) : 0) + (d === 5 ? 50 : 0) + d;
    if (T > 0 && pairDays.length) {
      let k = Math.min(pairDays.length, Math.max(1, Math.floor(T / st.minD)));
      k = Math.max(k, Math.min(pairDays.length, Math.ceil(T / st.maxD)), pairDays.filter((d) => fxCnt(d)).length);
      const order = [...pairDays].sort((a, b) => pri(a) - pri(b));
      for (const d of order.slice(0, k)) n.set(d, lo(d));
      for (let guard = 0; guard < 200 && sum() !== T; guard++) {
        const usedD = order.filter((d) => n.get(d) > 0);
        if (sum() < T) {
          const up = usedD.filter((d) => n.get(d) < hi(d)).sort((a, b) => n.get(a) - n.get(b) || (hasTarget ? target.get(b) - target.get(a) : 0) || pri(a) - pri(b))[0];
          if (up != null) { n.set(up, n.get(up) + 1); continue; }
          const open = order.find((d) => n.get(d) === 0);
          if (open != null) { n.set(open, lo(open)); continue; }
          break; // всё забито — остаток не поместится
        } else {
          const down = usedD.filter((d) => n.get(d) > lo(d)).sort((a, b) => n.get(b) - n.get(a) || pri(b) - pri(a))[0];
          if (down != null) { n.set(down, n.get(down) - 1); continue; }
          const close = [...usedD].filter((d) => !fxCnt(d)).sort((a, b) => pri(b) - pri(a))[0];
          if (close != null && usedD.length > 1) { n.set(close, 0); continue; }
          // меньше минимума — неизбежно короткий день
          const short = [...usedD].sort((a, b) => n.get(b) - n.get(a))[0];
          if (short == null) break;
          n.set(short, Math.max(fxCnt(short), n.get(short) - (sum() - T)));
          break;
        }
      }
    }
    // блоки: начало — с 1-й пары, но так, чтобы закрыть закреплённые
    let cap = 0;
    for (const d of pairDays) {
      const nn = n.get(d); if (!nn) continue;
      const F = [...fxIn(d)].filter((i) => i < st.S);
      let start = 0, len = nn;
      if (F.length) { const mn = Math.min(...F), mx = Math.max(...F); len = Math.max(nn, mx - mn + 1); start = Math.max(0, Math.min(mn, mx - len + 1, st.S - len)); if (start + len - 1 < mx) start = mx - len + 1; }
      st.day.set(d, { start, n: len });
      cap += len - F.filter((i) => i >= start && i < start + len).length;
    }
    // лишние места/занятия
    const sus = [...st.sus].sort((a, b) => b.ls.reduce((s, u) => s + u.lag, 0) - a.ls.reduce((s, u) => s + u.lag, 0));
    if (sus.length > cap) {
      for (const su of sus.slice(cap)) for (const u of su.ls) unplaced.push({ ...u, reason: `не хватает пар у группы (не больше ${st.maxD} в день)` });
      st.sus = sus.slice(0, cap);
    }
  }

  // ---------- 6. начальная раскладка ----------
  const itemsOf = new Map(); // su.id → [items]
  const gKey = (gid, day) => 'g|' + gid + '|' + day;
  const timeOf = (g, idx) => { const t = slotsOf(g)[idx]; return { start: t, end: slotEnd(g, t, lm), s: toMin(t), e: toMin(slotEnd(g, t, lm)) }; };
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
  const getCost = (k) => {
    if (cache.has(k)) return cache.get(k);
    const [tp, a, b] = k.split('|');
    const v = tp === 't' ? teacherCost(a, b) : tp === 'r' ? roomCost(a, b) : groupCost(a, b);
    cache.set(k, v); return v;
  };
  const keysSU = (su, day) => { const ks = [gKey(su.groupId, day)]; for (const u of su.ls) { for (const t of u.teacherIds) ks.push('t|' + t + '|' + day); if (u.room) ks.push('r|' + u.room + '|' + day); } return ks; };
  const totalCost = () => {
    let c = 0;
    for (const k of td.keys()) c += getCost('t|' + k);
    for (const k of rd.keys()) c += getCost('r|' + k);
    for (const [gid, st] of G) for (const d of st.day.keys()) c += getCost(gKey(gid, d));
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
        for (const x of td.get(t + '|' + it.day) || []) if (x !== it && x.su !== su && clash(x, it)) c++;
        if (!canTeach(teachersById.get(t), it.day, it.s, it.e)) c += 2;
      }
      if (it.room && !SHARED_ROOM.test(it.room)) for (const x of rd.get(it.room + '|' + it.day) || []) if (x !== it && x.groupId !== it.groupId && overlaps(x.s, x.e, it.s, it.e) && !(stream(x, it) && x.teacherIds.some((t) => it.teacherIds.includes(t)))) c++;
    }
    return c;
  };
  // выполнить ход: moves = [[su, day, idx]...], blocks = [[st, day, {start,n}]...]; вернуть откат
  const doMove = (moves, blocks) => {
    const keys = new Set();
    const back = moves.map(([su]) => [su, su.day, su.idx]);
    const bBack = blocks.map(([st, d]) => [st, d, { ...st.day.get(d) }]);
    for (const [su, d] of moves) { for (const k of keysSU(su, su.day)) keys.add(k); for (const k of keysSU(su, d)) keys.add(k); }
    for (const [st, d] of blocks) keys.add(gKey(st.g.id, d));
    let before = 0; for (const k of keys) before += getCost(k);
    for (const [su] of moves) unplaceSU(su);
    for (const [st, d, b] of blocks) { st.day.set(d, b); cache.delete(gKey(st.g.id, d)); }
    for (const [su, d, i] of moves) placeSU(su, d, i);
    let after = 0; for (const k of keys) after += getCost(k);
    const undo = () => {
      for (const [su] of moves) unplaceSU(su);
      for (const [st, d, b] of bBack) { st.day.set(d, b); cache.delete(gKey(st.g.id, d)); }
      for (const [su, d, i] of back) if (d >= 0) placeSU(su, d, i);
    };
    return { d: after - before, undo };
  };
  const suAt = (st, day, idx) => st.sus.find((x) => x.day === day && x.idx === idx);
  const isFx = (st, day, idx) => (st.fx.get(day) || new Set()).has(idx);
  // ход «перенос крайней пары»: из дня A (n>min) в день B (n<max)
  const resizeMove = (st) => {
    const ds = [...st.day.keys()];
    const A = ds.filter((d) => st.day.get(d).n > st.minD), B = ds.filter((d) => st.day.get(d).n < st.maxD);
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
  let hot = [];
  if (allSU.length) for (let it = 0; it < iterations; it++) {
    const T = T0 * Math.pow(T1 / T0, it / iterations);
    if (it % 2000 === 0) hot = allSU.filter((x) => x.day >= 0 && hardOfSU(x) > 0);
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
    if (res.d <= 0 || rand() < Math.exp(-res.d / T)) continue;
    res.undo();
  }

  const hardAfterAnneal = allSU.filter((x) => x.day >= 0 && hardOfSU(x) > 0).length; const costAnneal = totalCost();
  // ---------- 9. кабинет при конфликте ----------
  const busyRoom = (room, it) => (rd.get(room + '|' + it.day) || []).some((x) => x !== it && x.groupId !== it.groupId && overlaps(x.s, x.e, it.s, it.e) && !(stream(x, it) && x.teacherIds.some((t) => it.teacherIds.includes(t))));
  const roomPool = (dir.rooms || []).filter((r) => r.name && !SHARED_ROOM.test(r.name) && r.isAvailable !== false && !r.shared).map((r) => r.name);
  for (const su of allSU) {
    for (const it of itemsOf.get(su.id) || []) {
      const u = it.unit;
      if (u.room && !SHARED_ROOM.test(u.room) && !busyRoom(u.room, it)) continue;
      if (u.room && SHARED_ROOM.test(u.room)) continue;
      const g = groupsById.get(u.groupId) || {}; const t = teachersById.get(u.teacherIds[0]) || {};
      for (const r of [g.homeRoom, t.room, ...(u.room ? roomPool : [])].filter(Boolean)) {
        if (!busyRoom(r, it)) { const d = su.day, i = su.idx; unplaceSU(su); u.room = r; placeSU(su, d, i); break; }
      }
    }
  }

  // ---------- 10. ремонт: что осталось с жёстким конфликтом ----------
  const reasonOf = (su) => {
    for (const it of itemsOf.get(su.id) || []) for (const t of it.teacherIds) {
      if (!canTeach(teachersById.get(t), it.day, it.s, it.e)) return 'преподаватель не приходит в это время (явка)';
      if ((td.get(t + '|' + it.day) || []).some((x) => x !== it && x.su !== su && clash(x, it))) return 'преподаватель занят во все пары группы';
    }
    const it = (itemsOf.get(su.id) || [])[0];
    if (it && it.room) return `кабинет ${it.room} занят`;
    return 'нет свободной пары без пересечений';
  };
  // закрыть дыру в дне: сдвинуть пары после неё или поставить в неё крайнюю
  const closeHole = (st, day, hole) => {
    const b = st.day.get(day);
    const after = st.sus.filter((x) => x.day === day && x.idx > hole).sort((a, b2) => a.idx - b2.idx);
    const before = st.sus.filter((x) => x.day === day && x.idx < hole);
    if (!after.length && hole === b.start + b.n - 1) { st.day.set(day, { start: b.start, n: b.n - 1 }); cache.delete(gKey(st.g.id, day)); return true; }
    if (!before.length && hole === b.start && !isFx(st, day, hole)) { st.day.set(day, { start: b.start + 1, n: b.n - 1 }); cache.delete(gKey(st.g.id, day)); return true; }
    // крайнюю (последнюю) — в дыру
    const last = after[after.length - 1];
    if (last && last.idx === b.start + b.n - 1) {
      const r = doMove([[last, day, hole]], [[st, day, { start: b.start, n: b.n - 1 }]]);
      if (hardOfSU(last) === 0) return true;
      r.undo();
    }
    // сдвиг всех после дыры на одну раньше
    if (after.length && after.every((x) => !isFx(st, day, x.idx))) {
      const r = doMove(after.map((x) => [x, day, x.idx - 1]), [[st, day, { start: b.start, n: b.n - 1 }]]);
      if (after.every((x) => hardOfSU(x) === 0)) return true;
      r.undo();
    }
    return false;
  };
  const removed = [];
  for (let guard = 0; guard < allSU.length; guard++) {
    let worst = null, wc = 0;
    for (const su of allSU) { if (su.day < 0) continue; const c = hardOfSU(su); if (c > wc) { wc = c; worst = su; } }
    if (!worst) break;
    const st = G.get(worst.groupId), day = worst.day, hole = worst.idx;
    const reason = reasonOf(worst);
    unplaceSU(worst); cache.delete(gKey(st.g.id, day));
    removed.push({ su: worst, reason });
    closeHole(st, day, hole);
  }
  // вернуть снятые: дописать в начало/конец какого-нибудь дня группы без конфликта
  for (const rm of removed) {
    const su = rm.su, st = G.get(su.groupId);
    let ok = false;
    const ds = [...st.day.keys()].sort((a, b) => st.day.get(a).n - st.day.get(b).n);
    for (const d of ds) {
      const b = st.day.get(d); if (b.n >= st.maxD) continue;
      for (const [idx, nb] of [[b.start + b.n, { start: b.start, n: b.n + 1 }], [b.start - 1, { start: b.start - 1, n: b.n + 1 }]]) {
        if (idx < 0 || idx >= st.S || isFx(st, d, idx)) continue;
        const r = doMove([[su, d, idx]], [[st, d, nb]]);
        if (hardOfSU(su) === 0) { ok = true; break; }
        r.undo();
      }
      if (ok) break;
    }
    if (!ok) { if (su.day >= 0) unplaceSU(su); for (const u of su.ls) unplaced.push({ ...u, reason: rm.reason }); }
  }

  // ---------- 11. результат ----------
  const created = [];
  for (const u of wholeUnits) {
    if (u.day == null || !wholeItems.has(u.id)) continue;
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
      if (idx.length < st.minD) shortDays++;
      if (idx.length > st.maxD) longDays++;
      if (holes || idx.length < st.minD || idx.length > st.maxD) dayInfo.push({ groupId: gid, day: d, pairs: idx.length, windows: holes });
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
    stats: { costStart: Math.round(costStart), costEnd: Math.round(totalCost()), iterations, ms: Date.now() - t0, units: units.length, hardAfterAnneal, costAnneal: Math.round(costAnneal), removedRepair: removed.length, windows, shortDays, longDays, minPairs: MINP, maxPairs: MAXP, badDays: dayInfo.slice(0, 40) },
  };
}
