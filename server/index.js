import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import {
  db,
  DEFAULT_SPEED_LIMIT,
  KMH_PER_MPH,
  SPEED_LIMIT_MAX_MPH,
  SPEED_LIMIT_MIN_MPH,
  SPEED_TOLERANCE_MAX_MPH,
  SPEED_TOLERANCE_MIN_MPH,
  generateInviteCode,
  hashPassword,
  hashToken,
  isSubscribed,
  kmhToMph,
  mphToKmh,
  normalizeCode,
  randomId,
  randomToken,
  verifyPassword,
} from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

const OFFLINE_AFTER_MS = 20_000;
const ALERT_COOLDOWN_MS = 15_000;
const HYSTERESIS_KMH = 3;
const MAX_TRAIL_POINTS = 300;
const MAX_ALERTS = 50;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const WEB_CODE_TTL_MS = 2 * 60 * 1000;
const RC_WEBHOOK_SECRET = process.env.REVENUECAT_WEBHOOK_SECRET || '';
const SUPPORT_EMAIL = (process.env.SUPPORT_EMAIL || 'd.m.mckenzie1987@gmail.com').replace(/[<>&"']/g, '');
// Owner accounts: they can open the site and the owner page without a paid plan.
const ADMIN_EMAILS = new Set(
  (process.env.ADMIN_EMAILS || 'd.m.mckenzie1987@gmail.com')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean),
);
const TURNSTILE_SECRET_KEY = process.env.TURNSTILE_SECRET_KEY || '';
const TURNSTILE_SITE_KEY = process.env.TURNSTILE_SITE_KEY || '';
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const EXPO_PUSH_URL = process.env.EXPO_PUSH_URL || 'https://exp.host/--/api/v2/push/send';
const PUSH_CHANNEL_ID = 'speed-alerts';

if (Boolean(TURNSTILE_SECRET_KEY) !== Boolean(TURNSTILE_SITE_KEY)) {
  console.warn('CAPTCHA setup is incomplete: set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY.');
}

// Simple in-memory limit on login and family-code attempts per IP address.
const rateBuckets = new Map();
function rateLimit(name, limit, windowMs) {
  return (req, res, next) => {
    const key = `${name}:${req.ip || 'unknown'}`;
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      rateBuckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > limit) {
      res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
      return res.status(429).json({ error: 'Too many tries. Wait a few minutes and try again.' });
    }
    next();
  };
}
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) {
    if (bucket.resetAt <= now) rateBuckets.delete(key);
  }
}, 60_000).unref();

// ---------------------------------------------------------------------------
// In-memory live state: WebSocket connections and recent alerts per family.
// ---------------------------------------------------------------------------
const parents = new Map(); // ws -> { userId, familyId }
const alertsByFamily = new Map();
let alertSeq = 0;
let alertClock = 0;

function alertsFor(familyId) {
  let list = alertsByFamily.get(familyId);
  if (!list) {
    list = [];
    alertsByFamily.set(familyId, list);
  }
  return list;
}

function addAlert(familyId, type, level, message, driverId) {
  alertClock = Math.max(alertClock + 1, Date.now());
  const alert = { id: ++alertSeq, type, level, message, driverId: driverId ?? null, ts: alertClock };
  const list = alertsFor(familyId);
  list.unshift(alert);
  if (list.length > MAX_ALERTS) list.length = MAX_ALERTS;
  broadcastToFamily(familyId, { type: 'alert', alert });
}

function broadcastToFamily(familyId, message) {
  const text = JSON.stringify(message);
  for (const [ws, meta] of parents) {
    if (meta.familyId === familyId && ws.readyState === WebSocket.OPEN) ws.send(text);
  }
}

// ---------------------------------------------------------------------------
// Push notifications: the parent's phone gets an alert when a kid speeds.
// ---------------------------------------------------------------------------
function validPushToken(value) {
  return (
    typeof value === 'string' &&
    value.length <= 200 &&
    /^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$/.test(value)
  );
}

async function sendSpeedingPush(familyId, driverId, driverName, speedKmh, limitKmh) {
  const family = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId);
  if (!family) return;
  const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(family.owner_user_id);
  if (!owner || !isSubscribed(owner)) return;
  const tokens = db
    .prepare('SELECT token FROM push_tokens WHERE user_id = ?')
    .all(owner.id)
    .map((row) => row.token);
  if (tokens.length === 0) return;
  const goingMph = Math.round(speedKmh / KMH_PER_MPH);
  const postedMph = kmhToMph(limitKmh);
  const overMph = goingMph - postedMph;
  const body =
    overMph > 0
      ? `Going ${goingMph} mph. That is ${overMph} mph over the ${postedMph} mph limit.`
      : `Going ${goingMph} mph. The limit is ${postedMph} mph.`;
  const messages = tokens.map((token) => ({
    to: token,
    title: `${driverName} is speeding`,
    body,
    sound: 'default',
    priority: 'high',
    channelId: PUSH_CHANNEL_ID,
    data: { type: 'speeding', driverId: driverId ?? null },
  }));
  try {
    const response = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(8000),
    });
    const result = await response.json().catch(() => null);
    const tickets = Array.isArray(result?.data) ? result.data : [];
    tickets.forEach((ticket, index) => {
      if (ticket?.details?.error === 'DeviceNotRegistered') {
        db.prepare('DELETE FROM push_tokens WHERE token = ?').run(tokens[index]);
      }
    });
  } catch (err) {
    // The alert still shows on the live map. The next alert tries again.
    console.warn('Speed alert push failed:', err?.message || err);
  }
}

