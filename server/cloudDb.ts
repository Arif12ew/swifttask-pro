import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import pg from 'pg';

const { Pool } = pg;

let pool: pg.Pool | null = null;
let syncTimer: NodeJS.Timeout | null = null;
let periodicTimer: NodeJS.Timeout | null = null;
let syncInFlight: Promise<void> = Promise.resolve();
let dirty = false;
let lastUploadedSha = '';
let activeDb: DatabaseSync | null = null;
let activeDbPath: string | null = null;

export function getCloudDatabaseUrl(): string | null {
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url) return null;
  if (!url.startsWith('postgres://') && !url.startsWith('postgresql://')) return null;
  return url;
}

export function isCloudDbConfigured(): boolean {
  return Boolean(getCloudDatabaseUrl());
}

function getPool(): pg.Pool | null {
  const url = getCloudDatabaseUrl();
  if (!url) return null;
  if (!pool) {
    const isLocal = url.includes('localhost') || url.includes('127.0.0.1');
    pool = new Pool({
      connectionString: url,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 3,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }
  return pool;
}

/**
 * Restores the latest persisted SQLite snapshot from PostgreSQL (Neon/Render/Supabase)
 * before opening node:sqlite on container boot or wake-up.
 */
export async function hydrateDatabaseFromCloud(dbPath: string): Promise<boolean> {
  if (dbPath === ':memory:') return false;
  const pgPool = getPool();
  if (!pgPool) return false;

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  try {
    await pgPool.query(`
      CREATE TABLE IF NOT EXISTS platform_db_snapshots (
        id TEXT PRIMARY KEY,
        db_bytes BYTEA NOT NULL,
        sha256 TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const result = await pgPool.query<{ db_bytes: Buffer; sha256: string }>(
      `SELECT db_bytes, sha256 FROM platform_db_snapshots WHERE id = 'primary' LIMIT 1`
    );

    if (result.rows.length === 0 || !result.rows[0].db_bytes?.length) {
      console.log('[CloudDB] No existing cloud snapshot found; initializing fresh workspace database.');
      return false;
    }

    const row = result.rows[0];
    for (const suffix of ['', '-wal', '-shm']) {
      const target = `${dbPath}${suffix}`;
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
      }
    }

    const tmpRestore = `${dbPath}.restore.tmp`;
    fs.writeFileSync(tmpRestore, row.db_bytes);
    fs.renameSync(tmpRestore, dbPath);
    lastUploadedSha = row.sha256;
    console.log(`[CloudDB] Restored workspace database from PostgreSQL (${row.db_bytes.length} bytes).`);
    return true;
  } catch (err) {
    console.error('[CloudDB] Failed to hydrate database from PostgreSQL:', err);
    return false;
  }
}

async function performUploadSnapshot(): Promise<void> {
  if (!activeDb || !activeDbPath || activeDbPath === ':memory:') return;
  const pgPool = getPool();
  if (!pgPool) return;

  const snapPath = path.join(path.dirname(activeDbPath), 'cloud-sync-snapshot.db');
  try {
    if (fs.existsSync(snapPath)) {
      fs.unlinkSync(snapPath);
    }
    const escaped = snapPath.replace(/'/g, "''");
    activeDb.exec(`VACUUM INTO '${escaped}'`);
    const bytes = fs.readFileSync(snapPath);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');

    if (sha256 === lastUploadedSha) {
      dirty = false;
      return;
    }

    await pgPool.query(
      `
        INSERT INTO platform_db_snapshots (id, db_bytes, sha256, updated_at)
        VALUES ('primary', $1, $2, NOW())
        ON CONFLICT (id) DO UPDATE SET
          db_bytes = EXCLUDED.db_bytes,
          sha256 = EXCLUDED.sha256,
          updated_at = NOW()
      `,
      [bytes, sha256]
    );

    lastUploadedSha = sha256;
    dirty = false;
  } catch (err) {
    console.error('[CloudDB] Snapshot sync failed:', err);
  } finally {
    if (fs.existsSync(snapPath)) {
      try {
        fs.unlinkSync(snapPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

export function scheduleCloudSync() {
  if (!activeDb || !activeDbPath || activeDbPath === ':memory:' || !isCloudDbConfigured()) return;
  dirty = true;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    syncInFlight = syncInFlight.then(() => performUploadSnapshot());
  }, 500);
}

export async function flushCloudSync(): Promise<void> {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
  if (!activeDb || !activeDbPath || activeDbPath === ':memory:' || !isCloudDbConfigured()) return;
  if (dirty) {
    syncInFlight = syncInFlight.then(() => performUploadSnapshot());
  }
  await syncInFlight;
}

export async function closeCloudPool(): Promise<void> {
  if (periodicTimer) {
    clearInterval(periodicTimer);
    periodicTimer = null;
  }
  await flushCloudSync();
  if (pool) {
    await pool.end().catch(() => undefined);
    pool = null;
  }
}

function isMutatingSql(sql: string): boolean {
  const trimmed = sql.trimStart().toLowerCase();
  if (trimmed.startsWith('vacuum')) return false;
  return (
    trimmed.startsWith('insert') ||
    trimmed.startsWith('update') ||
    trimmed.startsWith('delete') ||
    trimmed.startsWith('replace') ||
    trimmed.startsWith('create') ||
    trimmed.startsWith('alter') ||
    trimmed.startsWith('drop')
  );
}

/**
 * Wraps node:sqlite DatabaseSync transparently so every mutating statement queues
 * an atomic PostgreSQL snapshot sync without altering synchronous call sites.
 */
export function attachCloudPersistence(rawDb: DatabaseSync, dbPath: string): DatabaseSync {
  if (dbPath === ':memory:' || !isCloudDbConfigured()) {
    return rawDb;
  }

  activeDb = rawDb;
  activeDbPath = dbPath;

  if (!periodicTimer) {
    periodicTimer = setInterval(() => {
      if (dirty) {
        syncInFlight = syncInFlight.then(() => performUploadSnapshot());
      }
    }, 15_000);
    periodicTimer.unref?.();
  }

  return new Proxy(rawDb, {
    get(target, prop, receiver) {
      if (prop === 'exec') {
        return (sql: string) => {
          const result = target.exec(sql);
          if (isMutatingSql(sql)) {
            scheduleCloudSync();
          }
          return result;
        };
      }

      if (prop === 'prepare') {
        return (sql: string) => {
          const stmt = target.prepare(sql);
          if (!isMutatingSql(sql)) {
            return stmt;
          }
          return new Proxy(stmt, {
            get(sTarget, sProp, sReceiver) {
              if (sProp === 'run') {
                return (...args: unknown[]) => {
                  const res = (sTarget.run as (...a: unknown[]) => unknown)(...args);
                  scheduleCloudSync();
                  return res;
                };
              }
              const sVal = Reflect.get(sTarget, sProp, sReceiver);
              return typeof sVal === 'function' ? sVal.bind(sTarget) : sVal;
            },
          });
        };
      }

      const val = Reflect.get(target, prop, receiver);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  });
}
