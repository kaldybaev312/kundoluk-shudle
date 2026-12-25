// Резервные копии в том же хранилище (MongoDB или файлы): каждый день сами, по кнопке и перед восстановлением.
// Только для сервера: сжатие — из Node. Копия лежит под ключом «bak:<id>», список — «bakindex» (чтобы не читать сами копии).
import { gzipSync, gunzipSync } from 'zlib';
import { localNow } from './util.js';

const KEEP = { auto: 14, month: 12, manual: 10, before: 5, year: 10 }; // year — перед новым учебным годом
export class Backups {
  constructor(store, svc) { this.store = store; this.svc = svc; this.busy = null; }
  async list() { return ((await this.store.get('bakindex')) || { items: [] }).items; }
  // kind: auto — ежедневная, manual — по кнопке, before — перед восстановлением
  make(kind = 'manual', now = Date.now()) {
    const run = async () => {
      const t = localNow(now), data = await this.svc.backup();
      if (!data.dir && !data.load && !data.settings) return null; // программа ещё пустая
      const id = kind === 'auto' ? t.date : `${t.date}-${t.time.replace(':', '')}-${kind}-${Math.random().toString(36).slice(2, 5)}`;
      const gz = gzipSync(JSON.stringify(data)).toString('base64');
      await this.store.set('bak:' + id, { id, gz });
      const items = (await this.list()).filter((x) => x.id !== id);
      items.unshift({ id, kind, at: new Date(+now).toISOString(), size: gz.length, groups: ((data.dir || {}).groups || []).length, weeks: Object.keys(data).filter((k) => k.startsWith('week:')).length });
      const keep = this._keep(items);
      await this.store.set('bakindex', { items: keep });
      for (const x of items) if (!keep.includes(x)) await this.store.del('bak:' + x.id);
      return keep.find((x) => x.id === id);
    };
    this.busy = (this.busy || Promise.resolve()).catch(() => {}).then(run);
    return this.busy;
  }
  // сколько хранить: 14 последних дней и первая копия каждого месяца за год; ручные — 10, «перед восстановлением» — 5
  _keep(items) {
    const n = { auto: 0, manual: 0, before: 0, year: 0 }, out = new Set(), sorted = [...items].sort((a, b) => b.at.localeCompare(a.at));
    for (const x of sorted) if (n[x.kind]++ < KEEP[x.kind]) out.add(x);
    const first = new Map(); for (const x of sorted) if (x.kind === 'auto') first.set(x.id.slice(0, 7), x); // последний записанный — самый ранний в месяце
    [...first.values()].slice(0, KEEP.month).forEach((x) => out.add(x));
    return sorted.filter((x) => out.has(x));
  }
  async read(id) {
    const x = await this.store.get('bak:' + String(id));
    if (!x || !x.gz) { const e = new Error('Такой копии нет'); e.status = 404; throw e; }
    return JSON.parse(gunzipSync(Buffer.from(x.gz, 'base64')).toString('utf8'));
  }
  async restore(id) { const data = await this.read(id); const before = await this.make('before'); const r = await this.svc.restore(data); this.svc._log('backup', `Восстановлено из копии ${id}`); return { ...r, before: before && before.id }; }
  // раз в день: копии за сегодня ещё нет — сделать
  async tick(now = Date.now()) { const { date } = localNow(now); return (await this.list()).some((x) => x.id === date) ? null : this.make('auto', now); }
}