function disconnectParents(userId) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user || isSubscribed(user)) return;
  for (const [ws, meta] of parents) {
    if (meta.userId === userId) ws.close(4402, 'subscription required');
  }
}

// ---------------------------------------------------------------------------
// Accounts, sessions and cookies.
// ---------------------------------------------------------------------------
function findUserByEmail(email) {
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email);
}

function isAdmin(user) {
  return Boolean(user && ADMIN_EMAILS.has(String(user.email || '').trim().toLowerCase()));
}

function canUseSite(user) {
  return isAdmin(user) || isSubscribed(user);
}

function findFamilyForUser(userId) {
  return db.prepare('SELECT * FROM families WHERE owner_user_id = ?').get(userId);
}

function createSession(userId) {
  const token = randomToken();
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  db.prepare('DELETE FROM web_codes WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
    hashToken(token),
    userId,
    now,
    now + SESSION_TTL_MS,
  );
  return token;
}

function findSession(token) {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.*, s.expires_at AS session_expires_at,
              f.id AS fam_id, f.invite_code AS fam_invite_code, f.speed_limit_kmh AS fam_speed_limit_kmh,
              f.speed_tolerance_mph AS fam_speed_tolerance_mph
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN families f ON f.owner_user_id = u.id
       WHERE s.token_hash = ?`,
    )
    .get(hashToken(token));
  if (!row) return null;
  if (Number(row.session_expires_at) <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
    return null;
  }
  return {
    user: {
      id: row.id,
      email: row.email,
      password_hash: row.password_hash,
      subscription_active: row.subscription_active,
      subscription_expires_at: row.subscription_expires_at,
      subscription_product_id: row.subscription_product_id,
    },
    family: {
      id: row.fam_id,
      owner_user_id: row.id,
      invite_code: row.fam_invite_code,
      speed_limit_kmh: row.fam_speed_limit_kmh,
      speed_tolerance_mph: row.fam_speed_tolerance_mph,
    },
  };
}

function bearerToken(req) {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : '';
}

function parentFromRequest(req) {
  const token = bearerToken(req);
  if (!token) return null;
  const session = findSession(token);
  return session ? { ...session, token } : null;
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

function setSessionCookie(req, res, token) {
  const secure = req.secure ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `sm_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`,
  );
}

function clearSessionCookie(req, res) {
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sm_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

function cookieSession(req) {
  const token = parseCookies(req).sm_session;
  if (!token) return null;
  const session = findSession(token);
  return session ? { ...session, token } : null;
}

// Check the Cloudflare Turnstile token sent with signup and web login.
async function verifyCaptcha(req) {
  if (!TURNSTILE_SECRET_KEY) return { ok: true };
  const token = typeof req.body?.captchaToken === 'string' ? req.body.captchaToken.trim() : '';
  if (!token) return { ok: false, status: 400, error: 'Complete the human check, then try again.' };
  if (token.length > 2048) return { ok: false, status: 400, error: 'The human check failed. Try again.' };
  const form = new URLSearchParams();
  form.set('secret', TURNSTILE_SECRET_KEY);
  form.set('response', token);
  if (req.ip) form.set('remoteip', req.ip);
  try {
    const response = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json();
    if (data?.success === true) return { ok: true };
  } catch {
    // A failed check is treated as a failed human check.
  }
  return { ok: false, status: 400, error: 'The human check failed. Try again.' };
}

function validateCredentials(emailRaw, passwordRaw) {
  const email = String(emailRaw || '').trim().toLowerCase();
  const password = String(passwordRaw || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) {
    return { status: 400, error: 'Enter a valid email address.' };
  }
  if (password.length < 8) {
    return { status: 400, error: 'Use a password with at least 8 characters.' };
  }
  if (password.length > 200) {
    return { status: 400, error: 'The password is too long.' };
  }
  return { email, password };
}

function createAccount(email, password) {
  if (findUserByEmail(email)) {
    return { status: 409, error: 'An account with this email already exists. Log in instead.' };
  }
  const userId = randomId('usr');
  const familyId = randomId('fam');
  const now = Date.now();
  let inviteCode = '';
  for (let i = 0; i < 20; i += 1) {
    const candidate = generateInviteCode();
    if (!db.prepare('SELECT 1 FROM families WHERE invite_code = ?').get(candidate)) {
      inviteCode = candidate;
      break;
    }
  }
  if (!inviteCode) {
    return { status: 500, error: 'Could not create a family code. Try again.' };
  }
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)').run(
      userId,
      email,
      hashPassword(password),
      now,
    );
    db.prepare(
      'INSERT INTO families (id, owner_user_id, invite_code, speed_limit_kmh, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(familyId, userId, inviteCode, DEFAULT_SPEED_LIMIT, now);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    if (String(err?.message || '').includes('UNIQUE')) {
      return { status: 409, error: 'An account with this email already exists. Log in instead.' };
    }
    throw err;
  }
  const token = createSession(userId);
  const session = findSession(token);
  return { status: 201, token, ...session };
}

function accountPayload(session) {
  return {
    user: { id: session.user.id, email: session.user.email },
    family: {
      id: session.family.id,
      inviteCode: session.family.invite_code,
      ...speedSettingsFor(session.family),
    },
    subscription: {
      active: isSubscribed(session.user),
      expiresAt: session.user.subscription_expires_at ?? null,
      productId: session.user.subscription_product_id ?? null,
    },
  };
}

// ---------------------------------------------------------------------------
// Drivers and live locations (scoped to one family).
// ---------------------------------------------------------------------------
// Speed settings in mph plus the speed where alerts start (limit + allowance).
function speedSettingsFor(family) {
  const limitMph = kmhToMph(family.speed_limit_kmh);
  const toleranceMph = Number(family.speed_tolerance_mph) || 0;
  const alertMph = limitMph + toleranceMph;
  return {
    speedLimitKmh: family.speed_limit_kmh,
    speedLimitMph: limitMph,
    toleranceMph,
    alertLimitKmh: mphToKmh(alertMph),
    alertLimitMph: alertMph,
  };
}

function publicDriver(row, alertLimitKmh) {
  let trail = [];
  try {
    trail = JSON.parse(row.trail_json || '[]');
  } catch {
    trail = [];
  }
  return {
    id: row.id,
    name: row.name,
    lat: row.last_lat,
    lng: row.last_lng,
    speedKmh: row.speed_kmh,
    heading: row.heading,
    accuracy: row.accuracy,
    online: Boolean(row.online),
    ended: Boolean(row.ended),
    overLimit: Boolean(row.online) && row.speed_kmh > alertLimitKmh,
    maxSpeedKmh: Math.round(row.max_speed_kmh * 10) / 10,
    lastSeenAt: row.last_seen_at,
    tripStartedAt: row.trip_started_at,
    trail,
  };
}

function snapshotFor(family) {
  const settings = speedSettingsFor(family);
  const drivers = db
    .prepare('SELECT * FROM drivers WHERE family_id = ? AND last_seen_at > 0 ORDER BY created_at ASC')
    .all(family.id)
    .map((row) => publicDriver(row, settings.alertLimitKmh));
  return {
    type: 'snapshot',
    ...settings,
    familyCode: family.invite_code,
    now: Date.now(),
    drivers,
    alerts: alertsFor(family.id).slice(0, MAX_ALERTS),
  };
}

function joinDriver(body) {
  const driverId = typeof body?.driverId === 'string' ? body.driverId.trim() : '';
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 40) : '';
  const code = normalizeCode(body?.code);
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(driverId)) {
    return { status: 400, error: 'driverId is not valid.' };
  }
  if (!code) return { status: 400, error: 'Enter the family code from the parent.' };
  if (!name) return { status: 400, error: 'Enter your name.' };

  const family = db.prepare('SELECT * FROM families WHERE invite_code = ?').get(code);
  if (!family) {
    return { status: 404, error: 'Family code not found. Check the code with the parent.' };
  }

  const token = randomToken();
  const now = Date.now();
  const existing = db.prepare('SELECT * FROM drivers WHERE id = ?').get(driverId);
  if (existing) {
    // A phone that starts a trip again gets a fresh token and a clean trip.
    db.prepare(
      `UPDATE drivers
       SET family_id = ?, name = ?, token_hash = ?, online = 0, ended = 0, alerting = 0,
           max_speed_kmh = 0, last_seen_at = 0, trip_started_at = ?, last_alert_at = 0, trail_json = '[]'
       WHERE id = ?`,
    ).run(family.id, name, hashToken(token), now, driverId);
  } else {
    db.prepare(
      `INSERT INTO drivers (id, family_id, name, token_hash, trip_started_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(driverId, family.id, name, hashToken(token), now, now);
  }
  return {
    status: 200,
    body: { ok: true, token, ...speedSettingsFor(family) },
  };
}

