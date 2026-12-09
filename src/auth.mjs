import crypto from 'node:crypto';
import { getDb, nowIsoCN } from './db.mjs';

export const SESSION_COOKIE = 'grid_sid';
const SESSION_TTL_DAYS = 30;

export function createSession(userId) {
  const db = getDb();
  const token = crypto.randomBytes(32).toString('hex');
  const now = nowIsoCN();
  const expires = new Date(Date.now() + SESSION_TTL_DAYS * 86400 * 1000).toISOString();
  db.prepare(`
    INSERT INTO sessions (token, user_id, expires_at, created_at)
    VALUES (?, ?, ?, ?)
  `).run(token, userId, expires, now);
  return { token, expires };
}

export function deleteSession(token) {
  if (!token) return;
  const db = getDb();
  db.prepare(`DELETE FROM sessions WHERE token = ?`).run(token);
}

export function getUserFromRequest(req) {
  const authHeader = req.headers.authorization || '';
  let token = '';
  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (req.cookies && req.cookies[SESSION_COOKIE]) {
    token = req.cookies[SESSION_COOKIE];
  }
  if (!token) return null;

  const db = getDb();
  const row = db.prepare(`
    SELECT u.id, u.phone, u.name, u.role, u.member_type, u.area, u.is_active, s.expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ?
  `).get(token);

  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    deleteSession(token);
    return null;
  }
  if (!row.is_active) return null;
  return {
    id: row.id,
    phone: row.phone,
    name: row.name,
    role: row.role,
    memberType: row.member_type,
    area: row.area,
    token,
  };
}

export async function requireAuth(req, reply) {
  const user = getUserFromRequest(req);
  if (!user) {
    reply.code(401).send({ error: '请先登录' });
    return null;
  }
  req.user = user;
  return user;
}

export async function requireAdmin(req, reply) {
  const user = await requireAuth(req, reply);
  if (!user) return null;
  if (user.role !== 'admin') {
    reply.code(403).send({ error: '仅管理员可执行此操作' });
    return null;
  }
  return user;
}
