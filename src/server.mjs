import Fastify from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fastifyMultipart from '@fastify/multipart';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  getDb,
  POSTER_DIR,
  todayCN,
  nowIsoCN,
  addDays,
  hashPassword,
  verifyPassword,
  withTransaction,
} from './db.mjs';
import {
  SESSION_COOKIE,
  createSession,
  deleteSession,
  getUserFromRequest,
  requireAuth,
  requireAdmin,
} from './auth.mjs';
import {
  MEMBER_TYPE_LABELS,
  CYCLE_TYPE_LABELS,
  buildCampaignSnapshot,
  buildLeaderboard,
  resolveCampaign,
  calcRate,
  round2,
} from './analytics.mjs';
import {
  buildImportTemplateBuffer,
  parseTargetExcelBuffer,
  buildDailyExportBuffer,
} from './excel.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

export function buildApp() {
  const app = Fastify({ logger: false });
  const db = getDb();

  app.register(fastifyCookie);
  app.register(fastifyMultipart, {
    limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  });
  app.register(fastifyStatic, {
    root: PUBLIC_DIR,
    prefix: '/',
  });

  // Health & App metadata
  app.get('/api/health', async () => ({
    ok: true,
    today: todayCN(),
    now: nowIsoCN(),
  }));

  app.get('/api/app-meta', async () => {
    const apkPath = path.join(PUBLIC_DIR, 'downloads', 'grid-manager.apk');
    const hasApk = fs.existsSync(apkPath);
    return {
      appName: '网格先锋',
      version: '1.0.0',
      today: todayCN(),
      hasApk,
      apkUrl: hasApk ? '/downloads/grid-manager.apk' : null,
      apkSize: hasApk ? fs.statSync(apkPath).size : 0,
    };
  });

  // ================= AUTH =================
  app.post('/api/auth/login', async (req, reply) => {
    const { phone, password } = req.body || {};
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone || !password) {
      return reply.code(400).send({ error: '请输入手机号和密码' });
    }
    const user = db.prepare(`SELECT * FROM users WHERE phone = ?`).get(cleanPhone);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return reply.code(401).send({ error: '手机号或密码错误' });
    }
    if (!user.is_active) {
      return reply.code(403).send({ error: '该账号已停用，请联系网格主任' });
    }
    const { token } = createSession(user.id);
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 30 * 86400,
    });
    return {
      token,
      user: {
        id: user.id,
        phone: user.phone,
        name: user.name,
        role: user.role,
        memberType: user.member_type,
        memberTypeLabel: MEMBER_TYPE_LABELS[user.member_type] || user.member_type,
        area: user.area,
      },
    };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const user = getUserFromRequest(req);
    if (user?.token) deleteSession(user.token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const user = getUserFromRequest(req);
    if (!user) return { user: null, today: todayCN() };
    return {
      user: {
        id: user.id,
        phone: user.phone,
        name: user.name,
        role: user.role,
        memberType: user.memberType,
        memberTypeLabel: MEMBER_TYPE_LABELS[user.memberType] || user.memberType,
        area: user.area,
      },
      today: todayCN(),
    };
  });

  app.post('/api/auth/password', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const { oldPassword, newPassword } = req.body || {};
    if (!oldPassword || !newPassword || String(newPassword).length < 6) {
      return reply.code(400).send({ error: '请输入原密码，且新密码不少于 6 位' });
    }
    const row = db.prepare(`SELECT password_hash FROM users WHERE id = ?`).get(user.id);
    if (!verifyPassword(oldPassword, row.password_hash)) {
      return reply.code(400).send({ error: '原密码不正确' });
    }
    db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(
      hashPassword(newPassword),
      nowIsoCN(),
      user.id
    );
    return { ok: true };
  });

  // ================= USERS (ADMIN) =================
  app.get('/api/users', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const rows = db.prepare(`
      SELECT id, phone, name, role, member_type, area, is_active, created_at, updated_at
      FROM users
      ORDER BY role ASC, member_type ASC, id ASC
    `).all();
    return {
      users: rows.map((u) => ({
        id: u.id,
        phone: u.phone,
        name: u.name,
        role: u.role,
        memberType: u.member_type,
        memberTypeLabel: MEMBER_TYPE_LABELS[u.member_type] || u.member_type,
        area: u.area,
        isActive: Boolean(u.is_active),
        createdAt: u.created_at,
      })),
    };
  });

  app.post('/api/users', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const { phone, name, role = 'member', memberType = 'sales', area = '', password = '' } = req.body || {};
    const cleanPhone = String(phone || '').trim();
    const cleanName = String(name || '').trim();
    if (!cleanPhone || !cleanName) {
      return reply.code(400).send({ error: '手机号和姓名不能为空' });
    }
    const safeRole = role === 'admin' ? 'admin' : 'member';
    const safeType = ['director', 'manager', 'agent', 'sales'].includes(memberType)
      ? memberType
      : safeRole === 'admin'
        ? 'director'
        : 'sales';
    const initPass = String(password || '123456').trim();
    const now = nowIsoCN();
    try {
      const info = db.prepare(`
        INSERT INTO users (phone, name, role, member_type, area, password_hash, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(cleanPhone, cleanName, safeRole, safeType, String(area || '').trim(), hashPassword(initPass), now, now);
      return { id: Number(info.lastInsertRowid), phone: cleanPhone, name: cleanName };
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return reply.code(409).send({ error: '该手机号已存在' });
      }
      throw err;
    }
  });

  app.patch('/api/users/:id', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM users WHERE id = ?`).get(id);
    if (!existing) return reply.code(404).send({ error: '用户不存在' });

    const { name, phone, role, memberType, area, isActive, resetPassword } = req.body || {};
    const nextName = name !== undefined ? String(name).trim() : existing.name;
    const nextPhone = phone !== undefined ? String(phone).trim() : existing.phone;
    const nextRole = role !== undefined ? (role === 'admin' ? 'admin' : 'member') : existing.role;
    const nextType =
      memberType !== undefined && ['director', 'manager', 'agent', 'sales'].includes(memberType)
        ? memberType
        : existing.member_type;
    const nextArea = area !== undefined ? String(area).trim() : existing.area;
    const nextActive = isActive !== undefined ? (isActive ? 1 : 0) : existing.is_active;
    const nextHash = resetPassword ? hashPassword(String(resetPassword)) : existing.password_hash;

    if (id === admin.id && !nextActive) {
      return reply.code(400).send({ error: '不能停用当前登录的管理员账号' });
    }
    try {
      db.prepare(`
        UPDATE users
        SET phone = ?, name = ?, role = ?, member_type = ?, area = ?, is_active = ?, password_hash = ?, updated_at = ?
        WHERE id = ?
      `).run(nextPhone, nextName, nextRole, nextType, nextArea, nextActive, nextHash, nowIsoCN(), id);
      return { ok: true };
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return reply.code(409).send({ error: '手机号已被其他账号占用' });
      }
      throw err;
    }
  });

  app.delete('/api/users/:id', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const id = Number(req.params.id);
    if (id === admin.id) {
      return reply.code(400).send({ error: '不能删除当前登录账号' });
    }
    db.prepare(`DELETE FROM users WHERE id = ?`).run(id);
    return { ok: true };
  });

  // ================= BUSINESSES =================
  app.get('/api/businesses', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const rows = db.prepare(`
      SELECT id, name, unit, is_key, sort_order, is_active, admin_note, created_at
      FROM businesses
      WHERE is_active = 1
      ORDER BY is_key DESC, sort_order ASC, id ASC
    `).all();
    return {
      businesses: rows.map((b) => ({
        id: b.id,
        name: b.name,
        unit: b.unit,
        isKey: Boolean(b.is_key),
        sortOrder: b.sort_order,
        adminNote: b.admin_note || '',
      })),
    };
  });

  app.post('/api/businesses', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const { name, unit = '户', isKey = true, sortOrder = 50, adminNote = '' } = req.body || {};
    const cleanName = String(name || '').trim();
    if (!cleanName) return reply.code(400).send({ error: '业务名称不能为空' });
    try {
      const info = db.prepare(`
        INSERT INTO businesses (name, unit, is_key, sort_order, is_active, admin_note, created_at)
        VALUES (?, ?, ?, ?, 1, ?, ?)
      `).run(
        cleanName,
        String(unit || '户').trim(),
        isKey ? 1 : 0,
        Number(sortOrder) || 50,
        String(adminNote || '').trim().slice(0, 200),
        nowIsoCN()
      );
      return { id: Number(info.lastInsertRowid), name: cleanName };
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return reply.code(409).send({ error: '该业务指标已存在' });
      }
      throw err;
    }
  });

  app.patch('/api/businesses/:id', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM businesses WHERE id = ?`).get(id);
    if (!existing) return reply.code(404).send({ error: '业务不存在' });
    const { name, unit, isKey, sortOrder, isActive, adminNote } = req.body || {};
    db.prepare(`
      UPDATE businesses
      SET name = ?, unit = ?, is_key = ?, sort_order = ?, is_active = ?, admin_note = ?
      WHERE id = ?
    `).run(
      name !== undefined ? String(name).trim() : existing.name,
      unit !== undefined ? String(unit).trim() : existing.unit,
      isKey !== undefined ? (isKey ? 1 : 0) : existing.is_key,
      sortOrder !== undefined ? Number(sortOrder) : existing.sort_order,
      isActive !== undefined ? (isActive ? 1 : 0) : existing.is_active,
      adminNote !== undefined ? String(adminNote).trim().slice(0, 200) : (existing.admin_note || ''),
      id
    );
    return { ok: true };
  });

  // ================= CAMPAIGNS (CUSTOM CYCLES) =================
  app.get('/api/campaigns', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const rows = db.prepare(`
      SELECT
        c.*,
        (SELECT COUNT(DISTINCT t.user_id) FROM targets t WHERE t.campaign_id = c.id) AS member_count,
        (SELECT COUNT(*) FROM targets t WHERE t.campaign_id = c.id) AS target_count
      FROM campaigns c
      ORDER BY CASE WHEN c.status = 'active' THEN 0 ELSE 1 END, c.start_date DESC, c.id DESC
    `).all();
    return {
      campaigns: rows.map((c) => ({
        id: c.id,
        name: c.name,
        cycleType: c.cycle_type,
        cycleTypeLabel: CYCLE_TYPE_LABELS[c.cycle_type] || c.cycle_type,
        startDate: c.start_date,
        endDate: c.end_date,
        status: c.status,
        remark: c.remark,
        memberCount: c.member_count,
        targetCount: c.target_count,
        createdAt: c.created_at,
      })),
    };
  });

  app.post('/api/campaigns', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const {
      name,
      cycleType = 'daily',
      startDate,
      endDate,
      remark = '',
      cloneFromCampaignId,
    } = req.body || {};

    const safeCycle = ['daily', '2day', '3day', 'weekly', 'custom'].includes(cycleType)
      ? cycleType
      : 'custom';
    const start = String(startDate || todayCN()).slice(0, 10);
    let end = endDate ? String(endDate).slice(0, 10) : '';
    if (!end) {
      const spanMap = { daily: 0, '2day': 1, '3day': 2, weekly: 6, custom: 0 };
      end = addDays(start, spanMap[safeCycle] ?? 0);
    }
    if (end < start) {
      return reply.code(400).send({ error: '结束日期不能早于开始日期' });
    }
    const title = String(name || '').trim() || `${start} ${CYCLE_TYPE_LABELS[safeCycle]}`;
    const now = nowIsoCN();

    const campaignId = withTransaction(db, () => {
      const info = db.prepare(`
        INSERT INTO campaigns (name, cycle_type, start_date, end_date, status, remark, created_by, created_at)
        VALUES (?, ?, ?, ?, 'active', ?, ?, ?)
      `).run(title, safeCycle, start, end, String(remark || '').trim(), admin.id, now);
      const newId = Number(info.lastInsertRowid);

      if (cloneFromCampaignId) {
        const oldTargets = db.prepare(`
          SELECT user_id, business_id, target_value
          FROM targets
          WHERE campaign_id = ?
        `).all(Number(cloneFromCampaignId));
        const ins = db.prepare(`
          INSERT OR IGNORE INTO targets (campaign_id, user_id, business_id, target_value, updated_at)
          VALUES (?, ?, ?, ?, ?)
        `);
        for (const t of oldTargets) {
          ins.run(newId, t.user_id, t.business_id, t.target_value, now);
        }
      }
      return newId;
    });

    return { id: campaignId, name: title, cycleType: safeCycle, startDate: start, endDate: end };
  });

  app.patch('/api/campaigns/:id', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM campaigns WHERE id = ?`).get(id);
    if (!existing) return reply.code(404).send({ error: '目标周期不存在' });

    const { name, cycleType, startDate, endDate, status, remark } = req.body || {};
    const nextStart = startDate ? String(startDate).slice(0, 10) : existing.start_date;
    const nextEnd = endDate ? String(endDate).slice(0, 10) : existing.end_date;
    if (nextEnd < nextStart) {
      return reply.code(400).send({ error: '结束日期不能早于开始日期' });
    }
    db.prepare(`
      UPDATE campaigns
      SET name = ?, cycle_type = ?, start_date = ?, end_date = ?, status = ?, remark = ?
      WHERE id = ?
    `).run(
      name !== undefined ? String(name).trim() : existing.name,
      cycleType && ['daily', '2day', '3day', 'weekly', 'custom'].includes(cycleType) ? cycleType : existing.cycle_type,
      nextStart,
      nextEnd,
      status === 'archived' ? 'archived' : status === 'active' ? 'active' : existing.status,
      remark !== undefined ? String(remark).trim() : existing.remark,
      id
    );
    return { ok: true };
  });

  app.delete('/api/campaigns/:id', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    db.prepare(`DELETE FROM campaigns WHERE id = ?`).run(Number(req.params.id));
    return { ok: true };
  });

  // ================= TARGETS MATRIX & EXCEL IMPORT =================
  app.get('/api/campaigns/:id/targets', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const campaignId = Number(req.params.id);
    const campaign = db.prepare(`SELECT * FROM campaigns WHERE id = ?`).get(campaignId);
    if (!campaign) return reply.code(404).send({ error: '目标周期不存在' });

    const members = db.prepare(`
      SELECT id, phone, name, member_type, area
      FROM users
      WHERE is_active = 1 AND role = 'member' AND member_type IN ('agent', 'sales')
      ORDER BY member_type ASC, id ASC
    `).all();
    const businesses = db.prepare(`
      SELECT id, name, unit, is_key
      FROM businesses
      WHERE is_active = 1
      ORDER BY is_key DESC, sort_order ASC, id ASC
    `).all();
    const targets = db.prepare(`
      SELECT user_id, business_id, target_value
      FROM targets
      WHERE campaign_id = ?
    `).all(campaignId);

    const targetMap = {};
    for (const t of targets) {
      targetMap[`${t.user_id}_${t.business_id}`] = t.target_value;
    }
    return {
      campaign: {
        id: campaign.id,
        name: campaign.name,
        cycleType: campaign.cycle_type,
        startDate: campaign.start_date,
        endDate: campaign.end_date,
      },
      members: members.map((m) => ({
        id: m.id,
        phone: m.phone,
        name: m.name,
        memberType: m.member_type,
        memberTypeLabel: MEMBER_TYPE_LABELS[m.member_type] || m.member_type,
        area: m.area,
      })),
      businesses: businesses.map((b) => ({
        id: b.id,
        name: b.name,
        unit: b.unit,
        isKey: Boolean(b.is_key),
      })),
      targetMap,
    };
  });

  app.put('/api/campaigns/:id/targets', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const campaignId = Number(req.params.id);
    const campaign = db.prepare(`SELECT * FROM campaigns WHERE id = ?`).get(campaignId);
    if (!campaign) return reply.code(404).send({ error: '目标周期不存在' });

    const { items = [] } = req.body || {};
    if (!Array.isArray(items)) return reply.code(400).send({ error: '参数格式错误' });

    const now = nowIsoCN();
    const upsertStmt = db.prepare(`
      INSERT INTO targets (campaign_id, user_id, business_id, target_value, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(campaign_id, user_id, business_id)
      DO UPDATE SET target_value = excluded.target_value, updated_at = excluded.updated_at
    `);
    const deleteStmt = db.prepare(`
      DELETE FROM targets
      WHERE campaign_id = ? AND user_id = ? AND business_id = ?
        AND NOT EXISTS (SELECT 1 FROM daily_reports dr WHERE dr.target_id = targets.id)
    `);

    let updated = 0;
    withTransaction(db, () => {
      for (const it of items) {
        const uid = Number(it.userId);
        const bid = Number(it.businessId);
        const val = Number(it.targetValue);
        if (!uid || !bid || Number.isNaN(val) || val < 0) continue;
        if (val === 0) {
          deleteStmt.run(campaignId, uid, bid);
        } else {
          upsertStmt.run(campaignId, uid, bid, round2(val), now);
          updated++;
        }
      }
    });
    return { ok: true, updated };
  });

  app.get('/api/import/template', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const buf = await buildImportTemplateBuffer(db);
    const filename = encodeURIComponent(`网格目标导入模板_${todayCN()}.xlsx`);
    reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="template.xlsx"; filename*=UTF-8''${filename}`);
    return reply.send(buf);
  });

  app.post('/api/campaigns/:id/import', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const campaignId = Number(req.params.id);
    const campaign = db.prepare(`SELECT * FROM campaigns WHERE id = ?`).get(campaignId);
    if (!campaign) return reply.code(404).send({ error: '目标周期不存在' });

    const file = await req.file();
    if (!file) return reply.code(400).send({ error: '请上传 Excel (.xlsx) 文件' });
    const buffer = await file.toBuffer();

    let parsed;
    try {
      parsed = await parseTargetExcelBuffer(buffer);
    } catch (err) {
      return reply.code(400).send({ error: err.message || 'Excel 解析失败' });
    }

    const now = nowIsoCN();
    const summary = withTransaction(db, () => {
      let createdUsers = 0;
      let createdBusinesses = 0;
      let upsertedTargets = 0;

      // Ensure businesses exist
      const bizIdByName = new Map();
      const getBiz = db.prepare(`SELECT id FROM businesses WHERE name = ?`);
      const insBiz = db.prepare(`
        INSERT INTO businesses (name, unit, is_key, sort_order, is_active, created_at)
        VALUES (?, '户', 1, 50, 1, ?)
      `);
      for (const bName of parsed.businessNames) {
        const existing = getBiz.get(bName);
        if (existing) {
          bizIdByName.set(bName, existing.id);
        } else {
          const info = insBiz.run(bName, now);
          bizIdByName.set(bName, Number(info.lastInsertRowid));
          createdBusinesses++;
        }
      }

      const getUser = db.prepare(`SELECT id, name, member_type, area FROM users WHERE phone = ?`);
      const insUser = db.prepare(`
        INSERT INTO users (phone, name, role, member_type, area, password_hash, is_active, created_at, updated_at)
        VALUES (?, ?, 'member', ?, ?, ?, 1, ?, ?)
      `);
      const upsertTarget = db.prepare(`
        INSERT INTO targets (campaign_id, user_id, business_id, target_value, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(campaign_id, user_id, business_id)
        DO UPDATE SET target_value = excluded.target_value, updated_at = excluded.updated_at
      `);

      for (const row of parsed.rows) {
        let u = getUser.get(row.phone);
        let userId;
        if (!u) {
          const info = insUser.run(
            row.phone,
            row.name,
            row.memberType,
            row.area,
            hashPassword('123456'),
            now,
            now
          );
          userId = Number(info.lastInsertRowid);
          createdUsers++;
        } else {
          userId = u.id;
        }

        for (const [bName, val] of Object.entries(row.targets)) {
          if (val <= 0) continue;
          const bizId = bizIdByName.get(bName);
          if (!bizId) continue;
          upsertTarget.run(campaignId, userId, bizId, round2(val), now);
          upsertedTargets++;
        }
      }

      return {
        rowCount: parsed.rows.length,
        createdUsers,
        createdBusinesses,
        upsertedTargets,
        warnings: parsed.errors,
      };
    });

    return { ok: true, ...summary };
  });

  // ================= MY TARGETS & DAILY REPORT =================
  app.get('/api/my/targets', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const reportDate = String(req.query.date || todayCN()).slice(0, 10);
    const campaignId = req.query.campaignId ? Number(req.query.campaignId) : null;
    const campaign = resolveCampaign(db, campaignId, reportDate);

    if (!campaign) {
      return { campaign: null, reportDate, items: [], recentHistory: [] };
    }

    const targets = db.prepare(`
      SELECT
        t.id AS target_id,
        t.business_id,
        t.target_value,
        b.name AS business_name,
        b.unit AS business_unit,
        b.is_key AS business_is_key,
        b.admin_note AS business_admin_note
      FROM targets t
      JOIN businesses b ON b.id = t.business_id
      WHERE t.campaign_id = ? AND t.user_id = ?
      ORDER BY b.is_key DESC, b.sort_order ASC, b.id ASC
    `).all(campaign.id, user.id);

    const cumRows = db.prepare(`
      SELECT target_id, SUM(actual_value) AS cum_actual
      FROM daily_reports
      WHERE campaign_id = ? AND user_id = ? AND report_date >= ? AND report_date <= ?
      GROUP BY target_id
    `).all(campaign.id, user.id, campaign.start_date, campaign.end_date);
    const cumMap = new Map(cumRows.map((r) => [r.target_id, Number(r.cum_actual) || 0]));

    const dayRows = db.prepare(`
      SELECT target_id, actual_value, note, updated_at
      FROM daily_reports
      WHERE campaign_id = ? AND user_id = ? AND report_date = ?
    `).all(campaign.id, user.id, reportDate);
    const dayMap = new Map(dayRows.map((r) => [r.target_id, r]));

    const items = targets.map((t) => {
      const cumActual = round2(cumMap.get(t.target_id) || 0);
      const day = dayMap.get(t.target_id);
      const todayActual = day ? round2(day.actual_value) : null;
      return {
        targetId: t.target_id,
        businessId: t.business_id,
        businessName: t.business_name,
        unit: t.business_unit,
        isKey: Boolean(t.business_is_key),
        targetValue: round2(t.target_value),
        cumActual,
        todayActual,
        hasDayReport: Boolean(day),
        note: day?.note || '',
        adminNote: t.business_admin_note || '',
        updatedAt: day?.updated_at || '',
        rate: calcRate(cumActual, t.target_value),
      };
    });

    const recentHistory = db.prepare(`
      SELECT dr.report_date, b.name AS business_name, b.unit, dr.actual_value, dr.note, dr.updated_at
      FROM daily_reports dr
      JOIN businesses b ON b.id = dr.business_id
      WHERE dr.campaign_id = ? AND dr.user_id = ?
      ORDER BY dr.report_date DESC, dr.updated_at DESC
      LIMIT 30
    `).all(campaign.id, user.id);

    const inRange = reportDate >= campaign.start_date && reportDate <= campaign.end_date;

    return {
      campaign: {
        id: campaign.id,
        name: campaign.name,
        cycleType: campaign.cycle_type,
        cycleTypeLabel: CYCLE_TYPE_LABELS[campaign.cycle_type] || campaign.cycle_type,
        startDate: campaign.start_date,
        endDate: campaign.end_date,
        status: campaign.status,
      },
      reportDate,
      inRange,
      banner: getActiveBanner(todayCN()),
      items,
      recentHistory,
    };
  });

  app.post('/api/my/reports', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const { campaignId, reportDate, items = [] } = req.body || {};
    const dateStr = String(reportDate || todayCN()).slice(0, 10);
    if (!campaignId || !Array.isArray(items) || items.length === 0) {
      return reply.code(400).send({ error: '请填写有效的完成数据' });
    }
    const campaign = db.prepare(`SELECT * FROM campaigns WHERE id = ?`).get(Number(campaignId));
    if (!campaign) return reply.code(404).send({ error: '目标周期不存在' });
    if (campaign.status !== 'active') {
      return reply.code(400).send({ error: '该周期已归档，无法继续填报' });
    }
    if (dateStr < campaign.start_date || dateStr > campaign.end_date) {
      return reply.code(400).send({
        error: `填报日期需在周期范围内（${campaign.start_date} 至 ${campaign.end_date}）`,
      });
    }

    const now = nowIsoCN();
    const checkTarget = db.prepare(`
      SELECT id, business_id FROM targets WHERE id = ? AND campaign_id = ? AND user_id = ?
    `);
    const upsertReport = db.prepare(`
      INSERT INTO daily_reports (target_id, campaign_id, user_id, business_id, report_date, actual_value, note, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(target_id, report_date)
      DO UPDATE SET actual_value = excluded.actual_value, note = excluded.note, updated_at = excluded.updated_at
    `);
    const deleteReport = db.prepare(`
      DELETE FROM daily_reports WHERE target_id = ? AND report_date = ?
    `);

    let saved = 0;
    withTransaction(db, () => {
      for (const it of items) {
        const targetId = Number(it.targetId);
        const rawVal = it.actualValue;
        if (rawVal === '' || rawVal === null || rawVal === undefined) continue;
        const val = Number(rawVal);
        if (Number.isNaN(val) || val < 0) {
          throw new Error('完成值必须为大于等于 0 的数字');
        }
        const t = checkTarget.get(targetId, campaign.id, user.id);
        if (!t) continue;
        if (val === 0 && it.clearIfZero) {
          deleteReport.run(t.id, dateStr);
        } else {
          upsertReport.run(
            t.id,
            campaign.id,
            user.id,
            t.business_id,
            dateStr,
            round2(val),
            String(it.note || '').trim().slice(0, 200),
            now
          );
        }
        saved++;
      }
    });

    return { ok: true, saved, reportDate: dateStr };
  });

  // Admin proxy edit a member's daily report
  app.post('/api/admin/reports', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const { campaignId, userId, reportDate, items = [] } = req.body || {};
    const dateStr = String(reportDate || todayCN()).slice(0, 10);
    const campaign = db.prepare(`SELECT * FROM campaigns WHERE id = ?`).get(Number(campaignId));
    if (!campaign) return reply.code(404).send({ error: '目标周期不存在' });

    const now = nowIsoCN();
    const checkTarget = db.prepare(`
      SELECT id, business_id FROM targets WHERE campaign_id = ? AND user_id = ? AND business_id = ?
    `);
    const upsertReport = db.prepare(`
      INSERT INTO daily_reports (target_id, campaign_id, user_id, business_id, report_date, actual_value, note, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(target_id, report_date)
      DO UPDATE SET actual_value = excluded.actual_value, note = excluded.note, updated_at = excluded.updated_at
    `);

    let saved = 0;
    withTransaction(db, () => {
      for (const it of items) {
        const val = Number(it.actualValue);
        if (Number.isNaN(val) || val < 0) continue;
        const t = checkTarget.get(campaign.id, Number(userId), Number(it.businessId));
        if (!t) continue;
        upsertReport.run(
          t.id,
          campaign.id,
          Number(userId),
          t.business_id,
          dateStr,
          round2(val),
          String(it.note || '').trim().slice(0, 200),
          now
        );
        saved++;
      }
    });
    return { ok: true, saved };
  });

  // ================= DASHBOARD =================
  app.get('/api/dashboard', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const campaignId = req.query.campaignId ? Number(req.query.campaignId) : null;
    const date = req.query.date ? String(req.query.date).slice(0, 10) : todayCN();
    const memberType = ['all', 'agent', 'sales'].includes(req.query.memberType)
      ? req.query.memberType
      : 'all';
    return buildCampaignSnapshot(db, { campaignId, date, memberType });
  });

  // ================= LEADERBOARD =================
  app.get('/api/leaderboard', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const campaignId = req.query.campaignId ? Number(req.query.campaignId) : null;
    const date = req.query.date ? String(req.query.date).slice(0, 10) : todayCN();
    const scope = req.query.scope === 'daily' ? 'daily' : 'cumulative';
    const businessId = req.query.businessId || 'all';
    const memberType = ['all', 'agent', 'sales'].includes(req.query.memberType)
      ? req.query.memberType
      : 'all';
    return buildLeaderboard(db, { campaignId, date, scope, businessId, memberType });
  });

  // ================= DAILY POSTER & HOME SUMMARY =================
  const ALLOWED_IMAGE_MIMES = new Map([
    ['image/jpeg', '.jpg'],
    ['image/jpg', '.jpg'],
    ['image/png', '.png'],
    ['image/webp', '.webp'],
    ['image/gif', '.gif'],
    ['image/svg+xml', '.svg'],
  ]);

  function serializePoster(row, targetDate) {
    if (!row) return null;
    return {
      id: row.id,
      posterDate: row.poster_date,
      title: row.title || '',
      fileName: row.file_name,
      mimeType: row.mime_type,
      fileSize: row.file_size,
      url: `/api/posters/file/${encodeURIComponent(row.file_name)}`,
      updatedAt: row.updated_at,
      isExactToday: targetDate ? row.poster_date === targetDate : true,
    };
  }

  function findCurrentPoster(targetDate) {
    const exact = db.prepare(`SELECT * FROM daily_posters WHERE poster_date = ?`).get(targetDate);
    if (exact) return serializePoster(exact, targetDate);
    const latest = db
      .prepare(`SELECT * FROM daily_posters ORDER BY poster_date DESC, id DESC LIMIT 1`)
      .get();
    return serializePoster(latest, targetDate);
  }

  function getRawBanner() {
    const row = db.prepare(`SELECT value FROM app_settings WHERE key = 'home_banner'`).get();
    if (!row || !row.value) return { text: '', activeDate: '' };
    try {
      const parsed = JSON.parse(row.value);
      return {
        text: String(parsed?.text || '').trim(),
        activeDate: String(parsed?.activeDate || '').trim().slice(0, 10),
      };
    } catch {
      return { text: String(row.value).trim(), activeDate: '' };
    }
  }

  function getActiveBanner(targetDate) {
    const raw = getRawBanner();
    if (!raw.text) return null;
    if (raw.activeDate && targetDate && raw.activeDate !== targetDate) return null;
    return raw;
  }

  app.get('/api/banner', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    return { banner: getRawBanner() };
  });

  app.put('/api/banner', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const text = String(req.body?.text || '').trim().slice(0, 200);
    const activeDate = String(req.body?.activeDate || '').trim().slice(0, 10);
    const payload = JSON.stringify({ text, activeDate });
    const now = nowIsoCN();
    db.prepare(`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES ('home_banner', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(payload, now);
    return { ok: true, banner: { text, activeDate } };
  });

  app.get('/api/home-summary', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const date = String(req.query.date || todayCN()).slice(0, 10);
    const poster = findCurrentPoster(date);
    const snap = buildCampaignSnapshot(db, { date, memberType: 'all' });
    const lb = snap.campaign
      ? buildLeaderboard(db, {
          campaignId: snap.campaign.id,
          date,
          scope: 'cumulative',
          businessId: 'all',
          memberType: 'all',
        })
      : { rows: [] };

    let myTotalTargets = 0;
    let myReportedCount = 0;
    if (snap.campaign) {
      const myMem = snap.members.find((m) => m.userId === user.id);
      if (myMem) {
        const vals = Object.values(myMem.items);
        myTotalTargets = vals.length;
        myReportedCount = vals.filter((x) => {
          const tv = Number(x.targetValue) || 0;
          const cum = Number(x.cumActual) || 0;
          return tv > 0 && cum >= tv;
        }).length;
      }
    }
    const myRankRow = lb.rows.find((r) => r.userId === user.id) || null;

    return {
      date,
      poster,
      banner: getActiveBanner(date),
      campaign: snap.campaign
        ? {
            id: snap.campaign.id,
            name: snap.campaign.name,
            cycleTypeLabel: snap.campaign.cycleTypeLabel,
            startDate: snap.campaign.start_date,
            endDate: snap.campaign.end_date,
          }
        : null,
      taskHint: {
        totalTargets: myTotalTargets,
        reportedCount: myReportedCount,
        pendingCount: Math.max(0, myTotalTargets - myReportedCount),
      },
      rankHint: {
        myRank: myRankRow ? myRankRow.rank : null,
        totalRanked: lb.rows.length,
        topName: lb.rows[0]?.name || '',
      },
      keyBizHint: {
        keyRate: snap.summary.keyRate,
        totalTodayActual: snap.summary.totalTodayActual,
        unreportedTodayCount: snap.summary.unreportedTodayCount,
        assignedMemberCount: snap.summary.assignedMemberCount,
      },
    };
  });

  app.get('/api/poster/current', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const date = String(req.query.date || todayCN()).slice(0, 10);
    return { date, poster: findCurrentPoster(date) };
  });

  app.get('/api/posters', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const rows = db
      .prepare(`SELECT * FROM daily_posters ORDER BY poster_date DESC, id DESC LIMIT 30`)
      .all();
    return { posters: rows.map((r) => serializePoster(r, todayCN())) };
  });

  app.post('/api/posters', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;

    let fileBuf = null;
    let fileMime = '';
    let posterDate = todayCN();
    let title = '';

    for await (const part of req.parts()) {
      if (part.type === 'file') {
        fileMime = String(part.mimetype || '').toLowerCase();
        fileBuf = await part.toBuffer();
      } else {
        if (part.fieldname === 'posterDate' && part.value) {
          posterDate = String(part.value).slice(0, 10);
        } else if (part.fieldname === 'title' && part.value !== undefined) {
          title = String(part.value).trim().slice(0, 80);
        }
      }
    }

    if (!fileBuf || fileBuf.length === 0) {
      return reply.code(400).send({ error: '请选择要上传的图片文件' });
    }
    const ext = ALLOWED_IMAGE_MIMES.get(fileMime);
    if (!ext) {
      return reply.code(400).send({ error: '仅支持 JPG / PNG / WebP / GIF / SVG 图片格式' });
    }

    fs.mkdirSync(POSTER_DIR, { recursive: true });
    const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(posterDate) ? posterDate : todayCN();
    const fileName = `poster_${safeDate}_${crypto.randomBytes(6).toString('hex')}${ext}`;
    const fullPath = path.join(POSTER_DIR, fileName);

    const existing = db.prepare(`SELECT * FROM daily_posters WHERE poster_date = ?`).get(safeDate);
    fs.writeFileSync(fullPath, fileBuf);

    const now = nowIsoCN();
    db.prepare(`
      INSERT INTO daily_posters (poster_date, title, file_name, mime_type, file_size, uploaded_by, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(poster_date)
      DO UPDATE SET
        title = excluded.title,
        file_name = excluded.file_name,
        mime_type = excluded.mime_type,
        file_size = excluded.file_size,
        uploaded_by = excluded.uploaded_by,
        updated_at = excluded.updated_at
    `).run(safeDate, title, fileName, fileMime, fileBuf.length, admin.id, now);

    if (existing && existing.file_name && existing.file_name !== fileName) {
      const oldPath = path.join(POSTER_DIR, existing.file_name);
      if (fs.existsSync(oldPath)) {
        try { fs.unlinkSync(oldPath); } catch (_) {}
      }
    }

    const saved = db.prepare(`SELECT * FROM daily_posters WHERE poster_date = ?`).get(safeDate);
    return { ok: true, poster: serializePoster(saved, todayCN()) };
  });

  app.delete('/api/posters/:id', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM daily_posters WHERE id = ?`).get(id);
    if (!existing) return reply.code(404).send({ error: '图片记录不存在' });
    db.prepare(`DELETE FROM daily_posters WHERE id = ?`).run(id);
    const oldPath = path.join(POSTER_DIR, existing.file_name);
    if (fs.existsSync(oldPath)) {
      try { fs.unlinkSync(oldPath); } catch (_) {}
    }
    return { ok: true };
  });

  app.get('/api/posters/file/:fileName', async (req, reply) => {
    const user = await requireAuth(req, reply);
    if (!user) return;
    const raw = String(req.params.fileName || '');
    if (!/^[a-zA-Z0-9._-]+$/.test(raw)) {
      return reply.code(400).send({ error: '非法文件名' });
    }
    const row = db.prepare(`SELECT mime_type FROM daily_posters WHERE file_name = ?`).get(raw);
    const fullPath = path.join(POSTER_DIR, raw);
    if (!row || !fs.existsSync(fullPath)) {
      return reply.code(404).send({ error: '图片不存在' });
    }
    reply
      .header('Content-Type', row.mime_type)
      .header('Cache-Control', 'private, max-age=3600');
    return reply.send(fs.readFileSync(fullPath));
  });

  // ================= DAILY EXCEL EXPORT =================
  app.get('/api/export/daily', async (req, reply) => {
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const campaignId = req.query.campaignId ? Number(req.query.campaignId) : null;
    const date = req.query.date ? String(req.query.date).slice(0, 10) : todayCN();
    const memberType = ['all', 'agent', 'sales'].includes(req.query.memberType)
      ? req.query.memberType
      : 'all';

    const snap = buildCampaignSnapshot(db, { campaignId, date, memberType });
    if (!snap.campaign) {
      return reply.code(404).send({ error: '暂无可导出的目标周期数据' });
    }
    const lb = buildLeaderboard(db, {
      campaignId: snap.campaign.id,
      date,
      scope: 'cumulative',
      businessId: 'all',
      memberType,
    });
    const buf = await buildDailyExportBuffer(snap, lb.rows);
    const safeName = `${snap.campaign.name}_当日完成值_${date}.xlsx`.replace(/[\\/:*?"<>|]/g, '_');
    const encoded = encodeURIComponent(safeName);
    reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="daily-report.xlsx"; filename*=UTF-8''${encoded}`);
    return reply.send(buf);
  });

  // SPA fallback for non-API routes
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) {
      return reply.code(404).send({ error: '接口不存在' });
    }
    return reply.sendFile('index.html');
  });

  return app;
}

// Start server when run directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3100);
  const host = process.env.HOST || '0.0.0.0';
  const app = buildApp();
  app.listen({ port, host }).then(() => {
    console.log(`[grid-manager] running at http://127.0.0.1:${port} (today=${todayCN()})`);
  });
}