function driverFromRequest(req, driverId) {
  const token = bearerToken(req);
  if (!token) return null;
  const row = db.prepare('SELECT * FROM drivers WHERE token_hash = ?').get(hashToken(token));
  if (!row) return null;
  if (driverId && row.id !== driverId) return null;
  return row;
}

function updateLocation(req, body) {
  const driverId = typeof body?.driverId === 'string' ? body.driverId.trim() : '';
  const driver = driverFromRequest(req, driverId || null);
  if (!driver) {
    return { status: 401, error: 'Driver is not registered. Start the trip again.' };
  }

  const lat = Number(body.lat);
  const lng = Number(body.lng);
  const speed = Number(body.speedKmh);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return { status: 400, error: 'lat and lng must be valid coordinates' };
  }
  if (!Number.isFinite(speed) || speed < 0 || speed > 400) {
    return { status: 400, error: 'speedKmh must be between 0 and 400' };
  }

  const family = db.prepare('SELECT * FROM families WHERE id = ?').get(driver.family_id);
  if (!family) return { status: 401, error: 'Driver is not registered. Start the trip again.' };
  const settings = speedSettingsFor(family);
  const limit = settings.speedLimitKmh;
  const alertLimit = settings.alertLimitKmh;

  const now = Date.now();
  const heading = Number(body.heading);
  const accuracy = Number(body.accuracy);
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 40) : '';
  const shownName = name || driver.name;
  const speedKmh = Math.round(speed * 10) / 10;

  let ended = Boolean(driver.ended);
  let tripStartedAt = driver.trip_started_at || now;
  let maxSpeed = driver.max_speed_kmh;
  let alerting = Boolean(driver.alerting);
  let lastAlertAt = driver.last_alert_at;
  let trail = [];
  try {
    trail = JSON.parse(driver.trail_json || '[]');
  } catch {
    trail = [];
  }

  if (ended) {
    // A new trip starts after the driver ended the previous one.
    ended = false;
    tripStartedAt = now;
    maxSpeed = 0;
    lastAlertAt = 0;
    alerting = false;
    trail = [];
  } else if (!driver.online && driver.last_seen_at > 0) {
    addAlert(family.id, 'online', 'info', `${shownName} is sharing again.`, driver.id);
  }

  maxSpeed = Math.max(maxSpeed, speed);
  trail.push({ lat, lng, speedKmh, ts: now });
  if (trail.length > MAX_TRAIL_POINTS) trail.splice(0, trail.length - MAX_TRAIL_POINTS);

  if (speed > alertLimit) {
    if (!alerting && now - lastAlertAt > ALERT_COOLDOWN_MS) {
      alerting = true;
      lastAlertAt = now;
      const goingMph = Math.round(speed / KMH_PER_MPH);
      const overMph = goingMph - settings.speedLimitMph;
      const message =
        overMph > 0
          ? `${shownName} is going ${goingMph} mph, ${overMph} over the ${settings.speedLimitMph} mph limit.`
          : `${shownName} is going ${goingMph} mph (limit ${settings.speedLimitMph} mph).`;
      addAlert(family.id, 'speeding', 'danger', message, driver.id);
      sendSpeedingPush(family.id, driver.id, shownName, speed, limit);
    }
  } else if (speed <= alertLimit - HYSTERESIS_KMH) {
    alerting = false;
  }

  db.prepare(
    `UPDATE drivers
     SET name = ?, last_lat = ?, last_lng = ?, speed_kmh = ?, heading = ?, accuracy = ?,
         online = 1, ended = 0, alerting = ?, max_speed_kmh = ?, last_seen_at = ?,
         trip_started_at = ?, last_alert_at = ?, trail_json = ?
     WHERE id = ?`,
  ).run(
    shownName,
    lat,
    lng,
    speedKmh,
    Number.isFinite(heading) ? heading : (driver.heading ?? null),
    Number.isFinite(accuracy) ? accuracy : (driver.accuracy ?? null),
    alerting ? 1 : 0,
    maxSpeed,
    now,
    tripStartedAt,
    lastAlertAt,
    JSON.stringify(trail),
    driver.id,
  );

  const updated = db.prepare('SELECT * FROM drivers WHERE id = ?').get(driver.id);
  const publicState = publicDriver(updated, alertLimit);
  broadcastToFamily(family.id, { type: 'driver', driver: publicState });
  return {
    status: 200,
    body: { ok: true, ...settings, overLimit: publicState.overLimit },
  };
}

