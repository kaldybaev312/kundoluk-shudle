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

export class MongoStore {
  constructor(uri, dbName = 'kundoluk_schedule') { this.uri = uri; this.dbName = dbName; this.col = null; }
  async _c() {
    if (this.col) return this.col;
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient(this.uri);
    await client.connect();
    this.col = client.db(this.dbName).collection('kv');
    return this.col;
  }
  async get(k) { const d = await (await this._c()).findOne({ _id: k }); return d ? d.value : null; }
  async set(k, v) { await (await this._c()).updateOne({ _id: k }, { $set: { value: v, updatedAt: new Date() } }, { upsert: true }); }
  async del(k) { await (await this._c()).deleteOne({ _id: k }); }
  async keys(prefix = '') {
    const rx = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return (await (await this._c()).find({ _id: rx }, { projection: { _id: 1 } }).toArray()).map((d) => d._id);
  }
}
