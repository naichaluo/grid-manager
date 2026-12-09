import fs from 'node:fs';
import path from 'node:path';
import { getDb, POSTER_DIR, todayCN, nowIsoCN, addDays, hashPassword, withTransaction } from '../src/db.mjs';

const db = getDb();
const today = todayCN();
const yesterday = addDays(today, -1);
const tomorrow = addDays(today, 1);
const weekEnd = addDays(today, 5);
const now = nowIsoCN();

const demoMembers = [
  ['13800001001', '城关中心营业厅（张伟）', 'agent', '城关片区'],
  ['13800001002', '文井镇移动专营店（李芳）', 'agent', '文井片区'],
  ['13800001003', '锦屏大道代理点（王强）', 'agent', '锦屏片区'],
  ['13800001004', '川河镇合作渠道（陈敏）', 'agent', '川河片区'],
  ['13800002001', '赵明', 'sales', '城关片区'],
  ['13800002002', '周丽', 'sales', '文井片区'],
  ['13800002003', '刘洋', 'sales', '锦屏片区'],
  ['13800002004', '孙浩', 'sales', '川河片区'],
  ['13800002005', '吴雪', 'sales', '城关片区'],
  ['13800002006', '郑凯', 'sales', '文井片区'],
];

withTransaction(db, () => {
  const insUser = db.prepare(`
    INSERT OR IGNORE INTO users (phone, name, role, member_type, area, password_hash, is_active, created_at, updated_at)
    VALUES (?, ?, 'member', ?, ?, ?, 1, ?, ?)
  `);
  const defaultHash = hashPassword('123456');
  for (const [phone, name, mtype, area] of demoMembers) {
    insUser.run(phone, name, mtype, area, defaultHash, now, now);
  }

  const members = db.prepare(`SELECT id, phone, name, member_type FROM users WHERE role = 'member' ORDER BY id ASC`).all();
  const businesses = db.prepare(`SELECT id, name FROM businesses WHERE is_active = 1 ORDER BY sort_order ASC`).all();

  const existingCampaigns = db.prepare(`SELECT COUNT(*) AS c FROM campaigns`).get().c;
  if (existingCampaigns === 0) {
    // 1. 2-day sprint campaign covering yesterday..today (so today & cumulative both shine!)
    const c1 = Number(
      db.prepare(`
        INSERT INTO campaigns (name, cycle_type, start_date, end_date, status, remark, created_at)
        VALUES (?, '2day', ?, ?, 'active', '两日重点业务冲刺，每日18:00前完成填报', ?)
      `).run(`${yesterday.slice(5)}~${today.slice(5)} 两日冲刺目标`, yesterday, today, now).lastInsertRowid
    );

    // 2. Weekly campaign covering yesterday..weekEnd
    const c2 = Number(
      db.prepare(`
        INSERT INTO campaigns (name, cycle_type, start_date, end_date, status, remark, created_at)
        VALUES (?, 'weekly', ?, ?, 'active', '本周全网重点指标进度追踪', ?)
      `).run(`本周重点业务周目标 (${yesterday.slice(5)}~${weekEnd.slice(5)})`, yesterday, weekEnd, now).lastInsertRowid
    );

    const insTarget = db.prepare(`
      INSERT OR IGNORE INTO targets (campaign_id, user_id, business_id, target_value, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    const insReport = db.prepare(`
      INSERT OR IGNORE INTO daily_reports (target_id, campaign_id, user_id, business_id, report_date, actual_value, note, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const baseTargets2Day = [8, 10, 6, 8, 4]; // 宽带、放号、智家、移网、携转
    const baseTargetsWeek = [25, 30, 18, 24, 12];

    members.forEach((m, mIdx) => {
      const factor = m.member_type === 'agent' ? 1.2 : 1.0;
      businesses.forEach((b, bIdx) => {
        const t2 = Math.round((baseTargets2Day[bIdx] || 6) * factor);
        const tW = Math.round((baseTargetsWeek[bIdx] || 18) * factor);
        const tid1 = Number(insTarget.run(c1, m.id, b.id, t2, now).lastInsertRowid);
        const tid2 = Number(insTarget.run(c2, m.id, b.id, tW, now).lastInsertRowid);

        // Yesterday reports for all members
        const yVal = Math.max(1, Math.round(t2 * (0.25 + ((mIdx * 7 + bIdx * 3) % 5) * 0.08)));
        if (tid1) insReport.run(tid1, c1, m.id, b.id, yesterday, yVal, '', now);
        if (tid2) insReport.run(tid2, c2, m.id, b.id, yesterday, yVal, '', now);

        // Today reports for first 8 of 10 members (leave 2 unreported to showcase催报名单!)
        if (mIdx < 8) {
          const dVal = Math.max(1, Math.round(t2 * (0.2 + ((mIdx * 5 + bIdx * 2) % 6) * 0.1)));
          const note = mIdx === 0 && bIdx === 0 ? '今日进村集中办理宽带' : '';
          if (tid1) insReport.run(tid1, c1, m.id, b.id, today, dVal, note, now);
          if (tid2) insReport.run(tid2, c2, m.id, b.id, today, dVal, note, now);
        }
      });
    });
  }
});

console.log('Seeded demo data successfully.');
console.log('Admin login: 13800000000 / admin123');
console.log('Sample agent login: 13800001001 / 123456');
console.log('Sample sales login: 13800002001 / 123456');

// Seed a crisp sample daily poster if none exists yet
const posterCount = db.prepare(`SELECT COUNT(*) AS c FROM daily_posters`).get().c;
if (posterCount === 0) {
  fs.mkdirSync(POSTER_DIR, { recursive: true });
  const fileName = `demo_poster_${today}.svg`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 600" width="960" height="600">
  <rect width="960" height="600" fill="#0B3B8C"/>
  <rect x="36" y="36" width="888" height="528" rx="20" fill="#0E47A1" stroke="#2B6AD0" stroke-width="2"/>
  <rect x="76" y="78" width="164" height="36" rx="8" fill="#FFFFFF" fill-opacity="0.16"/>
  <text x="158" y="102" text-anchor="middle" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="16" font-weight="700" fill="#FFFFFF">当日战报 · ${today}</text>
  <text x="76" y="192" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="48" font-weight="800" fill="#FFFFFF">县级网格重点业务冲刺日</text>
  <text x="76" y="246" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="24" fill="#CFE2FF">宽带新增 · 手机放号 · 智家组网 · 移网升档</text>
  <rect x="76" y="302" width="252" height="148" rx="14" fill="#FFFFFF" fill-opacity="0.12"/>
  <text x="104" y="346" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="18" fill="#CFE2FF">今日重点主推</text>
  <text x="104" y="396" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="34" font-weight="800" fill="#FFFFFF">千兆宽带</text>
  <text x="104" y="428" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="16" fill="#93C5FD">进村集中摸排 · 当日装通</text>
  <rect x="354" y="302" width="252" height="148" rx="14" fill="#FFFFFF" fill-opacity="0.12"/>
  <text x="382" y="346" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="18" fill="#CFE2FF">每日填报截止</text>
  <text x="382" y="396" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="34" font-weight="800" fill="#FFFFFF">18:00 前</text>
  <text x="382" y="428" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="16" fill="#93C5FD">点击下方「今日任务」提交</text>
  <rect x="632" y="302" width="252" height="148" rx="14" fill="#FFFFFF" fill-opacity="0.12"/>
  <text x="660" y="346" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="18" fill="#CFE2FF">管理员可随时替换</text>
  <text x="660" y="396" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="34" font-weight="800" fill="#FFFFFF">当日海报</text>
  <text x="660" y="428" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="16" fill="#93C5FD">后台支持上传任意 JPG/PNG</text>
  <text x="76" y="520" font-family="Microsoft YaHei, PingFang SC, sans-serif" font-size="16" fill="#93C5FD">示例图 · 网格主任可在后台「当日图片」一键替换每日最新战报或政策海报</text>
</svg>`;
  const buf = Buffer.from(svg, 'utf-8');
  fs.writeFileSync(path.join(POSTER_DIR, fileName), buf);
  db.prepare(`
    INSERT OR IGNORE INTO daily_posters (poster_date, title, file_name, mime_type, file_size, updated_at)
    VALUES (?, ?, ?, 'image/svg+xml', ?, ?)
  `).run(today, '县级网格重点业务冲刺日（示例图，管理员可随时替换）', fileName, buf.length, now);
  console.log('Seeded demo daily poster:', fileName);
}