function endTrip(req, body) {
  const driverId = typeof body?.driverId === 'string' ? body.driverId.trim() : '';
  const driver = driverFromRequest(req, driverId || null);
  if (!driver) return { status: 401, error: 'Driver is not registered. Start the trip again.' };

  const family = db.prepare('SELECT * FROM families WHERE id = ?').get(driver.family_id);
  if (driver.online) {
    db.prepare('UPDATE drivers SET online = 0, ended = 1, alerting = 0 WHERE id = ?').run(driver.id);
    addAlert(family.id, 'trip-end', 'info', `${driver.name} ended the trip.`, driver.id);
    const updated = db.prepare('SELECT * FROM drivers WHERE id = ?').get(driver.id);
    broadcastToFamily(family.id, {
      type: 'driver',
      driver: publicDriver(updated, speedSettingsFor(family).alertLimitKmh),
    });
  }
  return { status: 200, body: { ok: true } };
}

function setSpeedSettings(familyId, limitValue, toleranceValue) {
  const family = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId);
  if (!family) return { error: 'Family not found.' };
  const limitMph = Number(limitValue);
  if (!Number.isFinite(limitMph) || limitMph < SPEED_LIMIT_MIN_MPH || limitMph > SPEED_LIMIT_MAX_MPH) {
    return { error: `Speed limit must be between ${SPEED_LIMIT_MIN_MPH} and ${SPEED_LIMIT_MAX_MPH} mph.` };
  }
  const toleranceRaw =
    toleranceValue == null || toleranceValue === '' ? family.speed_tolerance_mph : Number(toleranceValue);
  if (
    !Number.isFinite(toleranceRaw) ||
    toleranceRaw < SPEED_TOLERANCE_MIN_MPH ||
    toleranceRaw > SPEED_TOLERANCE_MAX_MPH
  ) {
    return {
      error: `Allowance must be between ${SPEED_TOLERANCE_MIN_MPH} and ${SPEED_TOLERANCE_MAX_MPH} mph over the limit.`,
    };
  }
  const wholeMph = Math.round(limitMph);
  const toleranceMph = Math.round(toleranceRaw);
  const kmh = mphToKmh(wholeMph);
  db.prepare('UPDATE families SET speed_limit_kmh = ?, speed_tolerance_mph = ? WHERE id = ?').run(
    kmh,
    toleranceMph,
    familyId,
  );
  db.prepare('UPDATE drivers SET alerting = 0 WHERE family_id = ?').run(familyId);
  const updated = db.prepare('SELECT * FROM families WHERE id = ?').get(familyId);
  const settings = speedSettingsFor(updated);
  broadcastToFamily(familyId, { type: 'limit', ...settings });
  return { ok: true, ...settings };
}

