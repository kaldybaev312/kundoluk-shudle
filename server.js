// Kundoluk+ · Расписание — сервер
import express from 'express';
import multer from 'multer';
import XLSX from 'xlsx';
import ExcelJS from 'exceljs';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { parseWorkbook } from './lib/parser.js';
import { ScheduleService } from './lib/service.js';
import { FileStore, MongoStore } from './lib/stores-node.js';
import { buildTeacherReport, buildGroupReport } from './lib/report-xlsx.js';
import { buildWorkbook, buildMonthWorkbook } from './lib/export-xlsx.js';
import * as docx from 'docx';
import { buildPlanReport, planReportName } from './lib/report-docx.js';
import { localNow } from './lib/util.js';
import { Access } from './lib/access-node.js';
import { Backups } from './lib/backup-node.js';
import { createRelay } from './lib/relay.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// .env без зависимостей
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* нет .env */ }

const env = process.env;
if (!env.TZ) env.TZ = 'Asia/Bishkek'; // сервер может стоять в другой стране, а расписание — по времени лицея
const store = env.MONGODB_URI ? new MongoStore(env.MONGODB_URI, env.MONGODB_DB || 'kundoluk_schedule') : new FileStore(env.DATA_DIR || path.join(__dirname, 'data'));
const svc = new ScheduleService(store);
const backups = new Backups(store, svc);

const app = express();
const jsonBody = express.json({ limit: '20mb' });
app.use((req, res, next) => (req.path.startsWith('/api/relay/') ? next() : jsonBody(req, res, next)));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024, files: 10 } });

// ---------- доступ ----------
// Роли: admin (завуч) — всё; manager (руководство) — только просмотр по адресам /api/ruk. Преподаватель входит по личной ссылке,
// ученик смотрит опубликованное расписание без входа.
app.set('trust proxy', 1); // за прокси Render: настоящий адрес нужен, чтобы ограничить подбор пароля
const access = new Access(store, env.ADMIN_PASSWORD || '');
const allow = (...roles) => async (req, res, next) => {
  try { if (roles.includes(await access.role(req.get('x-auth')))) return next(); res.status(401).json({ error: 'Нужен вход', auth: true }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
};
const requireAdmin = allow('admin');

const h = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); } catch (e) {
    const status = e.status || (e.code === 'CONFLICTS' ? 409 : 400);
    res.status(status).json({ error: e.message, code: e.code });
  }
};

app.post('/api/login', h((req) => access.loginAdmin((req.body || {}).password, req.ip)));
app.post('/api/ruk/login', h((req) => access.loginManager((req.body || {}).code, req.ip)));

// ---------- руководство: только просмотр ----------
const ruk = express.Router();
ruk.use(allow('manager', 'admin'));
ruk.get('/day', h((req) => svc.dayOverview(req.query.date)));
ruk.get('/subs', h((req) => svc.subsJournal({ from: req.query.from, to: req.query.to })));
ruk.get('/plan', h((req) => svc.planBrief(req.query.week)));
ruk.post('/plan-report.docx', (req, res) => sendPlanReport(res, localNow().weekId, req.body || {}));
app.use('/api/ruk', ruk);

