/**
 * auth.js — Authentication + user management module
 * Dual mode: PostgreSQL or JSON file storage (see db.js)
 */

import crypto from "crypto";
import { isDbAvailable, query, getOne, getMany, jsonStore } from "./db.js";
import { sendVerificationEmail, sendPasswordResetEmail } from "./mailer.js";
import {
  canDiscoverUser,
  normalizeUserPrivacySettings,
  userPrivacyDbPatch,
} from "./privacy.js";

function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 100000, 64, "sha512").toString("hex");
}
export function genToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("hex");
}

function hashSessionToken(token = "") {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function cleanAuthText(value, max) {
  return String(value || "").replace(/\u0000/g, "").trim().slice(0, max);
}

/* Public user shape returned to clients (never leak password/salt/tokens) */
export function publicUser(u, { includeSettings = false } = {}) {
  if (!u) return null;
  const user = {
    id: u.id,
    username: u.username,
    displayName: u.display_name || u.username,
    avatarUrl: u.avatar_url || "",
    bio: u.bio || "",
    isBot: !!u.is_bot,
    status: u.status || "offline",
    lastSeen: u.last_seen || null,
  };
  if (includeSettings) user.settings = normalizeUserPrivacySettings(u);
  return user;
}

/* ══════════════════════════════════════
   USER CRUD — dual mode
══════════════════════════════════════ */
async function findUserBy(field, value) {
  if (isDbAvailable()) {
    const col = field === "email" ? "lower(email)" : "lower(username)";
    return getOne(`SELECT * FROM users WHERE ${col}=lower($1)`, [value]);
  }
  const lv = String(value).toLowerCase();
  return jsonStore.find("users", u => u[field]?.toLowerCase() === lv);
}

export async function findUserById(id) {
  if (isDbAvailable()) return getOne("SELECT * FROM users WHERE id=$1", [id]);
  return jsonStore.get("users", id);
}
export async function findUserByUsername(username) { return findUserBy("username", username); }

export async function searchUsers(q, excludeUserId) {
  const term = (q || "").trim();
  if (!term) return [];
  if (isDbAvailable()) {
    const rows = await getMany(
      `SELECT * FROM users
       WHERE id != $1 AND is_bot = FALSE
         AND COALESCE(allow_search, TRUE) = TRUE
         AND COALESCE(profile_visibility, 'everyone') != 'nobody'
         AND (username ILIKE $2 OR display_name ILIKE $2)
       ORDER BY username LIMIT 20`,
      [excludeUserId || 0, `%${term}%`]
    );
    return rows.map(publicUser);
  }
  const lv = term.toLowerCase();
  return jsonStore
    .filter("users", u => canDiscoverUser(u, excludeUserId) &&
      (u.username?.toLowerCase().includes(lv) || u.display_name?.toLowerCase().includes(lv)))
    .slice(0, 20)
    .map(publicUser);
}

export async function suggestedUsers(excludeUserId, { limit = 8 } = {}) {
  const cappedLimit = Math.min(Math.max(Number(limit) || 8, 1), 20);
  if (isDbAvailable()) {
    const rows = await getMany(
      `SELECT * FROM users
       WHERE id != $1 AND is_bot = FALSE
         AND COALESCE(allow_search, TRUE) = TRUE
         AND COALESCE(profile_visibility, 'everyone') != 'nobody'
       ORDER BY COALESCE(last_seen, created_at, 0) DESC, username
       LIMIT $2`,
      [excludeUserId || 0, cappedLimit]
    );
    return rows.map(publicUser);
  }
  return jsonStore
    .getAll("users")
    .filter(u => canDiscoverUser(u, excludeUserId))
    .sort((a, b) => (b.last_seen || b.created_at || 0) - (a.last_seen || a.created_at || 0))
    .slice(0, cappedLimit)
    .map(publicUser);
}

async function createUser(userData) {
  if (isDbAvailable()) {
    return getOne(
      `INSERT INTO users(username,email,password_hash,salt,display_name,verify_token,email_verified,status,created_at)
       VALUES($1,$2,$3,$4,$1,$5,FALSE,'offline',$6) RETURNING *`,
      [userData.username, userData.email, userData.password_hash,
       userData.salt, userData.verify_token, Date.now()]
    );
  }
  const id  = jsonStore.nextId("users");
  const user = { id, ...userData, ...userPrivacyDbPatch(), created_at: Date.now(), email_verified: false, status: "offline" };
  jsonStore.set("users", id, user);
  return user;
}

export async function updateUser(id, patch) {
  if (isDbAvailable()) {
    const fields = Object.keys(patch).map((k, i) => `${k}=$${i + 2}`).join(",");
    return getOne(`UPDATE users SET ${fields} WHERE id=$1 RETURNING *`,
      [id, ...Object.values(patch)]);
  }
  return jsonStore.update("users", id, patch);
}

/* ══════════════════════════════════════
   BOT USER (LoveAI) — seeded on startup
══════════════════════════════════════ */
export async function ensureBotUser() {
  let bot = await findUserByUsername("loveai");
  if (bot) return bot;

  const salt = genToken(32);
  if (isDbAvailable()) {
    bot = await getOne(
      `INSERT INTO users(username,email,password_hash,salt,display_name,bio,is_bot,email_verified,status,created_at)
       VALUES('loveai','bot@lovegram.local',$1,$2,'LoveAI ❤️','Твій AI-асистент. Просто напиши мені що завгодно.',TRUE,TRUE,'online',$3)
       ON CONFLICT (username) DO NOTHING RETURNING *`,
      [hashPassword(genToken(16), salt), salt, Date.now()]
    );
    if (!bot) bot = await findUserByUsername("loveai");
  } else {
    const id = jsonStore.nextId("users");
    bot = jsonStore.set("users", id, {
      id, username: "loveai", email: "bot@lovegram.local",
      password_hash: hashPassword(genToken(16), salt), salt,
      display_name: "LoveAI ❤️", bio: "Твій AI-асистент. Просто напиши мені що завгодно.",
      is_bot: true, email_verified: true, status: "online",
      created_at: Date.now(),
    });
  }
  return bot;
}

/* ══════════════════════════════════════
   REGISTER
══════════════════════════════════════ */
export async function registerUser({ username, email, password } = {}) {
  username = cleanAuthText(username, 32);
  email = cleanAuthText(email, 120).toLowerCase();
  password = String(password || "").slice(0, 256);
  if (!username || !email || !password) return { error: "Заповніть усі поля" };
  if (username.length < 3)  return { error: "Ім'я — мінімум 3 символи" };
  if (password.length < 6)  return { error: "Пароль — мінімум 6 символів" };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Некоректний email" };
  if (!/^[a-zA-Z0-9_а-яёА-ЯЁіїєІЇЄ]+$/u.test(username))
    return { error: "Ім'я: лише літери, цифри та _" };
  if (username.toLowerCase() === "loveai") return { error: "Це ім'я зарезервовано" };

  const byUsername = await findUserBy("username", username);
  if (byUsername) return { error: "Це ім'я вже зайнято" };
  const byEmail = await findUserBy("email", email);
  if (byEmail) return { error: "Цей email вже зареєстровано" };

  const salt        = genToken(32);
  const hash        = hashPassword(password, salt);
  const verifyToken = genToken(32);

  const user = await createUser({
    username, email,
    password_hash: hash, salt,
    display_name:  username,
    verify_token:  verifyToken,
  });

  sendVerificationEmail(email, username, verifyToken).catch(() => {});

  return { ok: true, username: user.username, email: user.email };
}

/* ══════════════════════════════════════
   LOGIN — username OR email
══════════════════════════════════════ */
export async function loginUser({ usernameOrEmail, password } = {}) {
  usernameOrEmail = cleanAuthText(usernameOrEmail, 120);
  password = String(password || "").slice(0, 256);
  if (!usernameOrEmail || !password) return { error: "Заповніть усі поля" };

  const isEmail = usernameOrEmail.includes("@");
  const user    = await findUserBy(isEmail ? "email" : "username", usernameOrEmail);

  if (!user) return { error: "Користувача не знайдено" };
  if (hashPassword(password, user.salt) !== user.password_hash)
    return { error: "Невірний пароль" };

  await updateUser(user.id, { last_login: Date.now() });

  return { ok: true, userId: user.id, user: publicUser(user, { includeSettings: true }) };
}

/* ══════════════════════════════════════
   EMAIL VERIFICATION
══════════════════════════════════════ */
export async function verifyEmail(token) {
  token = cleanAuthText(token, 128);
  if (isDbAvailable()) {
    const u = await getOne(
      "UPDATE users SET email_verified=TRUE,verify_token=NULL WHERE verify_token=$1 RETURNING username",
      [token]
    );
    return u ? { ok: true, username: u.username } : { error: "Недійсний токен" };
  }
  const user = jsonStore.find("users", u => u.verify_token === token);
  if (!user) return { error: "Недійсний токен" };
  jsonStore.update("users", user.id, { email_verified: true, verify_token: null });
  return { ok: true, username: user.username };
}

/* ══════════════════════════════════════
   PASSWORD RESET
══════════════════════════════════════ */
export async function requestPasswordReset(email) {
  email = cleanAuthText(email, 120).toLowerCase();
  const user = await findUserBy("email", email);
  if (!user) return { ok: true };

  const token   = genToken(32);
  const expires = Date.now() + 3600000;
  await updateUser(user.id, { reset_token: token, reset_expires: expires });
  sendPasswordResetEmail(user.email, user.username, token).catch(() => {});
  return { ok: true };
}

export async function resetPassword(token, newPassword) {
  token = cleanAuthText(token, 128);
  newPassword = String(newPassword || "").slice(0, 256);
  if (!newPassword || newPassword.length < 6)
    return { error: "Пароль — мінімум 6 символів" };

  let user;
  if (isDbAvailable()) {
    user = await getOne(
      "SELECT * FROM users WHERE reset_token=$1 AND reset_expires>$2",
      [token, Date.now()]
    );
  } else {
    user = jsonStore.find("users", u => u.reset_token === token && u.reset_expires > Date.now());
  }
  if (!user) return { error: "Токен недійсний або прострочений" };

  const salt = genToken(32);
  await updateUser(user.id, {
    password_hash: hashPassword(newPassword, salt),
    salt,
    reset_token:   null,
    reset_expires: null,
  });
  return { ok: true };
}

/* ══════════════════════════════════════
   GET / UPDATE USER PROFILE
══════════════════════════════════════ */
export async function getUser(userId) {
  const u = await findUserById(userId);
  return publicUser(u, { includeSettings: true });
}

function cleanProfileText(value, max) {
  return String(value || "").replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanUploadUrl(value) {
  const url = String(value || "").trim();
  return /^\/uploads(?:\/[a-zA-Z0-9_-]+)*\/[a-zA-Z0-9_.-]+$/.test(url) ? url : "";
}

export async function updateProfile(userId, { displayName, avatarUrl, bio }) {
  const patch = {};
  if (displayName !== undefined) {
    const name = cleanProfileText(displayName, 80);
    if (!name) return { error: "Имя не должно быть пустым" };
    patch.display_name = name;
  }
  if (avatarUrl !== undefined) {
    const cleanUrl = cleanUploadUrl(avatarUrl);
    if (avatarUrl && !cleanUrl) return { error: "Некорректное фото профиля" };
    patch.avatar_url = cleanUrl;
  }
  if (bio !== undefined) patch.bio = cleanProfileText(bio, 255);
  if (!Object.keys(patch).length) return { ok: true };
  const u = await updateUser(userId, patch);
  return { ok: true, user: publicUser(u, { includeSettings: true }) };
}

export async function updatePrivacySettings(userId, settings = {}) {
  const patch = userPrivacyDbPatch(settings);
  const u = await updateUser(userId, patch);
  return {
    ok: true,
    settings: normalizeUserPrivacySettings(u),
    user: publicUser(u, { includeSettings: true }),
  };
}

export async function setUserStatus(userId, status) {
  if (!userId) return;
  const patch = { status };
  if (status === "offline") patch.last_seen = Date.now();
  await updateUser(userId, patch);
}

/* ══════════════════════════════════════
   SESSIONS — dual mode
══════════════════════════════════════ */
const SESSION_TTL = 30 * 24 * 3600 * 1000; // 30 days

export async function createSession(userId, username) {
  const token     = genToken(32);
  const tokenHash = hashSessionToken(token);
  const expiresAt = Date.now() + SESSION_TTL;

  if (isDbAvailable()) {
    await query(
      "INSERT INTO sessions(token,user_id,username,created_at,expires_at) VALUES($1,$2,$3,$4,$5)",
      [tokenHash, userId, username, Date.now(), expiresAt]
    );
  } else {
    jsonStore.set("sessions", tokenHash, { token: tokenHash, token_hash: tokenHash, user_id: userId, username, expires_at: expiresAt });
  }
  return token;
}

export async function getSession(token) {
  if (!token) return null;
  token = cleanAuthText(token, 128);
  if (!/^[a-f0-9]{64}$/i.test(token)) return null;
  const tokenHash = hashSessionToken(token);
  if (isDbAvailable()) {
    const session = await getOne("SELECT * FROM sessions WHERE token=$1 AND expires_at>$2", [tokenHash, Date.now()]);
    if (session) return session;
    return getOne("SELECT * FROM sessions WHERE token=$1 AND expires_at>$2", [token, Date.now()]);
  }
  const s = jsonStore.get("sessions", tokenHash) || jsonStore.get("sessions", token);
  if (!s || s.expires_at < Date.now()) {
    if (s) {
      jsonStore.delete("sessions", tokenHash);
      jsonStore.delete("sessions", token);
    }
    return null;
  }
  return s;
}

export async function deleteSession(token) {
  if (!token) return;
  token = cleanAuthText(token, 128);
  const tokenHash = /^[a-f0-9]{64}$/i.test(token) ? hashSessionToken(token) : "";
  if (isDbAvailable()) {
    await query("DELETE FROM sessions WHERE token=$1 OR token=$2", [tokenHash, token]);
  } else {
    if (tokenHash) jsonStore.delete("sessions", tokenHash);
    jsonStore.delete("sessions", token);
  }
}