// ---------------------------------------------------------------------------
// Subscription webhook from RevenueCat (App Store / Google Play).
// ---------------------------------------------------------------------------
function applyRevenueCatEvent(event) {
  const type = String(event?.type || '');
  const rawExpiry = Number(event?.expiration_at_ms);
  const expiresAt = Number.isFinite(rawExpiry) && rawExpiry > 0 ? rawExpiry : null;
  const productId = typeof event?.product_id === 'string' && event.product_id ? event.product_id : null;

  // A transfer moves a purchase from one app user to another.
  if (type === 'TRANSFER') {
    const from = Array.isArray(event.transferred_from) ? event.transferred_from.map(String) : [];
    const to = Array.isArray(event.transferred_to) ? event.transferred_to.map(String) : [];
    for (const id of from) {
      db.prepare('UPDATE users SET subscription_active = 0 WHERE id = ?').run(id);
    }
    for (const id of to) {
      db.prepare(
        'UPDATE users SET subscription_active = 1, subscription_expires_at = COALESCE(?, subscription_expires_at) WHERE id = ?',
      ).run(expiresAt, id);
    }
    return { matched: from.length + to.length > 0 };
  }

  const appUserId = String(event?.app_user_id || event?.original_app_user_id || '');
  const user = appUserId ? db.prepare('SELECT * FROM users WHERE id = ?').get(appUserId) : null;
  if (!user) return { matched: false };

  // Always keep an end date. If an event has no date, keep a future date or allow at most 31 days.
  const currentExpiry = Number(user.subscription_expires_at);
  const effectiveExpiry =
    expiresAt ??
    (currentExpiry > Date.now() ? currentExpiry : Date.now() + 31 * 24 * 60 * 60 * 1000);

  const activate = () =>
    db
      .prepare(
        `UPDATE users
         SET subscription_active = 1,
             subscription_expires_at = ?,
             subscription_product_id = COALESCE(?, subscription_product_id)
         WHERE id = ?`,
      )
      .run(effectiveExpiry, productId, user.id);
  const deactivate = () => db.prepare('UPDATE users SET subscription_active = 0 WHERE id = ?').run(user.id);
  const setExpiry = () =>
    db.prepare('UPDATE users SET subscription_expires_at = ? WHERE id = ?').run(expiresAt, user.id);

  switch (type) {
    case 'INITIAL_PURCHASE':
    case 'RENEWAL':
    case 'PRODUCT_CHANGE':
    case 'UNCANCELLATION':
    case 'SUBSCRIPTION_EXTENDED':
    case 'TEMPORARY_ENTITLEMENT_GRANT':
      activate();
      break;
    case 'CANCELLATION':
      // The parent keeps access until the paid period ends.
      if (expiresAt != null) setExpiry();
      break;
    case 'EXPIRATION':
    case 'REFUND':
      deactivate();
      break;
    default:
      break;
  }
  return { matched: true };
}

function deleteAccountData(userId) {
  const family = findFamilyForUser(userId);
  db.exec('BEGIN');
  try {
    if (family) db.prepare('DELETE FROM drivers WHERE family_id = ?').run(family.id);
    db.prepare('DELETE FROM push_tokens WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM web_codes WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM revenuecat_events WHERE app_user_id = ?').run(userId);
    if (family) db.prepare('DELETE FROM families WHERE id = ?').run(family.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  if (family) alertsByFamily.delete(family.id);
  for (const [ws, meta] of parents) {
    if (meta.userId === userId) ws.close(4401, 'account deleted');
  }
}

// ---------------------------------------------------------------------------
// HTTP app.
// ---------------------------------------------------------------------------
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/health', (req, res) => res.json({ ok: true }));

app.get('/api/config', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    captcha: {
      required: Boolean(TURNSTILE_SECRET_KEY),
      siteKey: TURNSTILE_SITE_KEY,
    },
  });
});

// ---- Account API (used by the phone app) ----
const authLimiter = rateLimit('auth', 40, 10 * 60 * 1000);
const joinLimiter = rateLimit('join', 40, 10 * 60 * 1000);

app.post('/api/auth/signup', authLimiter, async (req, res) => {
  const captcha = await verifyCaptcha(req);
  if (!captcha.ok) return res.status(captcha.status || 400).json({ error: captcha.error });
  const checked = validateCredentials(req.body?.email, req.body?.password);
  if (checked.error) return res.status(checked.status).json({ error: checked.error });
  const created = createAccount(checked.email, checked.password);
  if (created.error) return res.status(created.status).json({ error: created.error });
  res.status(201).json({ token: created.token, ...accountPayload(created) });
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const user = findUserByEmail(email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Email or password is wrong.' });
  }
  const token = createSession(user.id);
  const session = findSession(token);
  res.json({ token, ...accountPayload(session) });
});

app.get('/api/me', (req, res) => {
  const parent = parentFromRequest(req);
  if (!parent) return res.status(401).json({ error: 'Please log in again.' });
  res.json(accountPayload(parent));
});

app.post('/api/auth/logout', (req, res) => {
  const token = bearerToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  res.json({ ok: true });
});

app.post('/api/auth/web-code', (req, res) => {
  const parent = parentFromRequest(req);
  if (!parent) return res.status(401).json({ error: 'Please log in again.' });
  const code = randomToken(24);
  const now = Date.now();
  db.prepare('DELETE FROM web_codes WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO web_codes (code_hash, user_id, expires_at, used) VALUES (?, ?, ?, 0)').run(
    hashToken(code),
    parent.user.id,
    now + WEB_CODE_TTL_MS,
  );
  res.json({ code, expiresInSeconds: Math.floor(WEB_CODE_TTL_MS / 1000) });
});

