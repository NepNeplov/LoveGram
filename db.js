/**
 * db.js — Universal database layer
 *
 * MODE 1 (Preferred): PostgreSQL
 *   Set DATABASE_URL or DB_HOST+DB_NAME+DB_USER+DB_PASSWORD in .env
 *
 * MODE 2 (Fallback): JSON files
 *   Used automatically when PostgreSQL is not available.
 *   Data stored in ./data/ directory.
 *   No configuration needed — works out of the box.
 */

import dotenv from "dotenv";
import fs     from "fs";
import path   from "path";
dotenv.config();

/* ── Detect if PG credentials are configured ── */
const hasPgConfig = !!(process.env.DATABASE_URL || process.env.DB_HOST);

let pgPool = null;
let usePostgres = false;

if (hasPgConfig) {
  try {
    const { default: pg } = await import("pg");
    pgPool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      host:     process.env.DB_HOST     || "localhost",
      port:     Number(process.env.DB_PORT) || 5432,
      database: process.env.DB_NAME     || "loveai",
      user:     process.env.DB_USER     || "postgres",
      password: process.env.DB_PASSWORD || "",
      ssl:      process.env.DB_SSL === "true" ? { rejectUnauthorized: false } : false,
      max:      5,
      connectionTimeoutMillis: 3000,
      idleTimeoutMillis: 10000,
    });

    /* Test connection immediately */
    const client = await pgPool.connect();
    await client.query("SELECT 1");
    client.release();
    usePostgres = true;
    console.log("✅  PostgreSQL підключено");
  } catch (e) {
    console.warn(`⚠️  PostgreSQL недоступний (${e.message})`);
    console.warn("   → Використовується JSON-файлове сховище");
    pgPool = null;
    usePostgres = false;
  }
} else {
  console.log("ℹ️  DATABASE_URL не задано → використовується JSON-файлове сховище");
}

/* ══════════════════════════════════════
   POSTGRES LAYER
══════════════════════════════════════ */
export async function query(sql, params) {
  if (!usePostgres) throw new Error("PostgreSQL недоступний");
  const client = await pgPool.connect();
  try   { return await client.query(sql, params); }
  finally { client.release(); }
}

export async function getOne(sql, params) {
  const r = await query(sql, params);
  return r.rows[0] || null;
}

export async function getMany(sql, params) {
  const r = await query(sql, params);
  return r.rows;
}

export function isDbAvailable() { return usePostgres; }

export async function testConnection() { return usePostgres; }

/* ══════════════════════════════════════
   JSON FILE STORAGE LAYER
   Simple key-value store per collection
══════════════════════════════════════ */
const DATA_DIR = process.env.DATA_DIR || "./data";
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function filePath(collection) {
  return path.join(DATA_DIR, `${collection}.json`);
}

function readJson(collection) {
  const p = filePath(collection);
  if (!fs.existsSync(p)) return {};
  try   { return JSON.parse(fs.readFileSync(p, "utf-8")); }
  catch { return {}; }
}

function writeJson(collection, data) {
  fs.writeFileSync(filePath(collection), JSON.stringify(data, null, 2), "utf-8");
}

/* Generic JSON store operations */
export const jsonStore = {
  get(collection, id) {
    return readJson(collection)[String(id)] || null;
  },
  getAll(collection) {
    return Object.values(readJson(collection));
  },
  find(collection, predicate) {
    return Object.values(readJson(collection)).find(predicate) || null;
  },
  filter(collection, predicate) {
    return Object.values(readJson(collection)).filter(predicate);
  },
  set(collection, id, value) {
    const store = readJson(collection);
    store[String(id)] = value;
    writeJson(collection, store);
    return value;
  },
  update(collection, id, patch) {
    const store = readJson(collection);
    const key   = String(id);
    if (!store[key]) return null;
    store[key] = { ...store[key], ...patch };
    writeJson(collection, store);
    return store[key];
  },
  delete(collection, id) {
    const store = readJson(collection);
    const existed = !!store[String(id)];
    delete store[String(id)];
    if (existed) writeJson(collection, store);
    return existed;
  },
  nextId(collection) {
    const store = readJson(collection);
    const ids   = Object.keys(store).map(Number).filter(n => !isNaN(n));
    return ids.length ? Math.max(...ids) + 1 : 1;
  },
};

export default { isDbAvailable, query, getOne, getMany, jsonStore };
