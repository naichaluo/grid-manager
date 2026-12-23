import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';

// Use isolated temp DB for smoke test
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grid-smoke-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.POSTER_DIR = path.join(tmpDir, 'posters');

const { buildApp } = await import('../src/server.mjs');
const { todayCN, addDays, closeDb } = await import('../src/db.mjs');

const app = buildApp();
await app.ready();

const today = todayCN();
const yesterday = addDays(today, -1);

function extractCookie(res) {
  const sc = res.headers['set-cookie'];
  if (!sc) return '';
  const first = Array.isArray(sc) ? sc[0] : sc;
  return first.split(';')[0];
}

try {
  // 1. Health check
  const health = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().ok, true);

  // 2. Admin login
  const loginAdmin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { phone: '13800000000', password: 'admin123' },
  });
  assert.equal(loginAdmin.statusCode, 200);
  const adminCookie = extractCookie(loginAdmin);
  assert.ok(adminCookie.startsWith('grid_sid='));

  // 3. Create 2-day sprint campaign
  const campRes = await app.inject({
    method: 'POST',
    url: '/api/campaigns',
    headers: { cookie: adminCookie },
    payload: {
      name: '两日测试冲刺',
      cycleType: '2day',
      startDate: yesterday,
      endDate: today,
    },
  });
  assert.equal(campRes.statusCode, 200);
  const campaignId = campRes.json().id;
  assert.ok(campaignId > 0);

  // 4. Download import template
  const tplRes = await app.inject({
    method: 'GET',
    url: '/api/import/template',
    headers: { cookie: adminCookie },
  });
  assert.equal(tplRes.statusCode, 200);
  const tplWb = new ExcelJS.Workbook();
  await tplWb.xlsx.load(tplRes.rawPayload);
  assert.equal(tplWb.worksheets[0].name, '目标导入模板');

  // 5. Build custom Excel file & upload import (auto-creates 2 members + 1 new business)
  const impWb = new ExcelJS.Workbook();
  const ws = impWb.addWorksheet('Sheet1');
  ws.addRow(['手机号', '姓名', '人员类型', '片区', '宽带新增', '千兆升级']);
  ws.addRow(['13911110001', '城关代理商A', '代理商', '城关片区', 10, 6]);
  ws.addRow(['13922220002', '直销队员B', '直销队员', '文井片区', 8, 4]);
  const impBuf = Buffer.from(await impWb.xlsx.writeBuffer());

  const boundary = '----GridSmokeBoundary7MA4YWxkTrZu0gW';
  const bodyBuf = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="targets.xlsx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`
    ),
    impBuf,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);

  const impRes = await app.inject({
    method: 'POST',
    url: `/api/campaigns/${campaignId}/import`,
    headers: {
      cookie: adminCookie,
      'content-type': `multipart/form-data; boundary=${boundary}`,
    },
    payload: bodyBuf,
  });
  assert.equal(impRes.statusCode, 200, impRes.body);
  const impJson = impRes.json();
  assert.equal(impJson.createdUsers, 2);
  assert.equal(impJson.createdBusinesses, 1);
  assert.equal(impJson.upsertedTargets, 4);

  // 6. Agent logs in with default password 123456 and submits yesterday + today daily increments
  const loginAgent = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { phone: '13911110001', password: '123456' },
  });
  assert.equal(loginAgent.statusCode, 200);
  const agentCookie = extractCookie(loginAgent);

  const myTargets = await app.inject({
    method: 'GET',
    url: `/api/my/targets?campaignId=${campaignId}&date=${yesterday}`,
    headers: { cookie: agentCookie },
  });
  assert.equal(myTargets.statusCode, 200);
  const tItems = myTargets.json().items;
  assert.equal(tItems.length, 2);

  // Admin updates business adminNote and agent sees it on /api/my/targets
  const setNoteRes = await app.inject({
    method: 'PATCH',
    url: `/api/businesses/${tItems[0].businessId}`,
    headers: { cookie: adminCookie },
    payload: { adminNote: '测试管理员任务说明' },
  });
  assert.equal(setNoteRes.statusCode, 200);
  const myTargetsWithNote = await app.inject({
    method: 'GET',
    url: `/api/my/targets?campaignId=${campaignId}&date=${yesterday}`,
    headers: { cookie: agentCookie },
  });
  assert.equal(myTargetsWithNote.statusCode, 200);
  const notedItem = myTargetsWithNote.json().items.find((x) => x.businessId === tItems[0].businessId);
  assert.equal(notedItem.adminNote, '测试管理员任务说明');

  // Submit yesterday: 宽带=3, 千兆=2
  const repY = await app.inject({
    method: 'POST',
    url: '/api/my/reports',
    headers: { cookie: agentCookie },
    payload: {
      campaignId,
      reportDate: yesterday,
      items: [
        { targetId: tItems[0].targetId, actualValue: 3, note: '昨日外呼' },
        { targetId: tItems[1].targetId, actualValue: 2 },
      ],
    },
  });
  assert.equal(repY.statusCode, 200);

  // Submit today: 宽带=5, 千兆=4 -> cumulative should be 8 and 6!
  const repT = await app.inject({
    method: 'POST',
    url: '/api/my/reports',
    headers: { cookie: agentCookie },
    payload: {
      campaignId,
      reportDate: today,
      items: [
        { targetId: tItems[0].targetId, actualValue: 5, note: '今日进村' },
        { targetId: tItems[1].targetId, actualValue: 4 },
      ],
    },
  });
  assert.equal(repT.statusCode, 200);

  const verifyMy = await app.inject({
    method: 'GET',
    url: `/api/my/targets?campaignId=${campaignId}&date=${today}`,
    headers: { cookie: agentCookie },
  });
  const verifiedItems = verifyMy.json().items;
  const broadband = verifiedItems.find((x) => x.businessName === '宽带新增');
  const gigabit = verifiedItems.find((x) => x.businessName === '千兆升级');
  assert.equal(broadband.todayActual, 5);
  assert.equal(broadband.cumActual, 8);
  assert.equal(broadband.rate, 80);
  assert.equal(gigabit.todayActual, 4);
  assert.equal(gigabit.cumActual, 6);
  assert.equal(gigabit.rate, 100);

  // Verify clearIfZero undo cleanly deletes the daily_reports row for a member
  const loginSales = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { phone: '13922220002', password: '123456' },
  });
  assert.equal(loginSales.statusCode, 200);
  const salesCookie = extractCookie(loginSales);
  const salesTargets = (
    await app.inject({
      method: 'GET',
      url: `/api/my/targets?campaignId=${campaignId}&date=${today}`,
      headers: { cookie: salesCookie },
    })
  ).json().items;
  const tapDone = await app.inject({
    method: 'POST',
    url: '/api/my/reports',
    headers: { cookie: salesCookie },
    payload: {
      campaignId,
      reportDate: today,
      items: [{ targetId: salesTargets[0].targetId, actualValue: 1, clearIfZero: true }],
    },
  });
  assert.equal(tapDone.statusCode, 200);
  const tapUndo = await app.inject({
    method: 'POST',
    url: '/api/my/reports',
    headers: { cookie: salesCookie },
    payload: {
      campaignId,
      reportDate: today,
      items: [{ targetId: salesTargets[0].targetId, actualValue: 0, clearIfZero: true }],
    },
  });
  assert.equal(tapUndo.statusCode, 200);
  const afterUndo = (
    await app.inject({
      method: 'GET',
      url: `/api/my/targets?campaignId=${campaignId}&date=${today}`,
      headers: { cookie: salesCookie },
    })
  ).json().items[0];
  assert.equal(afterUndo.hasDayReport, false);
  assert.equal(afterUndo.cumActual, 0);

  // 7. Verify dashboard & unreported list (直销队员B hasn't reported today)
  const dashRes = await app.inject({
    method: 'GET',
    url: `/api/dashboard?campaignId=${campaignId}&date=${today}`,
    headers: { cookie: adminCookie },
  });
  assert.equal(dashRes.statusCode, 200);
  const dash = dashRes.json();
  assert.equal(dash.summary.totalTodayActual, 9);
  assert.equal(dash.summary.totalCumActual, 14);
  assert.equal(dash.summary.assignedMemberCount, 2);
  assert.equal(dash.summary.reportedTodayCount, 1);
  assert.equal(dash.unreportedMembers.length, 1);
  assert.equal(dash.unreportedMembers[0].name, '直销队员B');

  // 8. Verify leaderboard (public to agent too!)
  const lbRes = await app.inject({
    method: 'GET',
    url: `/api/leaderboard?campaignId=${campaignId}&date=${today}&scope=cumulative`,
    headers: { cookie: agentCookie },
  });
  assert.equal(lbRes.statusCode, 200);
  const lb = lbRes.json();
  assert.equal(lb.rows.length, 2);
  assert.equal(lb.rows[0].name, '城关代理商A');
  assert.equal(lb.rows[0].rank, 1);

  // 9. Verify daily Excel export (2 sheets)
  const expRes = await app.inject({
    method: 'GET',
    url: `/api/export/daily?campaignId=${campaignId}&date=${today}`,
    headers: { cookie: adminCookie },
  });
  assert.equal(expRes.statusCode, 200);
  const expWb = new ExcelJS.Workbook();
  await expWb.xlsx.load(expRes.rawPayload);
  assert.equal(expWb.worksheets.length, 2);
  assert.equal(expWb.worksheets[0].name, '当日完成明细');
  assert.equal(expWb.worksheets[1].name, '周期累计进度汇总');

  // 10. Non-admin cannot export or access /api/users
  const forbiddenExp = await app.inject({
    method: 'GET',
    url: `/api/export/daily?campaignId=${campaignId}&date=${today}`,
    headers: { cookie: agentCookie },
  });
  assert.equal(forbiddenExp.statusCode, 403);

  // 11. Admin uploads daily poster & agent reads home-summary + image file
  const sampleSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><rect width="800" height="500" fill="#0052d9"/></svg>');
  const pBound = '----GridPosterBoundary98765';
  const posterBody = Buffer.concat([
    Buffer.from(`--${pBound}\r\nContent-Disposition: form-data; name="posterDate"\r\n\r\n${today}\r\n`),
    Buffer.from(`--${pBound}\r\nContent-Disposition: form-data; name="title"\r\n\r\n测试当日战报图\r\n`),
    Buffer.from(`--${pBound}\r\nContent-Disposition: form-data; name="file"; filename="daily.svg"\r\nContent-Type: image/svg+xml\r\n\r\n`),
    sampleSvg,
    Buffer.from(`\r\n--${pBound}--\r\n`),
  ]);
  const upRes = await app.inject({
    method: 'POST',
    url: '/api/posters',
    headers: { cookie: adminCookie, 'content-type': `multipart/form-data; boundary=${pBound}` },
    payload: posterBody,
  });
  assert.equal(upRes.statusCode, 200, upRes.body);
  const uploadedPoster = upRes.json().poster;
  assert.equal(uploadedPoster.title, '测试当日战报图');

  const homeRes = await app.inject({
    method: 'GET',
    url: `/api/home-summary?date=${today}`,
    headers: { cookie: agentCookie },
  });
  assert.equal(homeRes.statusCode, 200);
  const home = homeRes.json();
  assert.equal(home.poster.title, '测试当日战报图');
  assert.equal(home.rankHint.myRank, 1);

  // Verify admin promo banner auto-matches date and expires on other dates
  const setBanner = await app.inject({
    method: 'PUT',
    url: '/api/banner',
    headers: { cookie: adminCookie },
    payload: { text: '测试临时激励横幅', activeDate: today },
  });
  assert.equal(setBanner.statusCode, 200);
  const homeWithBanner = (
    await app.inject({ method: 'GET', url: `/api/home-summary?date=${today}`, headers: { cookie: agentCookie } })
  ).json();
  assert.equal(homeWithBanner.banner.text, '测试临时激励横幅');
  const homeNextDay = (
    await app.inject({ method: 'GET', url: `/api/home-summary?date=${addDays(today, 1)}`, headers: { cookie: agentCookie } })
  ).json();
  assert.equal(homeNextDay.banner, null);

  const imgRes = await app.inject({
    method: 'GET',
    url: uploadedPoster.url,
    headers: { cookie: agentCookie },
  });
  assert.equal(imgRes.statusCode, 200);
  assert.ok(imgRes.rawPayload.length > 20);

  const delPoster = await app.inject({
    method: 'DELETE',
    url: `/api/posters/${uploadedPoster.id}`,
    headers: { cookie: adminCookie },
  });
  assert.equal(delPoster.statusCode, 200);

  console.log('ALL 11 END-TO-END SMOKE TESTS PASSED!');
} finally {
  await app.close();
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