app.get('/api/billing/status', (req, res) => {
  const parent = parentFromRequest(req);
  if (!parent) return res.status(401).json({ error: 'Please log in again.' });
  res.json(accountPayload(parent).subscription);
});

app.post('/api/billing/revenuecat', (req, res) => {
  if (!RC_WEBHOOK_SECRET) {
    return res.status(503).json({ error: 'Billing webhook is not configured.' });
  }
  const given = Buffer.from(String(req.headers.authorization || ''));
  const expected = Buffer.from(`Bearer ${RC_WEBHOOK_SECRET}`);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  const event = req.body?.event;
  if (!event || !event.id || !event.type) return res.status(400).json({ error: 'invalid event' });

  const eventId = String(event.id);
  if (db.prepare('SELECT 1 FROM revenuecat_events WHERE id = ?').get(eventId)) {
    return res.json({ ok: true, duplicate: true });
  }

  // Apply the change and record the event together, so a retry cannot be skipped.
  let result;
  db.exec('BEGIN');
  try {
    result = applyRevenueCatEvent(event);
    db.prepare(
      'INSERT INTO revenuecat_events (id, type, app_user_id, event_timestamp_ms, received_at, payload) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      eventId,
      String(event.type),
      String(event.app_user_id || ''),
      Number.isFinite(Number(event.event_timestamp_ms)) ? Number(event.event_timestamp_ms) : null,
      Date.now(),
      '{}',
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (result.matched && ['EXPIRATION', 'REFUND', 'TRANSFER'].includes(String(event.type))) {
    const ids = new Set();
    const mainId = String(event.app_user_id || event.original_app_user_id || '');
    if (mainId) ids.add(mainId);
    for (const list of [event.transferred_from, event.transferred_to]) {
      if (Array.isArray(list)) for (const id of list) ids.add(String(id));
    }
    for (const id of ids) disconnectParents(id);
  }
  res.json({ ok: true });
});

app.post('/api/account/delete', (req, res) => {
  const parent = parentFromRequest(req);
  if (!parent) return res.status(401).json({ error: 'Please log in again.' });
  deleteAccountData(parent.user.id);
  res.json({ ok: true });
});

app.post('/api/account/password', authLimiter, (req, res) => {
  const parent = parentFromRequest(req);
  if (!parent) return res.status(401).json({ error: 'Please log in again.' });
  const currentPassword = String(req.body?.currentPassword || '');
  const newPassword = String(req.body?.newPassword || '');
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(parent.user.id);
  if (!user || !verifyPassword(currentPassword, user.password_hash)) {
    return res.status(400).json({ error: 'Your current password is wrong.' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'Use a new password with at least 8 characters.' });
  }
  if (newPassword.length > 200) {
    return res.status(400).json({ error: 'The new password is too long.' });
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
    hashPassword(newPassword),
    user.id,
  );
  // Keep this phone logged in. Log the account out everywhere else.
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(
    user.id,
    hashToken(bearerToken(req)),
  );
  res.json({ ok: true });
});

app.post('/api/push/register', (req, res) => {
  const parent = parentFromRequest(req);
  if (!parent) return res.status(401).json({ error: 'Please log in again.' });
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!validPushToken(token)) return res.status(400).json({ error: 'Push token is not valid.' });
  const platform = req.body?.platform === 'ios' || req.body?.platform === 'android' ? req.body.platform : '';
  db.prepare(
    `INSERT INTO push_tokens (token, user_id, platform, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform, created_at = excluded.created_at`,
  ).run(token, parent.user.id, platform, Date.now());
  res.json({ ok: true });
});

app.post('/api/push/unregister', (req, res) => {
  const parent = parentFromRequest(req);
  if (!parent) return res.status(401).json({ error: 'Please log in again.' });
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (token) {
    db.prepare('DELETE FROM push_tokens WHERE token = ? AND user_id = ?').run(token, parent.user.id);
  }
  res.json({ ok: true });
});

// ---- Driver API (used by the kid's phone) ----
app.post('/api/drivers/join', joinLimiter, (req, res) => {
  const result = joinDriver(req.body ?? {});
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result.body);
});

app.post('/api/location', (req, res) => {
  const result = updateLocation(req, req.body ?? {});
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result.body);
});

app.post('/api/trip/stop', (req, res) => {
  const result = endTrip(req, req.body ?? {});
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result.body);
});

// ---- Web pages and login ----
app.get('/', (req, res) => {
  const session = cookieSession(req);
  if (!session) return res.redirect('/login');
  if (!canUseSite(session.user)) return res.redirect('/subscribe');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/index.html', (req, res) => res.redirect('/'));

app.get('/captcha', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'captcha.html'));
});

app.get('/login', (req, res) => {
  const session = cookieSession(req);
  if (session) return res.redirect(canUseSite(session.user) ? '/' : '/subscribe');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// Help page for a parent who forgot the password. The owner sets a new one from the owner page.
app.get('/forgot', (req, res) => {
  const html = fs
    .readFileSync(path.join(__dirname, 'public', 'forgot.html'), 'utf8')
    .replaceAll('{{SUPPORT_EMAIL}}', SUPPORT_EMAIL);
  res.setHeader('Cache-Control', 'no-store');
  res.type('html').send(html);
});

app.get('/subscribe', (req, res) => {
  const session = cookieSession(req);
  if (!session) return res.redirect('/login');
  if (canUseSite(session.user)) return res.redirect('/');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'public', 'subscribe.html'));
});

