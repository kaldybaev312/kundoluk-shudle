// Вход: завуч (пароль ADMIN_PASSWORD) и руководство (код, который задаёт завуч). Только для сервера: шифрование — из Node.
// Пароли и коды не храним: только «отпечаток» кода с солью. Пропуск — подписанная строка со сроком; новый код отменяет старые пропуска.
import crypto from 'crypto';

const DAY = 86400000, TTL = 30 * DAY, TRIES = 8, BLOCK = 15 * 60000;
const err = (text, status) => Object.assign(new Error(text), { status, auth: status === 401 });
const same = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };
const hashOf = (code, salt) => crypto.scryptSync(String(code), salt, 32).toString('hex');

export class Access {
  constructor(store, adminPassword = '') { this.store = store; this.admin = adminPassword; this.fails = new Map(); this.cache = null; }
  get open() { return !this.admin; } // пароль не задан — программа открыта всем, кто знает адрес
  async doc() {
    if (this.cache && Date.now() - this.cache.at < 15000) return this.cache.d;
    let d = await this.store.get('access');
    if (!d || !d.secret) { d = { ...(d || {}), secret: crypto.randomBytes(32).toString('hex') }; await this.store.set('access', d); }
    this.cache = { at: Date.now(), d }; return d;
  }
  _mac(d, body) { return crypto.createHmac('sha256', d.secret + '|' + this.admin).update(body).digest('base64url'); }
  async _pass(role, v = 0, now = Date.now()) { const d = await this.doc(), body = Buffer.from(JSON.stringify({ r: role, v, t: now + TTL })).toString('base64url'); return `${body}.${this._mac(d, body)}`; }
  // чей это пропуск: 'admin' | 'manager' | null
  async role(token, now = Date.now()) {
    if (this.open) return 'admin';
    return this.passRole(token, now);
  }
  async passRole(token, now = Date.now()) {
    const [body, mac] = String(token || '').split('.'); if (!body || !mac) return null;
    const d = await this.doc(); if (!same(mac, this._mac(d, body))) return null;
    let p; try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
    if (!(p.t > now)) return null;
    if (p.r === 'manager') return d.manager && d.manager.v === p.v ? 'manager' : null;
    return p.r === 'admin' ? 'admin' : null;
  }
  // подбор пароля: после 8 ошибок подряд с одного адреса — пауза 15 минут
  _gate(ip, now) { const f = this.fails.get(ip); if (f && f.until > now) throw err(`Слишком много попыток. Попробуйте через ${Math.ceil((f.until - now) / 60000)} мин.`, 429); }
  _miss(ip, now, text) {
    const f = this.fails.get(ip) || { n: 0, at: now }; if (now - f.at > BLOCK) f.n = 0;
    f.n++; f.at = now; f.until = f.n >= TRIES ? now + BLOCK : 0; if (f.n >= TRIES) f.n = 0;
    if (this.fails.size > 5000) this.fails.clear(); this.fails.set(ip, f); throw err(text, 401);
  }
  async loginAdmin(password, ip = '', now = Date.now()) {
    if (this.open) return { token: '' };
    this._gate(ip, now); if (!same(password || '', this.admin)) this._miss(ip, now, 'Неверный пароль');
    this.fails.delete(ip); return { token: await this._pass('admin', 0, now), role: 'admin' };
  }
  async loginManager(code, ip = '', now = Date.now()) {
    const d = await this.doc(); if (!d.manager) throw err('Вход для руководства ещё не включён — попросите завуча', 403);
    this._gate(ip, now); if (!same(hashOf(code || '', d.manager.salt), d.manager.hash)) this._miss(ip, now, 'Неверный код');
    this.fails.delete(ip); return { token: await this._pass('manager', d.manager.v, now), role: 'manager' };
  }
  // задать код руководства (не короче 6 знаков) или выключить вход (пусто)
  async setManager(code) {
    const d = { ...(await this.doc()) };
    if (code == null || code === '') delete d.manager;
    else {
      if (String(code).trim().length < 6) throw err('Код слишком короткий: нужно не меньше 6 знаков', 400);
      const salt = crypto.randomBytes(16).toString('hex'); d.manager = { salt, hash: hashOf(String(code).trim(), salt), v: Date.now(), at: new Date().toISOString() };
    }
    await this.store.set('access', d); this.cache = null; return this.status();
  }
  async status() { const d = await this.doc(); return { open: this.open, manager: d.manager ? { at: d.manager.at } : null }; }
}
