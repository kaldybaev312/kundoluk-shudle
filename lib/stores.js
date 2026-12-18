// Хранилища ключ→значение. Сервис работает с любым из них.
// FileStore и MongoStore — для Node (server.js), LocalStore — для браузерной демо-версии.

export class MemoryStore {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.has(k) ? JSON.parse(this.m.get(k)) : null; }
  async set(k, v) { this.m.set(k, JSON.stringify(v)); }
  async del(k) { this.m.delete(k); }
  async keys(prefix = '') { return [...this.m.keys()].filter((k) => k.startsWith(prefix)); }
}

export class LocalStore {
  constructor(ns = 'kschedule:') { this.ns = ns; this.mem = new MemoryStore(); }
  _ls() { try { return window.localStorage; } catch { return null; } }
  async get(k) {
    const ls = this._ls();
    try { if (ls) { const v = ls.getItem(this.ns + k); return v == null ? null : JSON.parse(v); } } catch { /* ignore */ }
    return this.mem.get(k);
  }
  async set(k, v) {
    const ls = this._ls();
    if (ls) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try { ls.setItem(this.ns + k, JSON.stringify(v)); return; } catch {
          // переполнение localStorage: укорачиваем историю отмен и пробуем снова
          if (v && Array.isArray(v.history) && v.history.length > 1) v = { ...v, history: v.history.slice(-Math.max(1, Math.floor(v.history.length / 3))) };
          else break;
        }
      }
      console.warn('localStorage переполнен — данные ключа', k, 'хранятся до перезагрузки страницы');
    }
    return this.mem.set(k, v);
  }
  async del(k) { const ls = this._ls(); try { ls && ls.removeItem(this.ns + k); } catch { /* */ } return this.mem.del(k); }
  async keys(prefix = '') {
    const out = new Set(await this.mem.keys(prefix));
    const ls = this._ls();
    try { if (ls) for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k.startsWith(this.ns + prefix)) out.add(k.slice(this.ns.length)); } } catch { /* */ }
    return [...out];
  }
}