// ---- Owner page: see all parent accounts and manage plans without paying. ----
const OWNER_DIR = path.join(__dirname, 'owner');

function ownerOnly(req, res) {
  const session = cookieSession(req);
  if (!session) {
    res.status(401).json({ error: 'Please log in again.' });
    return null;
  }
  if (!isAdmin(session.user)) {
    res.status(403).json({ error: 'This page is for the site owner.' });
    return null;
  }
  return session;
}

app.get('/admin', (req, res) => {
  const session = cookieSession(req);
  if (!session) return res.redirect('/login');
  if (!isAdmin(session.user)) {
    return res.status(403).type('text').send('This page is for the site owner.');
  }
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(OWNER_DIR, 'admin.html'));
});

app.get('/admin.js', (req, res) => {
  const session = cookieSession(req);
  if (!session || !isAdmin(session.user)) return res.sendStatus(403);
  res.setHeader('Cache-Control', 'no-store');
  res.type('application/javascript').sendFile(path.join(OWNER_DIR, 'admin.js'));
});

app.get('/api/admin/accounts', (req, res) => {
  const session = ownerOnly(req, res);
  if (!session) return;
  const rows = db
    .prepare(
      `SELECT u.id, u.email, u.created_at, u.subscription_active, u.subscription_expires_at,
              u.subscription_product_id, f.invite_code,
              (SELECT COUNT(*) FROM drivers d WHERE d.family_id = f.id) AS driver_count
       FROM users u
       LEFT JOIN families f ON f.owner_user_id = u.id
       ORDER BY u.created_at DESC`,
    )
    .all();
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    me: session.user.id,
    accounts: rows.map((row) => ({
      id: row.id,
      email: row.email,
      createdAt: row.created_at,
      inviteCode: row.invite_code || null,
      driverCount: Number(row.driver_count) || 0,
      subscribed: isSubscribed(row),
      admin: isAdmin(row),
      freePlan: row.subscription_product_id === 'owner_grant' && isSubscribed(row),
      expiresAt: row.subscription_expires_at ?? null,
      productId: row.subscription_product_id ?? null,
    })),
  });
});

app.post('/api/admin/accounts/:id/free', (req, res) => {
  const session = ownerOnly(req, res);
  if (!session) return;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  const expiresAt = Date.now() + 10 * 365 * 24 * 60 * 60 * 1000;
  db.prepare(
    `UPDATE users SET subscription_active = 1, subscription_expires_at = ?, subscription_product_id = 'owner_grant' WHERE id = ?`,
  ).run(expiresAt, user.id);
  res.json({ ok: true });
});

app.post('/api/admin/accounts/:id/revoke', (req, res) => {
  const session = ownerOnly(req, res);
  if (!session) return;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  if (user.subscription_product_id !== 'owner_grant') {
    return res.status(400).json({ error: 'This account does not have a free plan from the owner page.' });
  }
  db.prepare(
    'UPDATE users SET subscription_active = 0, subscription_expires_at = NULL, subscription_product_id = NULL WHERE id = ?',
  ).run(user.id);
  disconnectParents(user.id);
  res.json({ ok: true });
});

app.post('/api/admin/accounts/:id/reset-password', (req, res) => {
  const session = ownerOnly(req, res);
  if (!session) return;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  if (user.id === session.user.id) {
    return res.status(400).json({ error: 'Change your own password from the app account screen.' });
  }
  // A readable temporary password: three groups of four characters.
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const groups = [];
  for (let g = 0; g < 3; g += 1) {
    let part = '';
    for (let i = 0; i < 4; i += 1) part += alphabet[crypto.randomInt(alphabet.length)];
    groups.push(part);
  }
  const password = groups.join('-');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
    hashPassword(password),
    user.id,
  );
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  for (const [ws, meta] of parents) {
    if (meta.userId === user.id) ws.close(4401, 'login required');
  }
  res.json({ ok: true, password });
});

app.post('/api/admin/accounts/:id/delete', (req, res) => {
  const session = ownerOnly(req, res);
  if (!session) return;
  if (req.params.id === session.user.id) {
    return res.status(400).json({ error: 'You cannot delete your own account here.' });
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'Account not found.' });
  deleteAccountData(user.id);
  res.json({ ok: true });
});

// Public legal pages (opened from the app and linked on the web pages).
function sendLegalPage(filename) {
  const html = fs
    .readFileSync(path.join(__dirname, 'legal', filename), 'utf8')
    .replaceAll('{{SUPPORT_EMAIL}}', SUPPORT_EMAIL);
  return (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(html);
  };
}
app.get('/privacy', sendLegalPage('privacy.html'));
app.get('/terms', sendLegalPage('terms.html'));

// One-time code from the phone app: sets the login cookie, then opens the map.
app.get('/auth', (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  if (!code) return res.redirect('/login');
  const codeHash = hashToken(code);
  const row = db.prepare('SELECT * FROM web_codes WHERE code_hash = ?').get(codeHash);
  const now = Date.now();
  if (!row || row.used || Number(row.expires_at) <= now) return res.redirect('/login');
  db.prepare('UPDATE web_codes SET used = 1 WHERE code_hash = ?').run(codeHash);
  const token = createSession(row.user_id);
  setSessionCookie(req, res, token);
  res.redirect('/');
});