// ---------- мост к Kundoluk: ретранслятор ----------
// Закладка «⚡» на вкладке kundoluk.edu.gov.kg шлёт «простые» запросы (text/plain, без предзапроса CORS).
const relay = createRelay();
const KD_ORIGIN = 'https://kundoluk.edu.gov.kg';
const relayRouter = express.Router();
relayRouter.use((req, res, next) => {
  if (req.get('origin') === KD_ORIGIN) { res.set('Access-Control-Allow-Origin', KD_ORIGIN); res.set('Vary', 'Origin'); }
  res.set('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.set('Access-Control-Allow-Methods', 'POST'); res.set('Access-Control-Allow-Headers', 'Content-Type'); return res.sendStatus(204); }
  next();
}, express.text({ type: () => true, limit: '5mb' }), (req, _res, next) => {
  try { req.body = typeof req.body === 'string' && req.body ? JSON.parse(req.body) : (req.body && typeof req.body === 'object' ? req.body : {}); } catch { req.body = {}; }
  next();
});
const relayErr = (res, e) => res.status(e.status || 500).json({ error: e.message });
relayRouter.post('/poll', async (req, res) => { try { res.json(await relay.poll(req.body.ch, { fresh: !!req.body.fresh })); } catch (e) { relayErr(res, e); } });
relayRouter.post('/result', (req, res) => { try { const b = req.body; res.json({ ok: relay.result(b.ch, b.id, b.status, b.text) }); } catch (e) { relayErr(res, e); } });
relayRouter.post('/call', async (req, res) => { try { res.json(await relay.call(req.body.ch, req.body)); } catch (e) { relayErr(res, e); } });
relayRouter.post('/status', (req, res) => res.json({ bridge: relay.alive(String(req.body.ch || '')) }));
relayRouter.post('/close', (req, res) => res.json({ ok: relay.close(String(req.body.ch || '')) }));
relayRouter.post('/capture', (req, res) => { try { res.json({ ok: relay.capture(req.body.ch, req.body.item || {}) }); } catch (e) { relayErr(res, e); } });
relayRouter.post('/captures', (req, res) => { try { res.json({ items: relay.captures(req.body.ch) }); } catch (e) { relayErr(res, e); } });
app.use('/api/relay', relayRouter);

// ---------- публичное API (сайт, журнал Kundoluk+) ----------
app.get('/api/public/schedule', (req, res, next) => { res.set('Access-Control-Allow-Origin', '*'); next(); }, h((req) => svc.publicSchedule({
  weekId: req.query.week, groupId: req.query.group, teacherId: req.query.teacher, groupCode: req.query.groupCode,
  kundolukTeacherId: req.query.kundolukTeacherId, kundolukGradeId: req.query.kundolukGradeId,
})));
// анкета преподавателя — по личной ссылке, без пароля администратора
app.get('/api/survey/:token', h((req) => svc.surveyGet(req.params.token)));
app.post('/api/survey/:token', h((req) => svc.surveySubmit(req.params.token, req.body || {})));
app.get('/api/survey-common/:ct/find', h((req) => svc.surveyFind(req.params.ct, req.query.q)));
app.post('/api/survey-common/:ct/claim', h((req) => svc.surveyClaim(req.params.ct, (req.body || {}).teacherId)));
app.get('/s/c/:ct', (req, res) => res.sendFile(path.join(__dirname, 'public', 'survey.html')));
app.get('/api/survey/:token/schedule', h((req) => svc.teacherSchedule(req.params.token, req.query.week)));
app.get('/api/survey/:token/home', h((req) => svc.teacherHome(req.params.token)));
app.get('/api/survey/:token/group/:g', h((req) => svc.teacherGroupWeek(req.params.token, req.params.g, req.query.week)));
app.get('/api/survey/:token/candidates', h((req) => svc.requestCandidates(req.params.token, req.query.date, String(req.query.ids || '').split(',').filter(Boolean))));
app.post('/api/survey/:token/requests', h((req) => svc.requestCreate(req.params.token, req.body || {})));
app.post('/api/survey/:token/requests/:id/withdraw', h((req) => svc.requestWithdraw(req.params.token, req.params.id)));
app.get('/api/public/group/:g', h((req) => svc.groupWeek(req.params.g, req.query.week)));
app.get('/s/:token', (req, res) => res.sendFile(path.join(__dirname, 'public', 'survey.html')));
app.get('/api/public/meta', (req, res, next) => { res.set('Access-Control-Allow-Origin', '*'); next(); }, h(async () => {
  const d = await svc.dir();
  return { groups: d.groups.filter((g) => !g.inactive).map(({ id, code, name, kundolukId }) => ({ id, code, name, kundolukId })), teachers: d.teachers.map(({ id, short, full, kundolukId }) => ({ id, short, full, kundolukId })), weeks: await svc.weeks(), currentWeek: localNow().weekId };
}));

// ---------- админка ----------
const api = express.Router();
api.use(requireAdmin);
api.get('/bootstrap', h(async () => ({ ...(await svc.bootstrap()), mode: 'server', storage: env.MONGODB_URI ? 'mongo' : 'file', open: access.open })));
api.get('/weeks/:w', h((req) => svc.getWeek(req.params.w)));
api.get('/weeks/:w/versions{/:v}', h((req) => svc.getVersion(req.params.w, req.params.v)));

api.post('/import/parse', upload.array('files'), h(async (req) => {
  const sheets = [];
  for (const f of req.files || []) {
    const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
    try {
      const wb = XLSX.read(f.buffer, { type: 'buffer', cellStyles: true });
      sheets.push(...parseWorkbook(wb, name));
    } catch (e) { sheets.push({ file: name, sheet: '-', ok: false, error: 'Не удалось прочитать файл: ' + e.message, groups: [], lessons: [], warnings: [] }); }
  }
  const preview = await svc.previewImport(sheets);
  return { ...preview, parsed: sheets };
}));
api.post('/import/apply', h((req) => svc.applyImport(req.body)));
api.post('/import/preview', h((req) => svc.previewImport(req.body.sheets || [], req.body)));
api.get('/cleanup-local', h(() => svc.cleanupLocal({ dry: true })));
api.post('/cleanup-local', h(() => svc.cleanupLocal()));
api.post('/subject-map/forget', h((req) => svc.forgetSubjectMap(req.body.groupId)));

api.post('/weeks/:w/lessons', h((req) => svc.upsertLesson(req.params.w, req.body)));
api.post('/weeks/:w/lessons/delete', h((req) => svc.deleteLessons(req.params.w, req.body.ids || [])));
api.post('/weeks/:w/lessons/:id/move', h((req) => svc.moveLesson(req.params.w, req.params.id, req.body)));
api.post('/weeks/:w/lock', h((req) => svc.lockLessons(req.params.w, req.body.ids || [], req.body.locked)));
api.post('/weeks/:w/undo', h((req) => svc.undo(req.params.w)));
api.post('/weeks/:w/clear', h((req) => svc.clearDraft(req.params.w, req.body.groupIds)));
api.post('/weeks/:w/reset', h((req) => svc.resetToPublished(req.params.w)));
api.post('/weeks/:w/copy-from', h((req) => svc.copyWeek(req.body.fromWeek, req.params.w, req.body.source)));
api.get('/weeks/:w/publish-preview', h((req) => svc.publishPreview(req.params.w)));
// ---------- pl3service (СКУД) ----------
const PL3_URL = (env.PL3_URL || '').replace(/\/+$/, ''), PL3_KEY = env.PL3_API_KEY || '';
const pl3On = () => !!(PL3_URL && PL3_KEY);
async function pl3Fetch(pathname, init = {}) {
  if (!pl3On()) { const e = new Error('Связь с pl3service не настроена: задайте PL3_URL и PL3_API_KEY на сервере'); e.status = 400; throw e; }
  const r = await fetch(PL3_URL + pathname, { ...init, headers: { 'Content-Type': 'application/json', 'X-Api-Key': PL3_KEY, ...(init.headers || {}) }, signal: AbortSignal.timeout(20000) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || `pl3service ответил ${r.status}`); e.status = 502; throw e; }
  return data;
}
async function pl3Send(weekId) {
  try {
    const payload = await svc.pl3Payload(weekId);
    const res = await pl3Fetch('/api/agent/teacher-schedule', { method: 'POST', body: JSON.stringify(payload) });
    await svc.pl3Log({ weekId, lessons: res.lessons, groups: res.groups, unmatched: res.unmatched || [] });
    return res;
  } catch (e) { await svc.pl3Log({ weekId, error: e.message }); throw e; }
}
api.get('/pl3/status', h(async () => ({ configured: pl3On(), url: PL3_URL ? PL3_URL.replace(/^https?:\/\//, '') : '', ...(await svc.pl3Log()) })));
api.post('/pl3/send/:w', h((req) => pl3Send(req.params.w)));
api.get('/pl3/staff-day', h(async (req) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date)) ? req.query.date : new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10);
  return svc.pl3StaffDay(await pl3Fetch('/api/agent/staff-day?date=' + date), date);
}));
api.post('/weeks/:w/publish', h(async (req) => {
  const r = await svc.publish(req.params.w, req.body || {});
  // после публикации — сразу в pl3service (в фоне, публикацию не задерживает)
  if (pl3On() && (await svc.settings()).pl3AutoSend !== false) pl3Send(req.params.w).catch(() => {});
  return { ...r, pl3: pl3On() };
}));
api.post('/weeks/:w/generate', h((req) => svc.generate(req.params.w, req.body || {})));
api.post('/weeks/:w/generate/apply', h((req) => svc.applyGenerated(req.params.w, req.body.lessons || [])));
api.get('/weeks/:w/export.xlsx', async (req, res) => {
  try {
    const data = await svc.exportData(req.params.w, req.query.which || 'draft', req.query.version);
    const wb = await buildWorkbook(ExcelJS, data);
    const name = `Расписание_${req.params.w}${req.query.which === 'published' ? '' : '_черновик'}.xlsx`;
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    await wb.xlsx.write(res); res.end();
  } catch (e) { res.status(400).json({ error: e.message }); }
});

api.get('/months/:m/export.xlsx', async (req, res) => {
  try {
    const wb = await buildMonthWorkbook(ExcelJS, await svc.exportMonth(req.params.m, String(req.query.which || 'auto')));
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`Расписание_${req.params.m}.xlsx`)}`);
    await wb.xlsx.write(res); res.end();
  } catch (e) { res.status(400).json({ error: e.message }); }
});

api.get('/load', h((req) => svc.loadReport(req.query.week || localNow().weekId)));
// ---------- архив ----------
api.get('/archive', h(() => svc.archiveList()));
api.get('/archive/unmatched', h(() => svc.archiveUnmatched()));
api.get('/archive/weeks/:w', h((req) => svc.archiveWeek(req.params.w)));
api.post('/archive/import', h((req) => svc.archiveImport(req.body || {})));
// файл архива: JSON «schedule-paper/1» или Excel (лист «Все занятия» — Дата, Группа, Предмет, Преподаватель, Часы…)
api.post('/archive/import-file', upload.single('file'), h(async (req) => {
  const f = req.file; if (!f) { const e = new Error('Нет файла'); e.status = 400; throw e; }
  const mode = req.body && req.body.mode === 'missing' ? 'missing' : 'replace';
  if (/\.json$/i.test(f.originalname) || f.buffer[0] === 0x7b) return svc.archiveImport({ format: 'paper', data: JSON.parse(f.buffer.toString('utf8')), mode });
  const wb = XLSX.read(f.buffer, { type: 'buffer', cellDates: true });
  const pick = wb.SheetNames.find((n) => /все занятия/i.test(n)) || wb.SheetNames.find((n) => { const r = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, range: 0 })[0] || []; return r.some((c) => /^дата/i.test(String(c))) && r.some((c) => /^группа/i.test(String(c))); });
  if (!pick) { const e = new Error('В Excel не найден лист с колонками «Дата», «Группа», «Предмет», «Преподаватель»'); e.status = 400; throw e; }
  return svc.archiveImport({ format: 'rows', data: XLSX.utils.sheet_to_json(wb.Sheets[pick], { header: 1, raw: true, defval: null }), mode });
}));
api.post('/archive/weeks/:w/edit', h((req) => svc.archiveEdit(req.params.w, req.body || {})));
api.post('/archive/map', h((req) => svc.archiveMap(req.body || {})));
api.post('/archive/rematch', h(() => svc.archiveRematch()));
api.post('/archive/replace-teacher', h((req) => svc.archiveReplaceTeacher(req.body || {})));
api.post('/archive/delete', h((req) => svc.archiveDeleteWeeks((req.body || {}).weeks || [])));
api.get('/archive/suggest', h(() => svc.archiveSuggest()));
api.get('/archive/groups', h(() => svc.archiveGroups()));
api.get('/archive/groups/:id', h((req) => svc.archiveGroup(req.params.id)));
api.get('/archive/clashes', h(() => svc.archiveClashes()));
api.post('/archive/joint', h((req) => svc.archiveMarkJoint(req.body || {})));
api.post('/archive/fill-surveys', h((req) => svc.archiveFillSurveys(req.body || {})));
api.post('/archive/weeks/:w/to-draft', h((req) => svc.archiveToDraft(req.params.w, (req.body || {}).target, req.body || {})));
api.post('/archive/suggest', h((req) => svc.archiveApplySuggest((req.body || {}).ids || [])));
// ---------- отчёты преподавателей ----------
const dateQ = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : undefined);
api.get('/reports/teachers', h((req) => svc.teachersSummary({ from: dateQ(req.query.from), to: dateQ(req.query.to) })));
api.get('/reports/teacher/:id', h((req) => svc.teacherLessons(req.params.id, { from: dateQ(req.query.from), to: dateQ(req.query.to) })));
api.get('/reports/groups', h((req) => svc.groupsMonthly({ from: dateQ(req.query.from), to: dateQ(req.query.to) })));
api.get('/reports/groups.xlsx', async (req, res) => {
  try {
    const from = dateQ(req.query.from), to = dateQ(req.query.to);
    const rep = await svc.groupsMonthly({ from, to, groupId: req.query.group ? String(req.query.group) : undefined });
    const wb = await buildGroupReport(ExcelJS, rep, { from, to });
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('Уроки_по_группам.xlsx')}`);
    await wb.xlsx.write(res); res.end();
  } catch (e) { res.status(400).json({ error: e.message }); }
});
api.get('/reports/teachers.xlsx', async (req, res) => {
  try {
    const from = dateQ(req.query.from), to = dateQ(req.query.to);
    const ids = req.query.teacher ? [String(req.query.teacher)] : (await svc.teachersSummary({ from, to })).map((x) => x.teacherId);
    const reports = [];
    for (const id of ids) { const r = await svc.teacherLessons(id, { from, to }); if (r.rows.length) reports.push(r); }
    const wb = await buildTeacherReport(ExcelJS, reports, { from, to });
    const name = reports.length === 1 ? `Часы_${reports[0].teacher.short}.xlsx` : `Часы_преподавателей${from ? '_' + from : ''}${to ? '_' + to : ''}.xlsx`;
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    await wb.xlsx.write(res); res.end();
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// завуч исправляет анкету преподавателя (та же форма, отметка «исправлено завучем»)
api.post('/survey-admin/edit/:token', h((req) => svc.surveySubmit(req.params.token, req.body || {}, { byAdmin: true })));
api.put('/load', h((req) => svc.saveLoad(req.body.rows || [])));
api.post('/load/derive', h((req) => svc.deriveLoad(req.body.weekId, req.body.groupIds)));

api.put('/directory', h((req) => svc.saveDirectory(req.body || {})));
api.post('/directory/merge-teachers', h((req) => svc.mergeTeachers(req.body.fromId, req.body.toId)));
api.put('/settings', h((req) => svc.saveSettings(req.body || {})));

// данные, полученные браузером через мост
api.post('/kundoluk/directory', h(async (req) => { const r = await svc.applyKundolukDirectory(req.body || {}); await svc.archiveAutoRematch().catch(() => null); return r; }));
api.post('/kundoluk/load', h(async (req) => { const r = await svc.importKundolukLoad(req.body || {}); await svc.archiveAutoRematch().catch(() => null); svc._log('kundoluk', `Нагрузка из Kundoluk: ${r.groups} групп, ${r.rows} строк`); return r; }));
api.post('/kundoluk/weeks', h((req) => svc.applyKundolukWeeks(req.body || {})));
api.post('/graph/from-kundoluk', h((req) => svc.graphFromKundoluk(req.body.types)));
api.post('/graph/paint', h((req) => svc.paintGraph(req.body || {})));
// отчёт для руководства в Word: { groupIds: [] — только эти группы, detail — страница на каждую группу }
api.post('/weeks/:w/plan-report.docx', (req, res) => sendPlanReport(res, req.params.w, req.body || {}));
async function sendPlanReport(res, weekId, { groupIds, detail }) {
  try {
    const data = await svc.planReport(weekId, { groupIds });
    if (!data.groups.length) throw new Error('В отчёт не попала ни одна группа: нужна нагрузка с часами в год');
    const buf = await docx.Packer.toBuffer(buildPlanReport(docx, data, { detail: detail !== false }));
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(planReportName(data))}`);
    res.send(buf);
  } catch (e) { res.status(400).json({ error: e.message }); }
}
api.post('/weeks/:w/simulate', h((req) => svc.simulate(req.params.w, req.body || {})));
api.post('/weeks/:w/apply-graph', h((req) => svc.applyGraphToWeek(req.params.w)));
api.get('/weeks/:w/forecast/:g', h((req) => svc.forecast(req.params.w, req.params.g)));
api.get('/weeks/:w/lessons/:id/substitutes', h((req) => svc.substitutes(req.params.w, req.params.id)));
api.post('/weeks/:w/lessons/:id/substitute', h((req) => svc.setSubstitute(req.params.w, req.params.id, req.body.teacherId || null)));
api.post('/weeks/:w/lessons/:id/cancel', h((req) => svc.cancelLesson(req.params.w, req.params.id, req.body.reason || null)));
api.post('/weeks/:w/absence', h((req) => svc.absence(req.params.w, req.body.teacherId, req.body.days)));
api.post('/weeks/:w/substitutes', h((req) => svc.applySubstitutes(req.params.w, req.body.pairs)));
api.post('/bells/local', h((req) => svc.saveLocalBells(req.body.bells)));
api.post('/rules/groups', h((req) => svc.saveGroupRules(req.body.rules)));
api.post('/rules/subjects', h((req) => svc.saveSubjectRules(req.body.rules)));
api.post('/weeks/:w/fix-taught', h((req) => svc.fixTaught(req.params.w, req.body || {})));
api.post('/import/archive', h((req) => svc.importArchive(req.body)));
api.post('/weeks/:w/prepare', h((req) => svc.prepareWeek(req.params.w, req.body || {})));
api.get('/setup', h((req) => svc.setupStatus(req.query.week)));
api.get('/weeks/:w/attention', h((req) => svc.attention(req.params.w)));
api.get('/journal', h(() => svc.journal()));
api.post('/survey-admin/common', h((req) => svc.surveyCommon(req.body || {})));
api.get('/survey-admin/links', h(() => svc.surveyLinks()));
api.get('/survey-admin/review', h(() => svc.surveyReview()));
api.post('/survey-admin/review', h((req) => svc.surveyDecide(req.body.teacherId, req.body.itemId, req.body.action)));
api.post('/groups/delete', h((req) => svc.deleteGroups(req.body.ids)));
api.post('/groups/restore-kd', h((req) => svc.restoreKdGroups(req.body.ids)));
api.get('/weeks/:w/kundoluk-plan', h((req) => svc.kundolukPlan(req.params.w, req.query.version)));
api.post('/weeks/:w/kundoluk-subs', h((req) => svc.markKundolukSubs(req.params.w, (req.body || {}).marks || {})));
api.post('/weeks/:w/kundoluk-pushed', h((req) => svc.markKundolukPushed(req.params.w, req.body.version, req.body.result || {})));

api.get('/backup', h(() => svc.backup()));
api.post('/restore', h(async (req) => { await backups.make('before'); return svc.restore(req.body || {}); }));
// ежедневные копии в базе
api.get('/backups', h(() => backups.list()));
api.post('/backups', h(() => backups.make('manual')));
api.get('/backups/:id', h((req) => backups.read(req.params.id)));
api.post('/backups/:id/restore', h((req) => backups.restore(req.params.id)));
// вход руководства: включить с кодом, сменить код, выключить
api.get('/access', h(() => access.status()));
api.post('/access/manager', h((req) => access.setManager((req.body || {}).code)));
// заявки преподавателей
api.get('/requests', h((req) => svc.requestList({ status: req.query.status || null })));
api.get('/requests/:id/plan', h((req) => svc.requestPlan(req.params.id)));
api.post('/requests/:id/accept', h(async (req) => {
  const r = await svc.requestAccept(req.params.id, req.body || {});
  if (r.version && pl3On() && (await svc.settings()).pl3AutoSend !== false) pl3Send(r.request.weekId).catch(() => {});
  return r;
}));
api.post('/requests/:id/decline', h((req) => svc.requestDecline(req.params.id, (req.body || {}).note)));
// долгое отсутствие, «как прошёл день», П/П по дате начала, новый учебный год
const after = (weekIds) => svc.settings().then((s) => { if (pl3On() && s.pl3AutoSend !== false) for (const w of weekIds) pl3Send(w).catch(() => {}); });
api.get('/away', h(() => svc.awayList()));
api.post('/away', h((req) => svc.awaySave(req.body || {})));
api.get('/away/:id/plan', h((req) => svc.awayPlan(req.params.id)));
api.post('/away/:id/apply', h(async (req) => { const r = await svc.awayApply(req.params.id, req.body || {}); after(r.published); return r; }));
api.post('/away/:id/end', h((req) => svc.awayEnd(req.params.id, (req.body || {}).to || null)));
api.get('/day', h((req) => svc.dayReport(req.query.date)));
api.post('/day/:date', h(async (req) => { const r = await svc.dayMark(req.params.date, req.body || {}); if (r.changed) after([localNow(Date.parse(req.params.date + 'T00:00:00Z')).weekId]); return r; }));
api.post('/graph/practice-start', h((req) => svc.practiceStart(req.body || {})));
api.post('/rooms/from-sheets', h((req) => svc.roomsFromSheets((req.body || {}).sheets || [])));
api.get('/year', h(() => svc.yearPreview()));
api.post('/year', h(async (req) => { if (!(await svc.yearPreview()).can) return svc.yearStart({}); await backups.make('year'); return svc.yearStart(req.body || {}); }));
api.get('/subs', h((req) => svc.subsJournal({ from: req.query.from, to: req.query.to })));
api.post('/weeks/:w/fill-rooms', h((req) => svc.fillRooms(req.params.w, req.body || {})));
app.use('/api', api);

// ---------- статика ----------
app.use('/lib', express.static(path.join(__dirname, 'lib')));
app.use(express.static(path.join(__dirname, 'public')));
for (const [url, file] of [['/view', 'view.html'], ['/ruk', 'ruk.html'], ['/vhod', 'vhod.html']]) app.get(url, (req, res) => res.sendFile(path.join(__dirname, 'public', file)));

const port = +env.PORT || 3070;
// автопилот: каждые 10 минут проверяем, не пора ли подготовить следующую неделю
const backupTick = () => backups.tick().then((r) => r && console.log('Копия за день:', r.id)).catch((e) => console.error('Копия за день:', e.message));
setInterval(backupTick, 10 * 60 * 1000); setTimeout(backupTick, 20000);
const tick = () => svc.autopilotTick().then((r) => r && console.log('Автопилот:', JSON.stringify(r))).catch((e) => console.error('Автопилот:', e.message));
setInterval(tick, 10 * 60 * 1000); setTimeout(tick, 15000);
if (env.MONGODB_URI) store.keys('dir').then(() => console.log('База данных подключена')).catch((e) => console.error(e.message)); // подключаемся заранее, чтобы первый экран открылся быстро
app.listen(port, () => console.log(`Расписание: http://localhost:${port}  (хранилище: ${env.MONGODB_URI ? 'MongoDB' : 'файлы'}; Kundoluk — через закладку «⚡ Мост расписания»)`));
