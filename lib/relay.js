// Ретранслятор «программа ↔ мост на вкладке Kundoluk» через сервер — когда браузер не даёт вкладкам
// общаться напрямую (Safari, «частный доступ»). Вкладка Kundoluk (закладка «⚡») забирает задания
// длинным опросом и возвращает ответы; страница программы ждёт ответ.
// Канал = sha256 токена Kundoluk: без токена к чужому мосту не подключиться. Всё в памяти (один сервер).

// Через мост — только справочники, нагрузка и расписание (не журнал, не ученики)
export const PATH_OK = /^\/(?:(?:UniStaffLoad|grade|adminschedule|room|bell|subject|subjectgroup|unischedule|uni|staff)\/[A-Za-z]+|journal\/GetStaffJournalScheduleWeekly|account\/refreshsession)(?:\?[\w=&.%-]*)?$/;
const CH = /^[0-9a-f]{64}$/;

export function createRelay({ pollMs = 25_000, callMs = 90_000, aliveMs = 35_000, pickupMs = 8_000 } = {}) {
  const chans = new Map();
  let seq = 0;
  const get = (ch) => {
    if (!CH.test(String(ch || ''))) throw Object.assign(new Error('Неверный канал моста'), { status: 400 });
    let c = chans.get(ch);
    if (!c) {
      if (chans.size > 2000) for (const [k, v] of chans) if (Date.now() - v.seen > 10 * 60_000 && !v.waits.size) chans.delete(k);
      c = { jobs: [], polls: [], waits: new Map(), seen: 0, closed: 0, captures: [] };
      chans.set(ch, c);
    }
    return c;
  };
  const flush = (c) => {
    while (c.polls.length && c.jobs.length) { const p = c.polls.shift(); clearTimeout(p.timer); p.resolve({ jobs: c.jobs.splice(0, 10) }); }
  };
  return {
    alive: (ch) => { const c = chans.get(ch); return Boolean(c && !c.closed && Date.now() - c.seen < aliveMs); },
    /** Мост: дождаться заданий. fresh — закладку нажали заново (снимает «закрыт»). */
    poll(ch, { fresh = false } = {}) {
      const c = get(ch);
      if (fresh) c.closed = 0;
      if (c.closed) return Promise.resolve({ jobs: [], closed: true });
      c.seen = Date.now();
      if (c.jobs.length) return Promise.resolve({ jobs: c.jobs.splice(0, 10) });
      return new Promise((resolve) => {
        const p = { resolve, timer: setTimeout(() => { c.polls = c.polls.filter((x) => x !== p); c.seen = Date.now(); resolve({ jobs: [] }); }, pollMs) };
        c.polls.push(p);
      });
    },
    /** Мост: ответ на задание. */
    result(ch, id, status, text) {
      const c = get(ch);
      c.seen = Date.now();
      const w = c.waits.get(id);
      if (!w) return false;
      clearTimeout(w.timer); c.waits.delete(id);
      w.resolve({ status: Number(status) || 0, text: String(text ?? '') });
      return true;
    },
    /** Программа: выполнить запрос через мост. */
    call(ch, { path, method = 'POST', body = null }) {
      const c = get(ch);
      if (!PATH_OK.test(String(path))) return Promise.resolve({ status: 403, text: '{"resultMessage":"Мост: путь запрещён"}' });
      if (c.closed || Date.now() - c.seen > aliveMs) return Promise.resolve({ status: 0, bridge: false });
      const id = 'j' + ++seq;
      return new Promise((resolve) => {
        c.waits.set(id, { resolve, timer: setTimeout(() => { c.waits.delete(id); c.jobs = c.jobs.filter((j) => j.id !== id); resolve({ status: 0, bridge: false, timeout: true }); }, callMs) });
        c.jobs.push({ id, path, method: method === 'GET' ? 'GET' : 'POST', body: body == null ? null : String(body) });
        flush(c);
        setTimeout(() => { // живой мост всегда ждёт заданий; не забрал — вкладку закрыли/обновили
          if (!c.jobs.some((j) => j.id === id)) return;
          c.jobs = c.jobs.filter((j) => j.id !== id);
          const w = c.waits.get(id);
          if (w) { clearTimeout(w.timer); c.waits.delete(id); c.seen = 0; resolve({ status: 0, bridge: false, timeout: true }); }
        }, pickupMs);
      });
    },
    /** Выход из программы / смена аккаунта: мост узнаёт и выключается. */
    close(ch) {
      const c = chans.get(ch); if (!c) return false;
      c.closed = Date.now(); c.seen = 0;
      for (const p of c.polls) { clearTimeout(p.timer); p.resolve({ jobs: [], closed: true }); }
      c.polls = [];
      for (const [, w] of c.waits) { clearTimeout(w.timer); w.resolve({ status: 0, bridge: false }); }
      c.waits.clear(); c.jobs = [];
      return true;
    },
    /** Мост поймал запрос записи на сайте Kundoluk (для подключения записи расписания). */
    capture(ch, item) {
      const c = get(ch);
      c.captures.push({ ...item, at: new Date().toISOString() });
      if (c.captures.length > 40) c.captures.splice(0, c.captures.length - 40);
      return true;
    },
    captures(ch) { return get(ch).captures.slice(); },
  };
}
