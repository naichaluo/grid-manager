import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = process.env.DATA_DIR || path.join(ROOT_DIR, 'data');
export const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'grid.db');
export const POSTER_DIR = process.env.POSTER_DIR || path.join(DATA_DIR, 'posters');

export function todayCN() {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(now); // YYYY-MM-DD
}

export function nowIsoCN() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(now);
  return parts.replace(' ', 'T') + '+08:00';
}

export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, expectedHex] = stored.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

let dbInstance = null;

export function getDb() {
  if (dbInstance) return dbInstance;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  initSchema(db);
  dbInstance = db;
  return db;
}

export function closeDb() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phone TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'member')),
      member_type TEXT NOT NULL CHECK(member_type IN ('director', 'manager', 'agent', 'sales')),
      area TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS businesses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      unit TEXT NOT NULL DEFAULT '户',
      is_key INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      admin_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      cycle_type TEXT NOT NULL CHECK(cycle_type IN ('daily', '2day', '3day', 'weekly', 'custom')),
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
      remark TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS targets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      target_value REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE(campaign_id, user_id, business_id)
    );

    CREATE TABLE IF NOT EXISTS daily_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      target_id INTEGER NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
      campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
      report_date TEXT NOT NULL,
      actual_value REAL NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      UNIQUE(target_id, report_date)
    );

    CREATE TABLE IF NOT EXISTS daily_posters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      poster_date TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL DEFAULT 0,
      uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_targets_campaign ON targets(campaign_id);
    CREATE INDEX IF NOT EXISTS idx_targets_user ON targets(user_id);
    CREATE INDEX IF NOT EXISTS idx_reports_campaign_date ON daily_reports(campaign_id, report_date);
    CREATE INDEX IF NOT EXISTS idx_reports_user_date ON daily_reports(user_id, report_date);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  `);

  // Safe idempotent migration for existing databases
  const bizCols = db.prepare(`PRAGMA table_info(businesses)`).all();
  if (!bizCols.some((c) => c.name === 'admin_note')) {
    db.exec(`ALTER TABLE businesses ADD COLUMN admin_note TEXT NOT NULL DEFAULT ''`);
  }

  // Upgrade users.member_type CHECK constraint to include 'manager' (网格经理)
  const usersMeta = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'`).get();
  if (usersMeta?.sql && !usersMeta.sql.includes("'manager'")) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN');
    try {
      db.exec(`
        CREATE TABLE users_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          phone TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('admin', 'member')),
          member_type TEXT NOT NULL CHECK(member_type IN ('director', 'manager', 'agent', 'sales')),
          area TEXT NOT NULL DEFAULT '',
          password_hash TEXT NOT NULL,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO users_new (id, phone, name, role, member_type, area, password_hash, is_active, created_at, updated_at)
        SELECT id, phone, name, role, member_type, area, password_hash, is_active, created_at, updated_at FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;
      `);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  // Ensure default admin exists
  const adminCount = db.prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'admin'`).get().c;
  if (adminCount === 0) {
    const now = nowIsoCN();
    const defaultPhone = process.env.DEFAULT_ADMIN_PHONE || '13800000000';
    const defaultPass = process.env.DEFAULT_ADMIN_PASS || 'admin123';
    db.prepare(`
      INSERT INTO users (phone, name, role, member_type, area, password_hash, is_active, created_at, updated_at)
      VALUES (?, ?, 'admin', 'director', '县级网格中心', ?, 1, ?, ?)
    `).run(defaultPhone, '网格主任', hashPassword(defaultPass), now, now);
  }

  // Ensure starter businesses exist when table is empty
  const bizCount = db.prepare(`SELECT COUNT(*) AS c FROM businesses`).get().c;
  if (bizCount === 0) {
    const now = nowIsoCN();
    const starters = [
      ['宽带新增', '户', 1, 10],
      ['手机放号', '户', 1, 20],
      ['智家组网', '单', 1, 30],
      ['移网升档', '户', 1, 40],
      ['携转保有', '户', 0, 50],
    ];
    const stmt = db.prepare(`
      INSERT INTO businesses (name, unit, is_key, sort_order, is_active, created_at)
      VALUES (?, ?, ?, ?, 1, ?)
    `);
    for (const [name, unit, isKey, sortOrder] of starters) {
      stmt.run(name, unit, isKey, sortOrder, now);
    }
  }
}

export function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
