import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRelay, PATH_OK } from '../lib/relay.js';

const CH = 'a'.repeat(64);

test('relay: задание через мост, ответ возвращается программе', async () => {
  const r = createRelay({ pollMs: 200, callMs: 500, pickupMs: 300 });
  assert.deepEqual(await r.call(CH, { path: '/grade/getgradedatagridlistpaged' }), { status: 0, bridge: false });
  const poll = r.poll(CH, { fresh: true });
  assert.equal(r.alive(CH), true);
  const call = r.call(CH, { path: '/UniStaffLoad/GetUniStaffLoadDataGridListPaged?educationYear=2027', body: '{}' });
  const { jobs } = await poll;
  assert.equal(jobs[0].path, '/UniStaffLoad/GetUniStaffLoadDataGridListPaged?educationYear=2027');
  assert.equal(r.result(CH, jobs[0].id, 200, '{"resultCode":0}'), true);
  assert.deepEqual(await call, { status: 200, text: '{"resultCode":0}' });
});

test('relay: только разрешённые пути — журнал и ученики не проходят', async () => {
  for (const p of ['/UniStaffLoad/GetUniStaffLoadDetail', '/grade/getgrade', '/room/GetSchoolRoomList', '/unischedule/getunieduprocessscheduledatagridlistpaged?educationYear=2027', '/account/refreshsession'])
    assert.ok(PATH_OK.test(p), p);
  for (const p of ['/student/querystudentdetail', '/studentportfolio/queryStudentSocialDetail', '/journal/NewMarkItemsJournal', '/account/login', '/../student/x', 'http://evil'])
    assert.ok(!PATH_OK.test(p), p);
  const r = createRelay();
  assert.equal((await r.call(CH, { path: '/student/update' })).status, 403);
});

test('relay: вкладку закрыли — быстрая ошибка; выход — мост выключается', async () => {
  const r = createRelay({ pollMs: 100, callMs: 5000, pickupMs: 150 });
  await r.poll(CH);
  const t0 = Date.now();
  assert.equal((await r.call(CH, { path: '/grade/getgrade' })).bridge, false);
  assert.ok(Date.now() - t0 < 1000);
  const waiting = r.poll(CH, { fresh: true });
  assert.equal(r.close(CH), true);
  assert.deepEqual(await waiting, { jobs: [], closed: true });
  assert.deepEqual(await r.poll(CH), { jobs: [], closed: true });
  assert.equal(r.alive(CH), false);
  const again = r.poll(CH, { fresh: true });
  assert.equal(r.alive(CH), true);
  r.close(CH); await again;
});
