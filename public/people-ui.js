// Общее для страниц без кабинета завуча: преподаватель, мастер, руководство, ученик. Удобно с телефона.
import { DAYS, addDays, fmtDM, hueOf } from '/lib/util.js';
export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const dmy = (iso) => (iso ? `${fmtDM(iso)}.${iso.slice(0, 4)}` : '');
export const word = (n, a, b, c) => plural(n, a, b, c).replace(/^\S+ /, '');
export const plural = (n, a, b, c) => { const x = Math.abs(n) % 100, y = x % 10; return `${n} ${x > 10 && x < 20 ? c : y === 1 ? a : y > 1 && y < 5 ? b : c}`; };
export async function call(url, { method = 'GET', body, token, raw } = {}) {
  const res = await fetch(url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'x-auth': token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (raw && res.ok) return res;
  const j = await res.json().catch(() => ({})); if (!res.ok) throw Object.assign(new Error(j.error || 'Нет связи с сервером'), { auth: j.auth, status: res.status }); return j;
}
export async function saveFile(res, fallback) {
  const m = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('Content-Disposition') || ''), a = document.createElement('a');
  a.href = URL.createObjectURL(await res.blob()); a.download = m ? decodeURIComponent(m[1]) : fallback; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const KINDS = { training: 'П/О — весь день', practice: 'П/П — весь день' };
// одно занятие; who: 'group' — показывать группу, 'teacher' — преподавателя
export function lessonHtml(l, { who = 'teacher', extra = '' } = {}) {
  const off = l.state === 'cancelled', sw = l.state === 'substitute' || l.state === 'subjectSwap';
  const title = l.dual ? 'Дуальный день — на предприятии' : l.kind === 'practice' ? 'Производственная практика' : l.kind === 'training' ? 'П/О — производственное обучение' : l.subjectFull || l.subject;
  return `<div class="ps ${off ? 'off' : ''} ${sw ? 'sw' : ''}" style="--h:${hueOf(l.subject)}"><div class="tm">${esc(l.start || '')}<small>${esc(l.end || '')}</small></div><div class="bd"><b>${esc(title)}</b>${l.subgroup ? ` <span class="muted">${l.subgroup} подгруппа</span>` : ''}
    <div class="m">${[who === 'group' ? l.group : (l.teachers || []).join(', '), l.room ? 'каб. ' + l.room : '', l.allDay ? 'весь день' : ''].filter(Boolean).map(esc).join(' · ')}</div>
    ${off ? '<div class="tag red">занятия не будет</div>' : sw ? `<div class="tag">замена${l.was && l.was.length ? ` вместо: ${esc(l.was.join(', '))}` : ''}${l.wasSubject ? ` (было: ${esc(l.wasSubject)})` : ''}</div>` : ''}${extra}</div></div>`;
}
// неделя по дням; today — подсветить сегодняшний день
export function weekHtml(w, opts = {}) {
  let h = '';
  for (let d = 0; d < 6; d++) {
    const date = addDays(w.weekId, d), ls = w.lessons.filter((l) => l.day === d); if (!ls.length && opts.skipEmpty) continue;
    h += `<section class="pday ${date === w.today ? 'today' : ''} ${date < w.today ? 'past' : ''}" id="d-${date}"><h3>${DAYS[d]} <span>${fmtDM(date)}${date === w.today ? ' · сегодня' : ''}</span></h3>${ls.map((l) => lessonHtml(l, { ...opts, extra: opts.extra ? opts.extra(l) : '' })).join('') || '<p class="muted">Занятий нет</p>'}</section>`;
  }
  return `<div class="pweek">${h}</div>`;
}
export const weekNav = (label, cur, thisWeek) => `<div class="pnav"><button class="btn" data-wk="${addDays(cur, -7)}" aria-label="Предыдущая неделя">‹</button><b>${esc(label)}</b><button class="btn" data-wk="${addDays(cur, 7)}" aria-label="Следующая неделя">›</button>${thisWeek && thisWeek !== cur ? `<button class="btn" data-wk="${thisWeek}">Сегодня</button>` : ''}</div>`;
export const RQ = { new: ['warn', 'ждёт ответа завуча'], accepted: ['ok', 'принята'], declined: ['err', 'отклонена'], withdrawn: ['', 'отозвана'] };
// заявка на замену — у преподавателя и руководства
export function requestHtml(x, { name = false, actions = '' } = {}) {
  const res = (id) => { const r = (x.result || []).find((q) => q.lessonId === id); return !r ? '' : r.type === 'cancel' ? ' → не проводится' : ` → ${r.teacher}`; };
  return `<div class="rq"><div class="rqh"><b>${name ? esc(x.teacher) + ' · ' : ''}${dmy(x.date)}, ${DAYS[x.day].toLowerCase()}</b> <span class="badge ${RQ[x.status][0]}">${RQ[x.status][1]}</span></div>
    <div class="m">${x.lessons.length ? x.lessons.map((l) => `${esc(l.allDay ? 'весь день' : l.start)} ${esc(l.group)} — ${esc(l.subject)}${esc(res(l.id))}`).join('<br>') : 'весь день, расписание ещё не опубликовано'}</div>
    <div class="m">Причина: ${esc(x.reason)}${x.comment ? ` · ${esc(x.comment)}` : ''}${x.propose ? `<br>Предлагает вместо себя: ${esc(x.propose)}` : ''}${x.note ? `<br><b>Ответ завуча:</b> ${esc(x.note)}` : ''}</div>${actions}</div>`;
}
