// Кабинет завуча: заявки преподавателей, журнал замен, вход и доступ, ежедневные копии, кабинеты групп, месяц и Excel.
import { DAYS, addDays, fmtDM, weekLabel, localNow } from '../lib/util.js';
import { shiftNo } from '../lib/calendar.js';
import { createDailyUI } from './daily-ui.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dmy = (d) => (d ? `${fmtDM(d)}.${d.slice(0, 4)}` : '');
const RQ = { new: ['warn', 'ждёт ответа'], accepted: ['ok', 'принята'], declined: ['err', 'отклонена'], withdrawn: ['', 'отозвана'] };
const TY = { teacher: '👤', subject: '⇄', cancel: '✕' };
const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const mName = (m) => `${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}`;

export function createOfficeUI(ctx) {
  const { S, api, $, $$, toast, act, ask, busy, download, openModal, closeModal, render, plural, refreshDir, loadWeek } = ctx;
  const local = () => api.mode === 'local';
  const copy = async (t, msg = 'Скопировано') => { try { await navigator.clipboard.writeText(t); toast(msg); } catch { toast('Не удалось скопировать — выделите ссылку и скопируйте вручную', 'err'); } };

  const DU = createDailyUI(ctx);
  // ---------- заявки ----------
  let plan = null;
  async function openRequests() {
    const xs = await act(() => api.requestList()); if (!xs) return;
    const wait = xs.filter((x) => x.status === 'new'), rest = xs.filter((x) => x.status !== 'new').slice(0, 40);
    const card = (x, on) => `<div class="rqc"><div class="rqh"><b>${esc(x.teacher)}</b> · ${dmy(x.date)}, ${DAYS[x.day].toLowerCase()} <span class="badge ${RQ[x.status][0]}">${RQ[x.status][1]}</span></div>
      <div class="hint">${x.lessons.length ? x.lessons.map((l) => { const r = (x.result || []).find((q) => q.lessonId === l.id); return `${esc(l.allDay ? 'весь день' : l.start)} ${esc(l.group)} — ${esc(l.subject)}${r ? (r.type === 'cancel' ? ' → не проводится' : ` → ${esc(r.teacher)}`) : ''}`; }).join('<br>') : 'весь день, расписание ещё не опубликовано'}</div>
      <div class="hint">Причина: ${esc(x.reason)}${x.comment ? ` · ${esc(x.comment)}` : ''}${x.propose ? ` · предлагает вместо себя: <b>${esc(x.propose)}</b>` : ''}${x.note ? `<br>Ваш ответ: ${esc(x.note)}` : ''}</div>
      ${on ? `<div style="margin-top:8px"><button class="btn primary sm" data-act="rq-plan" data-id="${x.id}">Подобрать замену</button> <button class="btn sm" data-act="rq-decline" data-id="${x.id}">Отклонить</button></div>` : ''}</div>`;
    openModal(`<div class="hd"><h3>✋ Заявки преподавателей</h3></div><div class="bd">${wait.map((x) => card(x, true)).join('') || '<div class="note ok">Новых заявок нет.</div>'}
      ${rest.length ? `<details class="adv"><summary>Рассмотренные (${rest.length})</summary>${rest.map((x) => card(x)).join('')}</details>` : ''}
      <p class="hint">Преподаватель отправляет заявку со своей личной страницы, до начала занятия. Расписание меняется только после вашего решения.</p></div>
      <div class="ft"><button class="btn" data-act="subs-journal">Журнал замен</button><div class="spacer"></div><button class="btn primary" data-act="close">Закрыть</button></div>`, 'wide');
  }
  async function openPlan(id) {
    plan = await act(() => api.requestPlan(id)); if (!plan) return;
    const x = plan.request, ls = plan.lessons;
    openModal(`<div class="hd"><h3>Замена: ${esc(x.teacher)}, ${dmy(x.date)}</h3></div><div class="bd"><p class="hint" style="margin-top:0">Причина: ${esc(x.reason)}${x.comment ? ` · ${esc(x.comment)}` : ''}</p>
      ${ls.length ? `<table class="tlist"><thead><tr><th>Время</th><th>Группа</th><th>Предмет</th><th>Что делаем</th></tr></thead><tbody>${ls.map((l) => `<tr ${l.mustReplace ? 'style="background:#fff8ea"' : ''}><td class="nowrap">${l.start || 'весь день'}</td><td>${esc(l.groupCode)}</td><td>${esc(l.subject)}</td><td><select class="inp" data-rq="${l.lessonId}" style="width:100%">${l.options.map((o, i) => `<option value="${i}" ${i === l.best ? 'selected' : ''} ${o.disabled ? 'disabled' : ''}>${TY[o.type]} ${esc(o.label)}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table>
        ${plan.published ? '<label class="check" style="margin-top:12px"><input type="checkbox" id="rq-pub" checked> <span>Сразу показать замены всем<br><small class="muted">преподаватели, ученики и руководство увидят только эти замены; остальные правки черновика останутся у вас</small></span></label>' : '<div class="note">Неделя ещё не опубликована — замены увидят, когда вы её опубликуете.</div>'}`
        : `<div class="note">${x.whole ? 'На этот день занятий у преподавателя в черновике нет. Если принять заявку, программа не поставит ему занятия в этот день.' : 'Этих занятий в черновике уже нет: расписание изменилось.'}</div>`}
      <div class="field" style="margin-top:12px"><label>Ответ преподавателю (необязательно)</label><input class="inp" id="rq-note" maxlength="300" style="width:100%"></div></div>
      <div class="ft"><button class="btn" data-act="rq-open">‹ К заявкам</button><div class="spacer"></div><button class="btn primary" data-act="rq-accept" data-id="${x.id}">${ls.length ? 'Поставить замены' : 'Принять заявку'}</button></div>`, 'wide');
  }

  // ---------- журнал замен ----------
  async function openJournal(from, to) {
    const t = localNow().date; from = from || addDays(t, -30); to = to || addDays(t, 14);
    const r = await act(() => api.subsJournal(from, to)); if (!r) return;
    const who = (n, xs) => `<div><b>${n}</b>${xs.slice(0, 8).map((x) => `<div class="hint">${esc(x.short)} — ${x.lessons} зан., ${Math.round(x.hours)} ч</div>`).join('') || '<div class="hint">никого</div>'}</div>`;
    openModal(`<div class="hd"><h3>⇄ Журнал замен</h3></div><div class="bd"><div class="row2"><div class="field"><label>С</label><input type="date" class="inp" id="sj-from" data-act="sj-date" value="${from}"></div><div class="field"><label>По</label><input type="date" class="inp" id="sj-to" data-act="sj-date" value="${to}"></div></div>
      <p>Замен: <b>${r.total.subs}</b>, не проведено: <b>${r.total.cancelled}</b>.</p><table class="tlist"><thead><tr><th>Дата</th><th>Группа</th><th>Занятие</th><th>Кто должен был</th><th>Кто провёл</th></tr></thead><tbody>${r.rows.map((x) => `<tr><td class="nowrap">${dmy(x.date)} ${esc(x.allDay ? '' : x.start)}</td><td>${esc(x.group)}</td><td>${esc(x.wasSubject || x.subject)}${x.wasSubject ? ` → ${esc(x.subject)}` : ''}</td><td>${esc(x.was.join(', ')) || '—'}</td><td>${x.state === 'cancelled' ? '<span class="st-over">не проведено</span>' : esc(x.now.join(', '))}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">За этот период замен нет (считаются опубликованные недели)</td></tr>'}</tbody></table>
      <div class="row2" style="margin-top:12px">${who('Кого заменяли', r.absent)}${who('Кто заменял', r.subs)}</div></div><div class="ft"><button class="btn primary" data-act="close">Закрыть</button></div>`, 'wide');
  }

  // ---------- вход и доступ (раздел настроек) ----------
  const link = (path) => location.origin + path;
  const linkRow = (path, label) => `<div class="lrow"><code>${esc(link(path))}</code><button class="btn sm" data-act="lk-copy" data-u="${esc(path)}">${label || 'Скопировать'}</button></div>`;
  function renderAccess() {
    if (local()) return '<div class="note">В демо-версии входа по ролям нет: всё хранится в этом браузере.</div>';
    if (!S.access) { api.access().then((x) => { S.access = x; render(); }).catch((e) => toast(e.message, 'err')); return '<span class="spinner"></span>'; }
    const a = S.access, card = (t, b) => `<div class="card sset"><div class="hd"><h3>${t}</h3></div><div class="bd">${b}</div></div>`;
    const gs = S.dir.groups.filter((g) => !g.inactive).sort((x, y) => x.code.localeCompare(y.code, 'ru', { numeric: true }));
    return `${a.open ? '<div class="note err" style="margin-bottom:12px"><b>Пароль завуча не задан.</b> Любой, кто знает адрес программы, может менять расписание и скачать все данные. На сайте (Render → Environment) задайте <code>ADMIN_PASSWORD</code> и перезапустите. На своём компьютере это не обязательно.</div>' : ''}
      ${card('Общая страница входа', `<p style="margin-top:0">Одна ссылка для всех: человек выбирает, кто он — ученик, преподаватель, руководство или завуч.</p>${linkRow('/vhod')}`)}
      ${card('🏛 Руководство — только просмотр', `<p style="margin-top:0">Видит расписание на день, замены и заявки, неделю любой группы, выполнение плана и отчёт Word. Изменить ничего не может.</p>${linkRow('/ruk')}
        <p>${a.manager ? `<span class="badge ok">вход включён</span> код задан ${new Date(a.manager.at).toLocaleDateString('ru-RU')}` : '<span class="badge warn">вход выключен</span> задайте код и передайте его руководству'}</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><input class="inp" id="mg-code" type="password" autocomplete="new-password" placeholder="${a.manager ? 'новый код' : 'код'}, не короче 6 знаков" style="width:260px"><button class="btn primary" data-act="mg-set">${a.manager ? 'Сменить код' : 'Включить вход'}</button>${a.manager ? '<button class="btn danger" data-act="mg-off">Выключить</button>' : ''}</div><p class="hint">Код в программе не хранится, посмотреть его потом нельзя — только сменить. После смены всем нужно войти заново.</p>`)}
      ${card('👩‍🏫 Преподаватели и мастера', `<p style="margin-top:0">У каждого своя личная ссылка — та же, что для анкеты. На странице: своё расписание, заявка «Не смогу провести», ответы завуча. Мастер и куратор видят ещё и полное расписание своих групп.</p><button class="btn" data-act="goto-survey">Ссылки преподавателей</button> <button class="btn" data-act="rq-open">Заявки на замену</button>`)}
      ${card('🎓 Ученики', `<p style="margin-top:0">Смотрят расписание своей группы и замены без входа. Причины отсутствия преподавателей им не показываются.</p>${linkRow('/view')}
        <div class="lrow"><select class="inp" id="lk-g">${gs.map((g) => `<option value="${g.id}">${esc(g.code)}</option>`).join('')}</select><button class="btn sm" data-act="lk-group">Скопировать ссылку группы</button></div>`)}`;
  }

  // ---------- ежедневные копии ----------
  const KIND = { auto: 'за день', manual: 'по кнопке', before: 'перед восстановлением', year: 'учебный год' };
  function renderBackups() {
    if (local()) return '';
    if (!S.backups) { api.backups().then((x) => { S.backups = x; render(); }).catch(() => { S.backups = []; }); return '<span class="spinner"></span>'; }
    const xs = S.backups;
    return `<p style="margin-top:0">Программа сама делает копию <b>каждый день</b> и хранит её ${S.boot.storage === 'mongo' ? 'в базе MongoDB' : 'в папке с данными на сервере'}: 14 последних дней и по одной за каждый месяц года.</p>
      <button class="btn" data-act="bk-make">Сделать копию сейчас</button>
      ${xs.length ? `<table class="tlist" style="margin-top:10px"><thead><tr><th>Когда</th><th>Какая</th><th>Групп</th><th>Недель</th><th>Размер</th><th></th></tr></thead><tbody>${xs.slice(0, 30).map((x) => `<tr><td class="nowrap">${new Date(x.at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</td><td>${KIND[x.kind] || ''}</td><td>${x.groups}</td><td>${x.weeks}</td><td>${Math.max(1, Math.round(x.size / 1024))} КБ</td><td class="nowrap"><button class="btn sm" data-act="bk-get" data-id="${x.id}">Скачать</button> <button class="btn sm" data-act="bk-restore" data-id="${x.id}">Восстановить</button></td></tr>`).join('')}</tbody></table>` : '<p class="hint">Копий пока нет: первая появится в течение минуты после запуска, если в программе есть данные.</p>'}`;
  }

  // ---------- кабинеты групп ----------
  function renderRooms() {
    const gs = S.dir.groups.filter((g) => !g.inactive), ts = [...S.dir.teachers].sort((a, b) => a.short.localeCompare(b.short, 'ru')), own = ts.filter((t) => t.ownRoom);
    const sec = new Map(); for (const g of [...gs].sort((a, b) => (a.sectionOrder ?? 99) - (b.sectionOrder ?? 99) || a.code.localeCompare(b.code, 'ru', { numeric: true }))) { const k = g.section || 'Группы'; if (!sec.has(k)) sec.set(k, []); sec.get(k).push(g); }
    const names = [...new Set([...S.dir.rooms.map((r) => r.name), ...gs.map((g) => g.homeRoom), ...ts.map((t) => t.room)].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru', { numeric: true }));
    const by = new Map(); for (const g of gs) if (g.homeRoom) { const k = g.homeRoom + '|' + shiftNo(g); by.set(k, [...(by.get(k) || []), g.code]); }
    const dup = [...by].filter(([, x]) => x.length > 1).map(([k, x]) => `${k.split('|')[0]} (${k.split('|')[1]} смена): ${x.join(', ')}`), miss = gs.filter((g) => !g.homeRoom).length;
    return `<datalist id="dl-rooms">${names.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
      <div class="card" id="rooms-groups"><div class="hd"><h3>Где занимаются группы</h3><div class="spacer"></div><label class="btn sm" title="Файлы расписания лицея: программа найдёт, в каком кабинете сидит каждая группа">⬆ Взять из расписания (Excel)<input type="file" id="rm-file" accept=".xlsx,.xls" multiple hidden></label> <button class="btn primary sm" data-act="rm-save">Сохранить</button></div><div class="bd">
        <p class="hint" style="margin-top:0">Группа сидит в своём кабинете, преподаватели приходят к ней. Новые занятия получают этот кабинет сами. ${miss ? `Без кабинета групп: <b>${miss}</b>.` : ''}</p>
        ${[...sec].map(([n, xs]) => `<h4 style="margin:10px 0 6px">${esc(n)}</h4><div class="rgrid">${xs.map((g) => `<label><span>${esc(g.code)}</span><input class="inp" list="dl-rooms" data-room="${g.id}" value="${esc(g.homeRoom || '')}" placeholder="—"></label>`).join('')}</div>`).join('')}
        ${dup.length ? `<div class="note warn">Один кабинет у нескольких групп в одну смену: ${dup.map(esc).join('; ')}. Программа поставит их, но проверка покажет накладку.</div>` : ''}
        <div style="margin-top:12px"><button class="btn" data-act="rm-fill">Проставить кабинеты в черновик ${esc(weekLabel(S.weekId))}</button> <label class="check" style="display:inline-flex;margin-left:8px"><input type="checkbox" id="rm-over"> заменить и те, что уже стоят</label></div></div></div>
      <div class="card" style="margin-top:14px"><div class="hd"><h3>Преподаватели со своим кабинетом</h3></div><div class="bd"><p class="hint" style="margin-top:0">К этим преподавателям группа приходит сама: их занятия идут в их кабинете, а не в кабинете группы.</p>
        ${own.map((t) => `<span class="pchip">${esc(t.short)} · каб. ${esc(t.room || '—')}<button data-act="rm-own-del" data-id="${t.id}" title="Убрать">✕</button></span>`).join('') || '<span class="muted">Пока никого.</span>'}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><select class="inp" id="rm-t"><option value="">Преподаватель…</option>${ts.filter((t) => !t.ownRoom).map((t) => `<option value="${t.id}">${esc(t.short)}${t.room ? ` (каб. ${esc(t.room)})` : ''}</option>`).join('')}</select><input class="inp" id="rm-r" list="dl-rooms" placeholder="кабинет" style="width:120px"><button class="btn" data-act="rm-own-add">Добавить</button></div>
        <p class="hint">Важнее всего кабинет из правила предмета (например, «Ф/В» → спортзал), потом свой кабинет преподавателя, потом кабинет группы.</p></div></div>`;
  }

  // ---------- Excel: неделя или месяц ----------
  const months = () => { const base = S.weekId.slice(0, 7), out = []; let [y, m] = base.split('-').map(Number); m -= 3; if (m < 1) { m += 12; y--; } for (let i = 0; i < 10; i++) { out.push(`${y}-${String(m).padStart(2, '0')}`); m++; if (m > 12) { m = 1; y++; } } return out; };
  const curMonth = () => addDays(S.weekId, 3).slice(0, 7);
  const monthSel = (id, sel) => `<select class="inp" id="${id}">${months().map((m) => `<option value="${m}" ${m === sel ? 'selected' : ''}>${mName(m)}</option>`).join('')}</select>`;
  function openExcel() {
    const pub = S.tab === 'published';
    openModal(`<div class="hd"><h3>⬇ Скачать Excel</h3></div><div class="bd pgform"><section class="pgstep"><h4>Неделя ${esc(weekLabel(S.weekId))}</h4><button class="btn" data-act="export">Скачать неделю (${pub ? 'опубликованная' : 'черновик'})</button></section>
      <section class="pgstep"><h4>Сразу весь месяц</h4><div class="row2"><div class="field"><label>Месяц</label>${monthSel('xm-m', curMonth())}</div><div class="field"><label>Что взять</label><select class="inp" id="xm-w"><option value="auto">опубликованное, а где его нет — черновик</option><option value="published">только опубликованное</option><option value="draft">только черновики</option></select></div></div>
        <button class="btn primary" data-act="xm-go">Скачать месяц одним файлом</button><p class="hint">Лист на каждый курс, недели одна под другой; при печати каждая неделя — на своей странице. На первом листе — какие недели вошли.</p></section></div><div class="ft"><button class="btn" data-act="close">Закрыть</button></div>`);
  }

  async function onAct(a, el) {
    const id = el.dataset.id;
    if (await DU.onAct(a, el)) return true;
    switch (a) {
      case 'rq-open': await openRequests(); return true;
      case 'rq-plan': await openPlan(id); return true;
      case 'rq-decline': {
        openModal(`<div class="hd"><h3>Отклонить заявку</h3></div><div class="bd"><div class="field"><label>Ответ преподавателю</label><input class="inp" id="rq-why" maxlength="300" style="width:100%" placeholder="почему не получится"></div></div><div class="ft"><button class="btn" data-act="rq-open">‹ Назад</button><button class="btn danger" data-act="rq-decline-go" data-id="${esc(id)}">Отклонить</button></div>`); $('#rq-why').focus(); return true;
      }
      case 'rq-decline-go': if (await act(() => api.requestDecline(id, $('#rq-why').value), 'Заявка отклонена')) { await loadWeek(); await openRequests(); } return true;
      case 'rq-accept': {
        const pairs = $$('[data-rq]').map((x) => { const l = plan.lessons.find((y) => y.lessonId === x.dataset.rq), o = l.options[+x.value]; return o && !o.disabled ? { lessonId: l.lessonId, type: o.type, teacherId: o.teacherId, rowId: o.rowId } : null; });
        if (pairs.some((x) => !x)) { toast('Выберите, что делать с каждым занятием', 'err'); return true; }
        const r = await act(() => api.requestAccept(id, { pairs, note: $('#rq-note').value, publish: $('#rq-pub') ? $('#rq-pub').checked : false })); if (!r) return true;
        toast(pairs.length ? `Замен: ${r.count}${r.cancelled ? `, не проводится: ${r.cancelled}` : ''}${r.version ? ' — уже видно всем' : ''}` : 'Заявка принята');
        closeModal(); await loadWeek(); return true;
      }
      case 'subs-journal': await openJournal(); return true;
      case 'lk-copy': await copy(link(el.dataset.u), 'Ссылка скопирована'); return true;
      case 'lk-group': await copy(link('/view?group=' + encodeURIComponent($('#lk-g').value)), 'Ссылка группы скопирована'); return true;
      case 'mg-set': { const code = $('#mg-code').value.trim(); const r = await act(() => api.accessManager(code || ' '), 'Код сохранён. Передайте его руководству'); if (r) { S.access = r; render(); } return true; }
      case 'mg-off': if (await ask('Выключить вход для руководства? Все, кто вошёл по коду, потеряют доступ.', 'Выключить')) { const r = await act(() => api.accessManager(null), 'Вход для руководства выключен'); if (r) { S.access = r; render(); } } return true;
      case 'bk-make': if (await act(() => busy('Делаю копию…', () => api.backupMake()), 'Копия готова')) { S.backups = await api.backups(); render(); } return true;
      case 'bk-get': { const d = await act(() => api.backupGet(id)); if (d) await download(new Blob([JSON.stringify(d, null, 1)], { type: 'application/json' }), `raspisanie-backup-${id}.json`); return true; }
      case 'bk-restore': {
        const x = S.backups.find((y) => y.id === id);
        if (!(await ask(`Вернуть данные из копии от ${new Date(x.at).toLocaleString('ru-RU')}? Группы, нагрузка, настройки и недели из копии заменят нынешние. Недели, созданные позже, останутся. Перед этим программа сама сохранит копию того, что есть сейчас.`, 'Восстановить'))) return true;
        if (await act(() => busy('Восстанавливаю…', () => api.backupRestore(id)), 'Данные восстановлены')) { S.backups = null; S.load = null; await refreshDir(); await loadWeek(); } return true;
      }
      case 'rm-save': { const xs = $$('[data-room]').map((x) => ({ id: x.dataset.room, homeRoom: x.value.trim() })).filter((x) => x.homeRoom !== ((S.dir.groups.find((g) => g.id === x.id) || {}).homeRoom || '')); if (!xs.length) { toast('Изменений нет'); return true; } if (await act(() => api.saveDirectory({ groups: xs }), `Кабинеты сохранены: ${plural(xs.length, 'группа', 'группы', 'групп')}`)) { await refreshDir(); render(); } return true; }
      case 'rm-fill': {
        if ($$('[data-room]').some((x) => x.value.trim() !== ((S.dir.groups.find((g) => g.id === x.dataset.room) || {}).homeRoom || ''))) { toast('Сначала сохраните кабинеты', 'err'); return true; }
        const r = await act(() => api.fillRooms(S.weekId, { overwrite: $('#rm-over').checked })); if (r) { toast(`Проставлено занятий: ${r.set}${r.empty ? `, без кабинета осталось ${r.empty}` : ''}`); await loadWeek(); } return true;
      }
      case 'rm-own-add': { const t = S.dir.teachers.find((x) => x.id === $('#rm-t').value), room = $('#rm-r').value.trim() || (t && t.room) || ''; if (!t || !room) { toast('Выберите преподавателя и кабинет', 'err'); return true; } if (await act(() => api.saveDirectory({ teachers: [{ id: t.id, room, ownRoom: true }] }), 'Сохранено')) { await refreshDir(); render(); } return true; }
      case 'rm-own-del': if (await act(() => api.saveDirectory({ teachers: [{ id, ownRoom: false }] }), 'Теперь преподаватель ходит по кабинетам групп')) { await refreshDir(); render(); } return true;
      case 'excel-open': openExcel(); return true;
      case 'xm-go': { const m = $('#xm-m').value, w = $('#xm-w').value, r = await act(() => busy('Собираю месяц…', () => api.exportMonth(m, w))); if (r) { closeModal(); await download(r.blob, r.name); toast(`Скачано: ${mName(m)}`); } return true; }
      default: return false;
    }
  }
  function onChange(el) { if (DU.onChange(el)) return true; if (el.dataset.act === 'sj-date') { const f = $('#sj-from').value, t = $('#sj-to').value; if (f && t) openJournal(f, t); return true; } return false; }
  return { onAct, onChange, onInput: (el) => DU.onInput(el), renderYear: () => DU.renderYear(), renderAccess, renderBackups, renderRooms, monthSel, curMonth, mName };
}
