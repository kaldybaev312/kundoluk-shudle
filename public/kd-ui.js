// Вкладка «Kundoluk»: неделя по всем группам (записать, опубликовать одной кнопкой), замены по одному уроку,
// недели группы карточками, как на сайте, и просмотр опубликованного — в том числе прошедших недель.
import { DAYS, addDays, fmtDM, weekLabel, localNow } from '../lib/util.js';
import { KD } from './kundoluk.js';
import { bellFor, signOf, gradeWeeks, readWeek, runWeek, sendSub, cancelSub, weekState } from './kundoluk-push.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dmy = (d) => (d ? `${fmtDM(d.slice(0, 10))}.${d.slice(0, 4)}` : '');
export const kdName = (w) => `Kundoluk+ ${fmtDM(w)}–${fmtDM(addDays(w, 5))}`;
const isOurs = (name, w) => name === kdName(w) || (String(name).startsWith(kdName(w) + ' (') && /\(\d+\)$/.test(name));

export function createKdUI(ctx) {
  const { S, api, $, toast, act, ask, busy, openModal, render, plural, loadWeek } = ctx;
  const today = () => localNow().date;
  const K = () => (S.kd = S.kd || { tab: 'week', weeks: {}, res: null });
  const version = () => ((S.week && S.week.versions) || []).slice(-1)[0] || null;
  const groups = () => S.dir.groups.filter((g) => g.kundolukId && !g.inactive).sort((a, b) => (a.sectionOrder ?? 99) - (b.sectionOrder ?? 99) || a.code.localeCompare(b.code, 'ru', { numeric: true }));
  const gById = (id) => S.dir.groups.find((g) => g.id === id);
  const itemsOf = (k, g) => ((k.plan && k.plan.items) || []).filter((i) => i.gradeId === g.kundolukId);
  const weekOf = (k, g, w = S.weekId) => { const x = k.weeks[g.kundolukId]; return x ? x.find((y) => y.weekId === w) || null : undefined; };

  // план записи этой недели и недели всех групп из Kundoluk
  async function load(force) {
    const k = K(), v = version(), key = S.weekId + '|' + (v ? v.version : 'draft') + '|' + (S.week.updatedAt || '');
    if (k.loading || k.on) return; k.loading = { i: 0, n: 0 };
    try {
      if (k.key !== key || force) { k.plan = await api.kundolukPlan(S.weekId, v ? v.version : 'draft'); if (k.planWeek !== S.weekId) k.res = null; k.key = key; k.planWeek = S.weekId; }
      if (KD.alive() && (force || groups().some((g) => !k.weeks[g.kundolukId]))) {
        const gs = groups().filter((g) => force || !k.weeks[g.kundolukId]); k.loading.n = gs.length; let i = 0;
        await Promise.all([0, 1, 2].map(async () => { while (i < gs.length) { const g = gs[i++]; k.weeks[g.kundolukId] = await gradeWeeks(g.kundolukId); k.loading.i++; const el = $('#kw-load'); if (el) el.textContent = `Читаю недели из Kundoluk: ${k.loading.i} из ${k.loading.n}`; } }));
      }
      k.err = null;
      // новая версия в программе, а в Kundoluk уже всё так же (например, ушли только замены) — отмечаем её как опубликованную
      const st = groups().map((g) => status(k, g).kind), ok = st.filter((x) => x === 'ok').length;
      if (KD.alive() && v && !v.kundoluk && ok && !st.some((x) => x === 'todo' || x === 'other') && !k.plan.subs.some((s) => !s.sent)) { await api.kundolukPushed(S.weekId, v.version, { ok, errors: 0 }); await loadWeek(); k.key = S.weekId + '|' + v.version + '|' + (S.week.updatedAt || ''); }
    } catch (e) { k.err = e.message || String(e); k.key = k.key || key; } finally { k.loading = null; if (S.tab === 'kd') render(); }
  }
  const needLoad = (k) => { const v = version(); return !k.on && !k.loading && !k.err && (k.key !== S.weekId + '|' + (v ? v.version : 'draft') + '|' + (S.week.updatedAt || '') || (KD.alive() && groups().some((g) => !k.weeks[g.kundolukId]))); };

  // ---------- что стоит поправить до публикации ----------
  function checks() {
    const v = version(), ls = S.week.draft.filter((l) => l.kind !== 'practice' && !l.cancelled), out = [], noRoom = ls.filter((l) => !l.room).length;
    if (!v) out.push(['Неделя не опубликована в программе. В Kundoluk уходит только опубликованное', 'К черновику', 'data-act="tab" data-v="draft"']);
    else if (S.week.pendingChanges.total) out.push([`После публикации вы изменили черновик (${S.week.pendingChanges.total}). В Kundoluk уйдёт опубликованное`, 'К черновику', 'data-act="tab" data-v="draft"']);
    if (S.week.conflictSummary.error) out.push([`В черновике ${plural(S.week.conflictSummary.error, 'ошибка', 'ошибки', 'ошибок')}`, 'Показать', 'data-act="tab" data-v="draft"']);
    if (noRoom) out.push([`Без кабинета: ${plural(noRoom, 'занятие', 'занятия', 'занятий')} из ${ls.length} — в Kundoluk кабинет будет пустым`, 'Указать кабинеты', 'data-act="goto-dir" data-dir="subjects"']);
    const pp = groups().filter((g) => !g.ppAuto && (g.practice || []).some((p) => p.kind !== 'dual' && (p.days || []).length && p.source !== 'kundoluk')).length;
    if (pp) out.push([`Конец П/П не посчитан: ${plural(pp, 'группа', 'группы', 'групп')} — кто-то может учиться в дни практики`, 'Посчитать', 'data-act="pl-goto" data-v="po"']);
    return out;
  }

  // ---------- состояние группы на неделе ----------
  // kind: ok — опубликовано это расписание; todo — нужно публиковать; other — опубликовано другое; skip — нечего делать
  function status(k, g) {
    const w = weekOf(k, g), n = itemsOf(k, g).length, r = k.res && k.res.weekId === S.weekId ? k.res.items.find((x) => x.groupId === g.id) : null;
    if (w === undefined) return { kind: 'skip', text: KD.alive() ? '…' : 'нет связи с Kundoluk', n, r };
    const st = weekState(w, today()), ours = w && w.published && isOurs(w.name, S.weekId);
    if (st === 'none') return { kind: 'skip', text: 'этой недели нет в графике Kundoluk', n, r };
    if (st === 'holiday') return { kind: 'skip', text: 'каникулы', n, r };
    if (st === 'past') return { kind: 'skip', text: w.published ? `прошла, опубликовано «${w.name}»` : 'прошла, не опубликована', n, r, w };
    const sign = ours && k.plan && k.plan.signs[g.id], moved = !!sign && n > 0 && sign !== signOf(itemsOf(k, g));
    if (moved) return st === 'started' ? { kind: 'skip', text: 'идёт; в программе расписание изменилось — перенесите изменения в Kundoluk вручную', n, r, w } : { kind: 'other', text: 'опубликовано, но в программе расписание изменилось', n, r, w, moved };
    if (ours) return { kind: 'ok', text: `опубликовано ${dmy(w.at)}`, n, r, w, started: st === 'started' };
    if (st === 'started') return { kind: 'skip', text: `идёт, опубликовано «${w.name}» — меняются только отдельные уроки`, n, r, w };
    if (!n) return { kind: 'skip', text: w.published ? `опубликовано «${w.name}», в программе уроков нет` : 'уроков нет (практика)', n, r, w };
    return w.published ? { kind: 'other', text: `опубликовано другое: «${w.name}»`, n, r, w } : { kind: 'todo', text: 'не опубликовано', n, r, w };
  }
  const why = (es) => Object.entries(es.reduce((m, e) => { m[e.error] = (m[e.error] || 0) + 1; return m; }, {})).map(([e, n]) => `${esc(e)}${n > 1 ? ` — ${n}` : ''}`).join('; ');
  function resultHtml(g, r) {
    const p = r.pub, force = (t) => ` <button class="btn sm" data-act="kw-force" data-id="${g.id}">${t}</button>`, er = r.errors.length ? `<span class="st-over">${why(r.errors)}</span>` : '';
    if (!p) return er || (r.stopped ? 'не дописано' : `<span class="st-ok">✓ записано ${r.ok}</span>`);
    if (p.state === 'published') return `<span class="st-ok">✓ опубликовано, уроков ${p.created || r.ok}</span>${p.created && p.created < r.ok ? ` <span class="st-over">из ${r.ok}</span>` : ''} ${er}`;
    if (p.state === 'same') return `<span class="st-ok">✓ уже опубликовано</span> ${er}`;
    if (p.state === 'conflict') return `<span class="st-over">Накладка в Kundoluk:</span> ${p.conflicts.slice(0, 3).map(esc).join('; ')}${p.conflicts.length > 3 ? ` и ещё ${p.conflicts.length - 3}` : ''}${force('Опубликовать всё равно')}`;
    if (p.state === 'incomplete') return `<span class="st-over">записано ${r.ok} из ${r.total}, не опубликовано.</span> ${er}${force('Опубликовать как есть')}`;
    return p.error ? `<span class="st-over">${esc(p.error)}</span>` : '';
  }

  const prog = (k) => { const p = k.step; return p ? `<div class="kwbar"><i style="width:${Math.round(((p.i + (p.of ? p.k / p.of : 0)) / p.n) * 100)}%"></i></div><p class="hint">Группа ${p.i + 1} из ${p.n}: <b>${esc(p.code)}</b> — ${p.what === 'publish' ? 'публикую' : `записываю${p.k ? `, урок ${p.k} из ${p.of}` : ''}`}</p>` : '<span class="spinner"></span>'; };

  function renderWeek(k) {
    if (k.on) return `<div class="card"><div class="bd"><p style="margin-top:0"><b>${k.on === 'pub' ? 'Публикую' : 'Записываю'} неделю ${esc(weekLabel(k.onWeek))} в Kundoluk.</b> Не закрывайте эту вкладку и вкладку Kundoluk.</p><div id="kw-prog">${prog(k)}</div><button class="btn danger" data-act="kw-stop" ${k.stop ? 'disabled' : ''}>${k.stop ? 'Останавливаю…' : 'Остановить'}</button></div></div>`;
    const gs = groups(), st = gs.map((g) => ({ g, s: status(k, g) })), todo = st.filter((x) => x.s.kind === 'todo' || x.s.kind === 'other'), ok = st.filter((x) => x.s.kind === 'ok').length, ck = checks(), on = KD.alive() && !!version(), r = k.res && k.res.weekId === S.weekId ? k.res : null, pr = (k.plan && version() && k.plan.problems) || [];
    let sec = null;
    return `<div class="card"><div class="bd">
      <div class="kwsum"><div><b>${ok}</b><span>опубликовано из программы</span></div><div><b>${st.filter((x) => x.s.kind === 'todo').length}</b><span>не опубликовано</span></div><div class="${st.some((x) => x.s.kind === 'other') ? 'bad' : ''}"><b>${st.filter((x) => x.s.kind === 'other').length}</b><span>опубликовано другое или изменилось</span></div></div>
      ${ck.length ? `<div class="note warn"><b>До публикации проверьте:</b>${ck.map(([t, n, at]) => `<div style="margin-top:4px">• ${esc(t)} <a href="#" ${at}>${n}</a></div>`).join('')}</div>` : ''}
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px"><button class="btn primary" data-act="kw-pub" ${on && todo.length ? '' : 'disabled'}>Опубликовать в Kundoluk — ${plural(todo.length, 'группа', 'группы', 'групп')}</button><button class="btn" data-act="kw-write" ${on ? '' : 'disabled'} title="Создать жүгүртмө и записать уроки, но не публиковать">Только записать</button><button class="btn" data-act="kw-reload" ${KD.alive() ? '' : 'disabled'}>⟳ Обновить</button></div>
      <p class="hint">У каждой группы на каждую неделю — свой жүгүртмө «${esc(kdName(S.weekId))}». Ваши прежние жүгүртмө не меняются. Неделя, которая уже началась, целиком не перезаписывается: в ней меняются только отдельные уроки.</p>
      ${r && (r.broken || r.stopped) ? `<div class="note ${r.broken ? 'err' : 'warn'}"><b>${r.broken ? 'Прервалось:' : 'Остановлено.'}</b> ${esc(r.broken || '')} Нажмите ту же кнопку — программа продолжит с того же места.</div>` : ''}
      ${pr.length ? `<div class="note warn"><b>Не отправятся уроки: ${pr.reduce((n, x) => n + x.count, 0)}</b> — ${pr.slice(0, 6).map((x) => `${esc(x.msg)}${x.count > 1 ? ` (${x.count})` : ''}`).join('; ')}</div>` : ''}</div></div>
      ${renderSubs(k)}
      <div class="card" style="margin-top:14px"><table class="tlist hover"><thead><tr><th>Группа</th><th>Уроков</th><th>Сейчас в Kundoluk</th><th>Результат</th><th></th></tr></thead><tbody>${st.map(({ g, s }) => { const h = (g.section || '') !== sec ? ((sec = g.section || ''), `<tr class="ysec"><th colspan="5">${esc(sec || 'Прочие группы')}</th></tr>`) : ''; return `${h}<tr><td><b>${esc(g.code)}</b></td><td>${s.n || '—'}</td><td>${s.kind === 'ok' ? `<span class="badge ok">✓</span> ` : s.kind === 'other' ? '<span class="badge err">!</span> ' : s.kind === 'todo' ? '<span class="badge warn">○</span> ' : ''}${esc(s.text)}</td><td>${s.r ? resultHtml(g, s.r) : ''}</td><td class="nowrap">${s.w && s.w.published ? `<button class="btn sm" data-act="kw-view" data-id="${g.id}" data-w="${S.weekId}">Посмотреть</button> ` : ''}${on && (s.kind === 'todo' || s.kind === 'other') ? `<button class="btn sm" data-act="kw-one" data-id="${g.id}">Опубликовать</button> ` : ''}<button class="btn sm ghost" data-act="kw-weeks" data-id="${g.id}">Недели</button></td></tr>`; }).join('')}</tbody></table></div>`;
  }

  // ---------- замены: меняется только один урок ----------
  function renderSubs(k) {
    const p = k.plan; if (!p || !version() || !((p.subs || []).length || (p.off || []).length || (p.stale || []).length)) return '';
    const res = k.subs || {}, wait = p.subs.filter((s) => !s.sent), line = (s) => `${dmy(s.date).slice(0, 5)} ${esc(s.bell.slice(0, 5))} <b>${esc(s.group)}</b> ${esc(s.subject)}: ${esc(s.from)} → <b>${esc(s.to)}</b>${s.newSubject ? ` (${esc(s.newSubject)})` : ''}`;
    return `<div class="card" style="margin-top:14px"><div class="hd"><h3>⇄ Замены этой недели</h3><div class="spacer"></div>${wait.length ? `<button class="btn ${wait.some((s) => s.toStaffSubjectId) ? 'primary' : ''} sm" data-act="kw-subs" ${KD.alive() ? '' : 'disabled'}>Отправить в Kundoluk (${wait.length})</button>` : ''}</div><div class="bd">
      <p class="hint" style="margin-top:0">В Kundoluk меняется только этот урок, остальное расписание остаётся как есть. Неделя должна быть там опубликована.</p>
      ${p.subs.map((s) => { const r = res[s.lessonId]; return `<div class="kwsub"><span>${line(s)}</span>${s.sent ? '<span class="badge ok">отправлено</span>' : r && r.error ? `<span class="st-over">${esc(r.error)}</span> <button class="btn sm" data-act="kw-sub-done" data-id="${s.lessonId}">Оформил на сайте</button>` : `<button class="btn sm" data-act="kw-sub" data-id="${s.lessonId}" ${KD.alive() ? '' : 'disabled'}>Отправить</button>`}</div>`; }).join('')}
      ${(p.stale || []).some((x) => !p.subs.some((y) => y.lessonId === x.lessonId)) ? `<div class="note warn">В программе замену сняли, а в Kundoluk она осталась:${p.stale.filter((x) => !p.subs.some((y) => y.lessonId === x.lessonId)).map((x) => `<div class="kwsub"><span>${esc(x.text)}</span><button class="btn sm" data-act="kw-cancel" data-id="${x.lessonId}" ${KD.alive() ? '' : 'disabled'}>Отменить в Kundoluk</button> <a href="#" data-act="kw-stale" data-id="${x.lessonId}">уже отменена на сайте</a></div>`).join('')}</div>` : ''}
      ${(p.off || []).length ? `<div class="note">Не проводятся: ${p.off.map((x) => `${dmy(x.date).slice(0, 5)} ${esc(x.start || '')} ${esc(x.group)} ${esc(x.subject)}`).join('; ')}. Если неделя уже идёт, Kundoluk такой урок сам не уберёт: отметьте это в журнале на сайте.</div>` : ''}</div></div>`;
  }
  const markOf = (s) => ({ to: s.toId, g: s.groupId, date: s.date, bell: s.bell, gradeName: s.gradeName, text: `${dmy(s.date).slice(0, 5)} ${s.bell.slice(0, 5)} ${s.group} ${s.subject}: ${s.from} → ${s.to}` });
  async function subs(ids) {
    const k = K(), list = k.plan.subs.filter((s) => !s.sent && (!ids || ids.includes(s.lessonId))), marks = {}, w = S.weekId; if (!list.length) return;
    if (!(await ask(`Отправить в Kundoluk ${plural(list.length, 'замену', 'замены', 'замен')}? Изменятся только эти уроки.`, 'Отправить'))) return;
    k.subs = k.subs || {};
    await act(() => busy('Отправляю замены…', async () => { for (const s of list) { let r; try { // заменяющего сменили: сначала снимаем прежнюю замену
        const old = (k.plan.stale || []).find((x) => x.lessonId === s.lessonId); if (old) { const c = await cancelSub(old, { today: today() }); if (c.error) { k.subs[s.lessonId] = { state: c.state, error: `прежняя замена не снята: ${c.error}` }; continue; } marks[s.lessonId] = null; }
        r = await sendSub(s, { today: today() }); } catch (e) { if (e.auth || e.bridge) throw e; r = { state: 'error', error: e.message }; } k.subs[s.lessonId] = r; if (r.state === 'sent' || r.state === 'already') marks[s.lessonId] = markOf(s); } }));
    if (Object.keys(marks).length) await act(() => api.kundolukSubs(w, marks)); const n = Object.values(marks).filter(Boolean).length, bad = list.length - n;
    toast(bad ? `Отправлено ${n}, не удалось ${bad} — причина рядом с заменой` : `Отправлено замен: ${n}`, bad ? 'err' : ''); k.key = null; await loadWeek(); await load(); render();
  }

  // ---------- недели группы — карточками, как на сайте ----------
  function renderWeeks(k) {
    const gs = groups(), g = gById(k.gid) || gs[0]; if (!g) return '<div class="note">Группы не связаны с Kundoluk.</div>';
    k.gid = g.id; const ws = k.weeks[g.kundolukId], t = today(), f = k.filter || 'all', cur = S.boot.currentWeek;
    const list = (ws || []).filter((w) => f === 'all' || (f === 'past' ? addDays(w.weekId, 6) < t : addDays(w.weekId, 6) >= t));
    return `<div class="toolbar"><select class="inp" data-act="kw-g">${gs.map((x) => `<option value="${x.id}" ${x.id === g.id ? 'selected' : ''}>${esc(x.code)}</option>`).join('')}</select>
      <div class="seg">${[['all', 'Все недели'], ['past', 'Прошедшие'], ['next', 'Текущая и будущие']].map(([v, n]) => `<button class="${f === v ? 'on' : ''}" data-act="kw-filter" data-v="${v}">${n}</button>`).join('')}</div><div class="spacer"></div><button class="btn" data-act="kw-reload" ${KD.alive() ? '' : 'disabled'}>⟳ Обновить</button></div>
      ${!ws ? (KD.alive() ? '<div class="empty-state"><span class="spinner"></span></div>' : '') : `<div class="kwgrid">${list.map((w) => { const past = addDays(w.weekId, 6) < t, mine = w.published && isOurs(w.name, w.weekId); return `<button class="kwcard ${w.published ? 'pub' : ''} ${w.holiday ? 'hol' : ''} ${past ? 'past' : ''} ${w.weekId === cur ? 'cur' : ''}" data-act="${w.published ? 'kw-view' : 'kw-goto'}" data-id="${g.id}" data-w="${w.weekId}">
        <span class="kwh"><b>Неделя ${w.no}</b><span class="badge ${w.published ? 'ok' : w.holiday ? '' : 'warn'}">${w.published ? 'опубликовано' : w.holiday ? 'каникулы' : 'не опубликовано'}</span></span>
        <span class="kwd">${esc(weekLabel(w.weekId))}${w.weekId === cur ? ' · сейчас' : ''}</span><span class="hint">${esc(w.type)}</span>
        ${w.published ? `<span>Расписание: <b>${esc(w.name)}</b>${mine ? ' <span class="st-ok">из программы</span>' : ''}</span>${w.main && w.main !== w.name ? `<span class="st-over">на неделе уже выбран «${esc(w.main)}», но он не опубликован</span>` : ''}<span class="hint">опубликовано ${dmy(w.at)}</span><span class="kwf">Посмотреть</span>` : w.holiday ? '' : `${w.main ? `<span>Выбран: <b>${esc(w.main)}</b></span>` : ''}<span class="kwf">${past ? '' : 'К этой неделе'}</span>`}</button>`; }).join('') || '<div class="note">Недель нет.</div>'}</div>`}`;
  }
  async function view(gid, w) {
    const g = gById(gid), wk = weekOf(K(), g, w) || {}, r = await act(() => busy('Читаю расписание из Kundoluk…', async () => { const d = await readWeek(g.kundolukId, w); let n = null; if ((S.boot.weeks || []).includes(w)) { const p = await api.kundolukPlan(w).catch(() => null); if (p) n = { n: p.items.filter((i) => i.gradeId === g.kundolukId).length, pub: !!p.version }; } return { d, n }; })); if (!r) return;
    const cnt = r.d.reduce((x, y) => x + y.length, 0), diff = r.n && r.n.n !== cnt, ws = (K().weeks[g.kundolukId] || []).filter((x) => x.published), i = ws.findIndex((x) => x.weekId === w), nav = (x, t) => `<button class="btn sm" ${x ? `data-act="kw-view" data-id="${gid}" data-w="${x.weekId}"` : 'disabled'}>${t}</button>`;
    openModal(`<div class="hd"><h3>${esc(g.code)} · ${esc(weekLabel(w))}</h3></div><div class="bd"><div class="toolbar">${nav(ws[i - 1], '‹ раньше')}<span>${wk.no ? `Неделя ${wk.no}. ` : ''}${wk.name ? `Опубликовано «<b>${esc(wk.name)}</b>» ${dmy(wk.at)}` : ''}</span>${nav(ws[i + 1], 'позже ›')}</div>
      <p class="${diff ? 'st-over' : 'hint'}">Уроков в Kundoluk: <b>${cnt}</b>${r.n ? `, в программе (${r.n.pub ? 'опубликовано' : 'черновик'}): <b>${r.n.n}</b>${diff ? ' — расписания отличаются' : ''}` : ''}</p>
      ${r.d.map((ls, d) => (ls.length ? `<h4 style="margin:10px 0 4px">${DAYS[d]}, ${fmtDM(addDays(w, d))}</h4><table class="tlist"><tbody>${ls.map((l) => `<tr><td class="nowrap" style="width:110px">${esc(l.bell)}</td><td><b>${esc(l.subject)}</b>${l.sub ? ` <span class="muted">${esc(l.sub)}</span>` : ''}</td><td>${esc(l.staff)}</td><td class="nowrap">${esc(l.room || '—')}</td></tr>`).join('')}</tbody></table>` : '')).join('') || '<div class="note">Kundoluk не вернул уроков на эту неделю.</div>'}</div><div class="ft"><button class="btn primary" data-act="close">Закрыть</button></div>`, 'wide');
  }

  function renderKd() {
    if (api.mode === 'local') return '<div class="note">В демо-версии Kundoluk недоступен.</div>';
    const k = K(); if (needLoad(k)) load().catch(() => {});
    return `<div class="seg sub2 big">${[['week', '📤 Неделя по группам'], ['weeks', '🗓 Недели группы']].map(([v, n]) => `<button class="${k.tab === v ? 'on' : ''}" data-act="kw-tab" data-v="${v}">${n}</button>`).join('')}</div>
      ${KD.alive() ? '' : `<div class="note warn pgnote"><div><b>Мост с Kundoluk не включён.</b> Откройте Kundoluk и нажмите закладку «⚡ Мост расписания».</div><button class="btn" data-act="kd-connect">Как включить</button></div>`}
      ${k.old ? '<div class="note err"><b>Закладка «⚡ Мост расписания» старая.</b> Справочники → Kundoluk → «Подробнее / выйти»: перетащите закладку на панель заново и нажмите её на сайте Kundoluk.</div>' : ''}
      ${k.err ? `<div class="note err">${esc(k.err)} <a href="#" data-act="kw-reload">Повторить</a></div>` : ''}${k.loading ? `<p class="hint"><span class="spinner"></span> <span id="kw-load">Читаю недели из Kundoluk…</span></p>` : ''}
      ${k.tab === 'weeks' ? renderWeeks(k) : renderWeek(k)}`;
  }

  // ---------- запись и публикация ----------
  const signsOk = (r, g) => r.items.some((x) => x.groupId === g.id && x.pub && ['published', 'same'].includes(x.pub.state)); // только что опубликована
  async function run(gids, { publish = true, force = false } = {}) {
    const k = K(), w = S.weekId, v = version(); if (k.on || !v) return; k.old = false;
    if (!(await act(() => KD.canWrite()))) { k.old = KD.alive(); render(); return; }
    k.plan = await act(() => api.kundolukPlan(w, v.version)) || k.plan;
    const gs = groups().filter((g) => (gids ? gids.includes(g.id) : !publish || ['todo', 'other'].includes(status(k, g).kind))).map((g) => { const items = itemsOf(k, g); return { groupId: g.id, code: g.code, gradeId: g.kundolukId, items, bellId: bellFor(items, S.settings.kundolukBells || []) }; }).filter((g) => g.items.length);
    if (!gs.length) { toast('Публиковать нечего'); return; }
    const other = gs.filter((x) => status(k, gById(x.groupId)).kind === 'other').length, n = gs.reduce((x, g) => x + g.items.length, 0), who = gs.length === 1 ? `группу ${gs[0].code}` : plural(gs.length, 'группу', 'группы', 'групп');
    if (!(await ask(publish ? `Опубликовать в Kundoluk неделю ${weekLabel(w)}: ${who}, уроков ${n}? Расписание увидят преподаватели и ученики.${other ? ` Сейчас опубликовано другое расписание у ${plural(other, 'группы', 'групп', 'групп')} — оно заменится.` : ''}${force ? ' Публикация пройдёт, несмотря на замечания.' : ''}` : `Записать в Kundoluk неделю ${weekLabel(w)}: ${who}, уроков ${n}? Публикации не будет.`, publish ? 'Опубликовать' : 'Записать'))) return;
    Object.assign(k, { on: publish ? 'pub' : 'write', onWeek: w, stop: false, step: null }); render();
    const rooms = new Map(S.dir.rooms.filter((x) => x.kundolukId).map((x) => [x.name, x.kundolukId])); let r;
    try { r = await runWeek(gs, { name: kdName(w), rooms, weekId: w, today: today(), publish, force, stop: () => k.stop, onStep: (p) => { k.step = p; const el = $('#kw-prog'); if (el) el.innerHTML = prog(k); } }); } catch (e) { r = { items: [], broken: e.message }; }
    const old = k.res && k.res.weekId === w ? k.res.items.filter((x) => !r.items.some((y) => y.groupId === x.groupId)) : [];
    Object.assign(k, { on: null, step: null, res: { weekId: w, broken: r.broken, stopped: r.stopped, items: [...old, ...r.items] } });
    for (const x of r.items) { const g = gById(x.groupId); try { k.weeks[g.kundolukId] = await gradeWeeks(g.kundolukId); } catch { break; } }
    const good = r.items.filter((x) => !x.errors.length && !x.stopped && (!publish || (x.pub && ['published', 'same'].includes(x.pub.state)))).length, left = groups().filter((g) => !signsOk(r, g) && ['todo', 'other'].includes(status(k, g).kind)).length;
    const signs = Object.fromEntries(r.items.filter((x) => x.pub && ['published', 'same'].includes(x.pub.state)).map((x) => [x.groupId, signOf(gs.find((y) => y.groupId === x.groupId).items)]));
    if (publish) await api.kundolukPushed(w, v.version, { signs, fresh: r.items.filter((x) => x.pub && x.pub.state === 'published').map((x) => x.groupId), ok: groups().filter((g) => signsOk(r, g) || status(k, g).kind === 'ok').length, errors: left }).catch(() => null);
    if (S.weekId === w) await loadWeek(); toast(`${publish ? 'Опубликовано' : 'Записано'} групп: ${good} из ${gs.length}`, good < gs.length ? 'err' : ''); render();
  }

  async function onAct(a, el) {
    const k = K(), id = el.dataset.id, v = el.dataset.v;
    switch (a) {
      case 'kw-open': ctx.closeModal(); S.tab = 'kd'; k.tab = 'week'; S.conflictsOpen = false; render(); return true;
      case 'kw-tab': k.tab = v; render(); return true;
      case 'kw-filter': k.filter = v; render(); return true;
      case 'kw-weeks': k.tab = 'weeks'; k.gid = id; render(); return true;
      case 'kw-goto': k.tab = 'week'; S.weekId = el.dataset.w; await loadWeek(); render(); return true;
      case 'kw-reload': k.err = null; load(true); render(); return true;
      case 'kw-view': await view(id, el.dataset.w); return true;
      case 'kw-pub': await run(null); return true;
      case 'kw-write': await run(null, { publish: false }); return true;
      case 'kw-one': await run([id]); return true;
      case 'kw-force': await run([id], { force: true }); return true;
      case 'kw-stop': k.stop = true; render(); return true;
      case 'kw-subs': await subs(null); return true;
      case 'kw-sub': await subs([id]); return true;
      case 'kw-sub-done': { const s = k.plan.subs.find((x) => x.lessonId === id); if (await act(() => api.kundolukSubs(S.weekId, { [id]: markOf(s) }), 'Отмечено')) { k.key = null; await loadWeek(); render(); } return true; }
      case 'kw-cancel': {
        const x = k.plan.stale.find((y) => y.lessonId === id); if (!x || !(await ask(`Отменить в Kundoluk замену: ${x.text}? Урок вернётся прежнему преподавателю.`, 'Отменить замену'))) return true;
        const r = await act(() => busy('Отменяю замену…', () => cancelSub(x, { today: today() }))); if (!r) return true;
        if (r.error) toast(r.error, 'err'); else if (await act(() => api.kundolukSubs(S.weekId, { [id]: null }), r.state === 'none' ? 'В Kundoluk этой замены уже нет' : 'Замена отменена')) { k.key = null; await loadWeek(); render(); } return true;
      }
      case 'kw-stale': if (await act(() => api.kundolukSubs(S.weekId, { [id]: null }), 'Отмечено')) { k.key = null; await loadWeek(); render(); } return true;
      default: return false;
    }
  }
  function onChange(el) { if (el.dataset.act !== 'kw-g') return false; K().gid = el.value; render(); return true; }
  // шаг «Kundoluk» над черновиком
  function step(n) {
    const vs = (S.week && S.week.versions) || [], v = vs[vs.length - 1], p = v && v.kundoluk, old = !p && vs.some((x) => x.kundoluk);
    return { k: 'kd', t: 'Kundoluk', ok: !!p && !p.errors, bad: !!p && p.errors > 0, v: p ? (p.errors ? `осталось групп ${p.errors}` : `опубликовано групп ${p.ok}`) : old ? 'есть изменения' : 'не опубликовано', act: v && n ? ['kw-open', p && !p.errors ? 'Открыть' : 'Опубликовать'] : null, tip: 'Опубликованная в программе неделя уходит в Kundoluk через мост. Замены отправляются по одному уроку.' };
  }
  return { renderKd, onAct, onChange, step, running: () => !!(S.kd && S.kd.on) };
}
