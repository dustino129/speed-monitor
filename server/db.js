import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = process.env.DATABASE_PATH || path.join(__dirname, 'data', 'speed-monitor.db');

if (dbPath !== ':memory:') {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
}

export const db = new DatabaseSync(dbPath);
db.exec('PRAGMA foreign_keys = ON;');
if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    subscription_active INTEGER NOT NULL DEFAULT 0,
    subscription_expires_at INTEGER,
    subscription_product_id TEXT
  );

  CREATE TABLE IF NOT EXISTS families (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id),
    invite_code TEXT NOT NULL UNIQUE,
    speed_limit_kmh INTEGER NOT NULL DEFAULT 56,
    speed_tolerance_mph INTEGER NOT NULL DEFAULT 5,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS drivers (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL REFERENCES families(id),
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    last_lat REAL NOT NULL DEFAULT 0,
    last_lng REAL NOT NULL DEFAULT 0,
    speed_kmh REAL NOT NULL DEFAULT 0,
    heading REAL,
    accuracy REAL,
    online INTEGER NOT NULL DEFAULT 0,
    ended INTEGER NOT NULL DEFAULT 0,
    alerting INTEGER NOT NULL DEFAULT 0,
    max_speed_kmh REAL NOT NULL DEFAULT 0,
    last_seen_at INTEGER NOT NULL DEFAULT 0,
    trip_started_at INTEGER NOT NULL DEFAULT 0,
    last_alert_at INTEGER NOT NULL DEFAULT 0,
    trail_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_drivers_family ON drivers(family_id);

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS web_codes (
    code_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    expires_at INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS revenuecat_events (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    app_user_id TEXT,
    event_timestamp_ms INTEGER,
    received_at INTEGER NOT NULL,
    payload TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS push_tokens (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    platform TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_push_tokens_user ON push_tokens(user_id);
`);

// Older databases get the new allowance column with the default value.
const familyColumns = db.prepare('PRAGMA table_info(families)').all().map((col) => col.name);
if (!familyColumns.includes('speed_tolerance_mph')) {
  db.exec('ALTER TABLE families ADD COLUMN speed_tolerance_mph INTEGER NOT NULL DEFAULT 5');
}

// Speeds are stored in km/h. The parent sets and sees the limit in miles per hour.
export const KMH_PER_MPH = 1.609344;
export const SPEED_LIMIT_MIN_MPH = 5;
export const SPEED_LIMIT_MAX_MPH = 125;
export const DEFAULT_SPEED_LIMIT_MPH = 35;
// The parent can allow a few mph over the limit before the app sends an alert.
export const SPEED_TOLERANCE_MIN_MPH = 0;
export const SPEED_TOLERANCE_MAX_MPH = 15;

export const DEFAULT_SPEED_LIMIT = Math.round(DEFAULT_SPEED_LIMIT_MPH * KMH_PER_MPH);
export const SPEED_LIMIT_MIN = Math.round(SPEED_LIMIT_MIN_MPH * KMH_PER_MPH);
export const SPEED_LIMIT_MAX = Math.round(SPEED_LIMIT_MAX_MPH * KMH_PER_MPH);

export function kmhToMph(kmh) {
  return Math.round(Number(kmh) / KMH_PER_MPH);
}

export function mphToKmh(mph) {
  return Math.round(Number(mph) * KMH_PER_MPH);
}

export function randomId(prefix) {
  return `${prefix}_${crypto.randomBytes(9).toString('hex')}`;
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [saltHex, hashHex] = String(stored).split(':');
    if (!saltHex || !hashHex) return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateInviteCode() {
  const bytes = crypto.randomBytes(8);
  let code = '';
  for (let i = 0; i < 8; i += 1) code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return code;
}

export function normalizeCode(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
}

export function isSubscribed(user) {
  if (!user || !user.subscription_active) return false;
  if (user.subscription_expires_at == null) return true;
  return Number(user.subscription_expires_at) > Date.now();
}
