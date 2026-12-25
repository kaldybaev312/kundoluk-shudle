// Хранилища для сервера: JSON-файлы (по умолчанию) или MongoDB (если задан MONGODB_URI)
import fs from 'fs/promises';
import path from 'path';

const safe = (k) => k.replace(/[^a-zA-Z0-9_\-.:]/g, '_').replace(/:/g, '__');
const unsafe = (f) => f.replace(/\.json$/, '').replace(/__/g, ':');

export class FileStore {
  constructor(dir) { this.dir = dir; this.ready = fs.mkdir(dir, { recursive: true }); }
  async get(k) {
    await this.ready;
    try { return JSON.parse(await fs.readFile(path.join(this.dir, safe(k) + '.json'), 'utf8')); } catch { return null; }
  }
  async set(k, v) {
    await this.ready;
    const f = path.join(this.dir, safe(k) + '.json');
    const tmp = f + '.' + process.pid + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(v));
    await fs.rename(tmp, f);
  }
  async del(k) { await this.ready; try { await fs.unlink(path.join(this.dir, safe(k) + '.json')); } catch { /* */ } }
  async keys(prefix = '') {
    await this.ready;
    return (await fs.readdir(this.dir)).filter((f) => f.endsWith('.json')).map(unsafe).filter((k) => k.startsWith(prefix));
  }
}

// База в облаке: каждое обращение — это дорога туда и обратно, поэтому прочитанное держим в памяти и просим у базы
// только то, что изменилось (сверяем updatedAt). FRESH мс после сверки не переспрашиваем вовсе.
const FRESH = 2000;
const HEAVY = /^bak:/;
export class MongoStore {
  constructor(uri, dbName = 'kundoluk_schedule', { connect = null } = {}) {
    this.uri = uri; this.dbName = dbName; this.mem = new Map(); // ключ → { at, json, seen }
    this._connect = connect || (async () => {
      const { MongoClient } = await import('mongodb');
      const client = new MongoClient(this.uri, { serverSelectionTimeoutMS: 20000 });
      await client.connect();
      return client.db(this.dbName).collection('kv');
    });
  }
  // одно подключение на всех, даже если первые запросы пришли одновременно; не вышло — следующий запрос попробует снова
  _c() {
    if (!this.col) this.col = this._connect().catch((e) => { this.col = null; throw new Error('База данных не отвечает: ' + String(e.message || e).replace(/\/\/[^@/\s]*@/g, '//…@')); });
    return this.col;
  }
  _keep(d) { this.mem.set(d._id, { at: d.updatedAt ? +new Date(d.updatedAt) : 0, json: JSON.stringify(d.value ?? null), seen: Date.now() }); }
  // сверить всё, что в памяти, одним запросом; устаревшее забыть
  _recheck() {
    if (!this.checking) this.checking = (async () => {
      const t = Date.now(), ids = [...this.mem.keys()], c = await this._c();
      const at = new Map((await c.find({ _id: { $in: ids } }, { projection: { updatedAt: 1 } }).toArray()).map((d) => [d._id, +new Date(d.updatedAt || 0)]));
      for (const k of ids) { const m = this.mem.get(k); if (!m || m.seen > t) continue; if (at.get(k) === m.at) m.seen = Date.now(); else this.mem.delete(k); }
    })().finally(() => { this.checking = null; });
    return this.checking;
  }
  async get(k) {
    let m = this.mem.get(k);
    if (m && Date.now() - m.seen >= FRESH) { await this._recheck(); m = this.mem.get(k); }
    if (m) return JSON.parse(m.json);
    const d = await (await this._c()).findOne({ _id: k });
    if (!d) { this.mem.delete(k); return null; }
    if (HEAVY.test(k)) return d.value; // резервные копии в памяти не держим
    this._keep(d); return JSON.parse(this.mem.get(k).json);
  }
  async set(k, v) {
    const json = JSON.stringify(v ?? null), updatedAt = new Date();
    try { await (await this._c()).updateOne({ _id: k }, { $set: { value: JSON.parse(json), updatedAt } }, { upsert: true }); } catch (e) { this.mem.delete(k); throw e; }
    if (!HEAVY.test(k)) this.mem.set(k, { at: +updatedAt, json, seen: Date.now() });
  }
  async del(k) { await (await this._c()).deleteOne({ _id: k }); this.mem.delete(k); }
  // список ключей; заодно одним запросом подтягиваем всё новое — дальше недели читаются из памяти
  async keys(prefix = '') {
    const rx = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), c = await this._c();
    const list = await c.find({ _id: rx }, { projection: { updatedAt: 1 } }).toArray();
    const now = Date.now(), need = [];
    for (const d of list) { const m = this.mem.get(d._id); if (m && m.at === +new Date(d.updatedAt || 0)) m.seen = now; else if (!HEAVY.test(d._id)) need.push(d._id); }
    for (let i = 0; i < need.length; i += 20) for (const d of await c.find({ _id: { $in: need.slice(i, i + 20) } }).toArray()) this._keep(d);
    return list.map((d) => d._id);
  }
}