app.post('/api/auth/web-login', authLimiter, async (req, res) => {
  const captcha = await verifyCaptcha(req);
  if (!captcha.ok) return res.status(captcha.status || 400).json({ error: captcha.error });
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const user = findUserByEmail(email);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Email or password is wrong.' });
  }
  setSessionCookie(req, res, createSession(user.id));
  res.json({ ok: true });
});

app.post('/api/auth/web-signup', authLimiter, async (req, res) => {
  const captcha = await verifyCaptcha(req);
  if (!captcha.ok) return res.status(captcha.status || 400).json({ error: captcha.error });
  const checked = validateCredentials(req.body?.email, req.body?.password);
  if (checked.error) return res.status(checked.status).json({ error: checked.error });
  const created = createAccount(checked.email, checked.password);
  if (created.error) return res.status(created.status).json({ error: created.error });
  setSessionCookie(req, res, created.token);
  res.status(201).json({ ok: true });
});

app.post('/api/auth/web-logout', (req, res) => {
  const session = cookieSession(req);
  if (session) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(session.token));
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

app.use(express.static(path.join(__dirname, 'public'), { index: false }));

// Friendly page for unknown addresses.
app.use((req, res) => {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found.' });
  }
  res.setHeader('Cache-Control', 'no-store');
  res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
});

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'invalid JSON body' });
  }
  console.error(err);
  res.status(500).json({ error: 'server error' });
});

// ---------------------------------------------------------------------------
// WebSocket: live parent dashboard, scoped to the logged-in parent's family.
// ---------------------------------------------------------------------------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

wss.on('connection', (ws, req) => {
  const session = cookieSession(req);
  if (!session) {
    ws.send(JSON.stringify({ type: 'error', code: 'login', message: 'Please log in.' }));
    ws.close(4401, 'login required');
    return;
  }
  if (!canUseSite(session.user)) {
    ws.send(JSON.stringify({ type: 'error', code: 'subscription', message: 'A subscription is needed.' }));
    ws.close(4402, 'subscription required');
    return;
  }

  const meta = { userId: session.user.id, familyId: session.family.id };
  parents.set(ws, meta);
  ws.send(JSON.stringify(snapshotFor(session.family)));

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg && msg.type === 'setLimit') {
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(meta.userId);
      if (!user || !canUseSite(user)) {
        ws.close(4402, 'subscription required');
        return;
      }
      // The dashboard sends the limit in mph. Old pages may still send km/h.
      const requestedMph =
        msg.speedLimitMph != null
          ? msg.speedLimitMph
          : msg.speedLimitKmh != null
            ? kmhToMph(msg.speedLimitKmh)
            : NaN;
      const result = setSpeedSettings(meta.familyId, requestedMph, msg.toleranceMph);
      if (result.error) ws.send(JSON.stringify({ type: 'error', message: result.error }));
    }
  });

  ws.on('close', () => parents.delete(ws));
  ws.on('error', () => parents.delete(ws));
});

// Mark drivers as offline when their phone stops sending data.
setInterval(() => {
  const cutoff = Date.now() - OFFLINE_AFTER_MS;
  const stale = db
    .prepare('SELECT * FROM drivers WHERE online = 1 AND last_seen_at > 0 AND last_seen_at < ?')
    .all(cutoff);
  for (const driver of stale) {
    db.prepare('UPDATE drivers SET online = 0, alerting = 0 WHERE id = ?').run(driver.id);
    const family = db.prepare('SELECT * FROM families WHERE id = ?').get(driver.family_id);
    if (!family) continue;
    addAlert(family.id, 'offline', 'danger', `Signal lost for ${driver.name}.`, driver.id);
    const updated = db.prepare('SELECT * FROM drivers WHERE id = ?').get(driver.id);
    broadcastToFamily(family.id, {
      type: 'driver',
      driver: publicDriver(updated, speedSettingsFor(family).alertLimitKmh),
    });
  }
}, 2000);

// Local demo account for trying the dashboard without store purchases.
function seedDemo() {
  if (process.env.SEED_DEMO !== '1') return;
  const email = 'demo@example.com';
  const password = 'speeddemo123';
  let user = findUserByEmail(email);
  let family;
  if (!user) {
    const userId = randomId('usr');
    const familyId = randomId('fam');
    const now = Date.now();
    const code = db.prepare('SELECT 1 FROM families WHERE invite_code = ?').get('DEMOKIDS')
      ? generateInviteCode()
      : 'DEMOKIDS';
    db.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)').run(
      userId,
      email,
      hashPassword(password),
      now,
    );
    db.prepare(
      'INSERT INTO families (id, owner_user_id, invite_code, speed_limit_kmh, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(familyId, userId, code, DEFAULT_SPEED_LIMIT, now);
    user = findUserByEmail(email);
    family = findFamilyForUser(user.id);
  } else {
    family = findFamilyForUser(user.id);
  }
  db.prepare(
    'UPDATE users SET subscription_active = 1, subscription_expires_at = ?, subscription_product_id = ? WHERE id = ?',
  ).run(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000, 'demo_monthly', user.id);
  console.log(`Demo parent login: ${email} / ${password} (family code ${family.invite_code})`);
}

seedDemo();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`HeliWatch server is running at http://localhost:${PORT}`);
  console.log(`Parent dashboard: http://localhost:${PORT}/  (login required)`);
  console.log(
    TURNSTILE_SECRET_KEY
      ? 'CAPTCHA is ON for parent signup and web login.'
      : 'CAPTCHA is OFF. Set TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY to turn it on.',
  );
});
