import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  generateToken,
  hashPassword,
  hashToken,
  verifyHmacSignature,
  verifyPassword,
  decryptSecret,
  encryptSecret,
} from './crypto.ts';
import { seedOwnerWorkspace } from './db.ts';
import { cache } from '../services/cache.ts';
import { realtimeHub } from '../services/realtime.ts';
import { browserWorkerManager, validateSafeExternalUrl } from '../services/browser-workers/workerManager.ts';
import {
  IncomingTaskSchema,
  ingestExternalTask,
  scheduleNextTaskWindowAfterCompletion,
} from '../services/task-engine/scheduler.ts';
import {
  approveAndSyncAccountToProvider,
  ensureProviderAccountLinks,
  maskApiKey,
  pullTasksFromProvider,
  testProviderConnection,
} from '../services/task-engine/providerSync.ts';
import {
  getEffectivePermission,
  PermissionPolicySchema,
  upsertPermissionPolicy,
} from '../services/permissionEngine.ts';
import {
  compileTrainingEventsToDraftSteps,
  containsUnsafeExecutableCode,
  createWorkflowVersionRecord,
  validateAdapterCompatibility,
  WorkflowPackageSchema,
  WorkflowStepSchema,
} from '../services/training-engine/compiler.ts';
import {
  listAssistantMemories,
  runAssistantReasoning,
  runTrainingTutorComprehension,
  saveAssistantMemory,
  testAiProviderConnection,
} from '../services/aiService.ts';
import {
  AI_PROVIDER_PRESETS,
  createAiPoolKey,
  getAiKeyPoolSnapshot,
  mapRawKeyToRecord,
  maskSecretApiKey,
  testSinglePoolKey,
  type RawAiKeyRow,
} from '../services/aiKeyPool.ts';
import { buildSourceArchiveBuffer } from './zipBuilder.ts';
import type {
  AccountRecord,
  DeliveryMode,
  PermissionRule,
  TaskProviderAnalytics,
} from '../packages/shared-types/index.ts';

interface AuthedRequest extends Request {
  user?: {
    id: string;
    email: string;
    name: string;
    role: string;
    avatar_url: string | null;
  };
}

// Simple sliding-window rate limiter per IP
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function rateLimit(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.ip || 'local'}:${req.baseUrl}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    if (bucket.count >= maxRequests) {
      return res.status(429).json({ error: 'Too many requests. Please slow down.' });
    }
    bucket.count += 1;
    next();
  };
}

function logAudit(
  db: DatabaseSync,
  ownerId: string | null,
  actor: string,
  action: string,
  resourceType: string,
  resourceId: string | null,
  ip: string | undefined,
  detail: Record<string, unknown> = {}
) {
  db.prepare(`
    INSERT INTO audit_logs (id, owner_id, actor, action, resource_type, resource_id, ip_address, detail_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `aud_${generateToken(8)}`,
    ownerId,
    actor,
    action,
    resourceType,
    resourceId,
    ip || 'unknown',
    JSON.stringify(detail)
  );
}

function getDateFilterRange(range: string, from?: string, to?: string): { startIso: string; endIso: string } {
  const now = new Date();
  const endIso = to ? new Date(to).toISOString() : now.toISOString();
  if (range === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return { startIso: start.toISOString(), endIso };
  }
  if (range === 'yesterday') {
    const start = new Date(now);
    start.setDate(start.getDate() - 1);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setHours(23, 59, 59, 999);
    return { startIso: start.toISOString(), endIso: end.toISOString() };
  }
  if (range === '7d') {
    return { startIso: new Date(now.getTime() - 7 * 86_400_000).toISOString(), endIso };
  }
  if (range === 'custom' && from) {
    return { startIso: new Date(from).toISOString(), endIso };
  }
  // default 30d
  return { startIso: new Date(now.getTime() - 30 * 86_400_000).toISOString(), endIso };
}

function buildAccountRecords(db: DatabaseSync, ownerId: string): AccountRecord[] {
  const rows = db
    .prepare(`
      SELECT a.*, d.mode as delivery_mode, d.custom_delay_minutes, d.is_paused, d.next_expected_at,
             COALESCE(s.isolation_partition, 'persist:' || a.id) as isolation_partition
      FROM accounts a
      LEFT JOIN task_delivery_settings d ON d.account_id = a.id
      LEFT JOIN account_sessions s ON s.account_id = a.id
      WHERE a.owner_id = ?
      ORDER BY a.account_number ASC
    `)
    .all(ownerId) as Array<{
    id: string;
    account_number: number;
    platform: string;
    username: string;
    display_name: string;
    profile_image: string | null;
    login_status: AccountRecord['login_status'];
    session_status: AccountRecord['session_status'];
    isolation_partition: string;
    last_activity_at: string | null;
    delivery_mode: DeliveryMode | null;
    custom_delay_minutes: number | null;
    is_paused: number | null;
    next_expected_at: string | null;
  }>;

  const statRows = db
    .prepare(`
      SELECT
        account_id,
        COUNT(*) as total,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
        SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected,
        SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) as skipped,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed,
        SUM(CASE WHEN status IN ('new', 'pending_approval', 'approved', 'ready', 'in_progress', 'waiting_for_next_task') THEN 1 ELSE 0 END) as pending,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN reward_amount ELSE 0 END), 0) as total_earnings,
        MAX(received_at) as last_received,
        MAX(completed_at) as last_completed
      FROM tasks
      WHERE owner_id = ?
      GROUP BY account_id
    `)
    .all(ownerId) as Array<{
    account_id: string;
    total: number;
    completed: number;
    rejected: number;
    skipped: number;
    failed: number;
    pending: number;
    total_earnings: number;
    last_received: string | null;
    last_completed: string | null;
  }>;

  const statsMap = new Map(statRows.map((s) => [s.account_id, s]));

  return rows.map((r) => {
    const s = statsMap.get(r.id);
    const total = s?.total || 0;
    const completed = s?.completed || 0;
    const rejected = s?.rejected || 0;
    const skipped = s?.skipped || 0;
    const failed = s?.failed || 0;
    const pending = s?.pending || 0;
    const totalEarnings = Number((s?.total_earnings || 0).toFixed(2));
    const finished = completed + rejected + failed;
    const completionRate = finished > 0 ? Math.round((completed / finished) * 100) : total > 0 ? Math.round((completed / total) * 100) : 0;
    const rejectionRate = finished > 0 ? Math.round((rejected / finished) * 100) : 0;

    return {
      id: r.id,
      account_number: r.account_number,
      platform: r.platform,
      username: r.username,
      display_name: r.display_name || `Account 0${r.account_number}`,
      profile_image: r.profile_image,
      login_status: r.login_status,
      session_status: r.session_status,
      isolation_partition: r.isolation_partition,
      last_activity_at: r.last_activity_at,
      delivery_mode: r.delivery_mode || 'immediately',
      custom_delay_minutes: r.custom_delay_minutes ?? 60,
      is_paused: r.is_paused === 1,
      next_expected_at: r.next_expected_at,
      stats: {
        total,
        completed,
        rejected,
        skipped,
        failed,
        pending,
        total_earnings: totalEarnings,
        completion_rate: completionRate,
        rejection_rate: rejectionRate,
        last_task_received: s?.last_received || null,
        last_task_completed: s?.last_completed || null,
      },
    };
  });
}

export function createApiRouter(db: DatabaseSync) {
  const router = express.Router();

  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const tokenHash = hashToken(token);
    const row = db
      .prepare(`
        SELECT u.id, u.email, u.name, u.role, u.avatar_url
        FROM user_sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND datetime(s.expires_at) > datetime('now')
      `)
      .get(tokenHash) as AuthedRequest['user'] | undefined;

    if (!row) {
      return res.status(401).json({ error: 'Session invalid or expired' });
    }
    req.user = row;
    next();
  };

  // --- AUTH ROUTES ---
  router.get('/auth/status', (_req, res) => {
    const countRow = db.prepare(`SELECT COUNT(*) as cnt FROM users`).get() as { cnt: number };
    const hasEnvPasscode = Boolean(process.env.ADMIN_PASSCODE?.trim());
    res.json({
      needsSetup: countRow.cnt === 0 && !hasEnvPasscode,
      hasEnvPasscode,
    });
  });

  router.post('/auth/setup', rateLimit(20, 60_000), (req, res) => {
    const hasEnvPasscode = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const countRow = db.prepare(`SELECT COUNT(*) as cnt FROM users`).get() as { cnt: number };
    if (countRow.cnt > 0 || hasEnvPasscode) {
      return res.status(403).json({ error: 'Admin account already configured' });
    }

    const schema = z.object({
      name: z.string().min(2).max(80),
      email: z.string().email().max(120),
      password: z.string().min(6).max(128),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Valid name, email, and password (6+ chars) required' });
    }

    const userId = `user_${generateToken(8)}`;
    const passHash = hashPassword(parsed.data.password);
    db.prepare(`
      INSERT INTO users (id, email, name, password_hash, role, avatar_url)
      VALUES (?, ?, ?, ?, 'owner', '/src/assets/images/owner_avatar_1797427782928.jpg')
    `).run(userId, parsed.data.email.toLowerCase(), parsed.data.name, passHash);

    seedOwnerWorkspace(db, userId);

    const rawToken = generateToken(32);
    const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
    db.prepare(`INSERT INTO user_sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`).run(
      `us_${generateToken(8)}`,
      userId,
      hashToken(rawToken),
      expiresAt
    );

    logAudit(db, userId, parsed.data.email, 'owner_setup', 'user', userId, req.ip);

    res.status(201).json({
      token: rawToken,
      user: {
        id: userId,
        email: parsed.data.email.toLowerCase(),
        name: parsed.data.name,
        role: 'owner',
        avatar_url: '/src/assets/images/owner_avatar_1797427782928.jpg',
      },
    });
  });

  router.post('/auth/login', rateLimit(30, 60_000), (req, res) => {
    const schema = z.object({
      email: z.string().email().optional(),
      password: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Credentials required' });
    }

    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    let userRow: { id: string; email: string; name: string; password_hash: string; role: string; avatar_url: string | null } | undefined;

    if (envPasscode && parsed.data.password === envPasscode) {
      userRow = db.prepare(`SELECT * FROM users ORDER BY created_at ASC LIMIT 1`).get() as typeof userRow;
      if (!userRow) {
        const userId = `user_${generateToken(8)}`;
        const email = parsed.data.email?.toLowerCase() || 'owner@automation.local';
        db.prepare(`
          INSERT INTO users (id, email, name, password_hash, role, avatar_url)
          VALUES (?, ?, 'Platform Owner', ?, 'owner', '/src/assets/images/owner_avatar_1797427782928.jpg')
        `).run(userId, email, hashPassword(envPasscode));
        seedOwnerWorkspace(db, userId);
        userRow = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as typeof userRow;
      }
    } else {
      if (parsed.data.email) {
        userRow = db
          .prepare(`SELECT * FROM users WHERE email = ?`)
          .get(parsed.data.email.toLowerCase()) as typeof userRow;
      } else {
        userRow = db.prepare(`SELECT * FROM users ORDER BY created_at ASC LIMIT 1`).get() as typeof userRow;
      }
      if (!userRow || !verifyPassword(parsed.data.password, userRow.password_hash)) {
        logAudit(db, null, parsed.data.email || 'unknown', 'login_failed', 'auth', null, req.ip);
        return res.status(401).json({ error: 'Invalid email or password' });
      }
    }

    const rawToken = generateToken(32);
    const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
    db.prepare(`INSERT INTO user_sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`).run(
      `us_${generateToken(8)}`,
      userRow!.id,
      hashToken(rawToken),
      expiresAt
    );

    logAudit(db, userRow!.id, userRow!.email, 'login_success', 'user', userRow!.id, req.ip);

    res.json({
      token: rawToken,
      user: {
        id: userRow!.id,
        email: userRow!.email,
        name: userRow!.name,
        role: userRow!.role,
        avatar_url: userRow!.avatar_url,
      },
    });
  });

  router.post('/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    const token = req.headers.authorization!.slice(7).trim();
    db.prepare(`DELETE FROM user_sessions WHERE token_hash = ?`).run(hashToken(token));
    logAudit(db, req.user!.id, req.user!.email, 'logout', 'user', req.user!.id, req.ip);
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  // --- DASHBOARD ---
  router.get('/dashboard', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const range = String(req.query.range || '30d');
    const from = req.query.from ? String(req.query.from) : undefined;
    const to = req.query.to ? String(req.query.to) : undefined;
    const cacheKey = `dashboard:${ownerId}:${range}:${from || ''}:${to || ''}`;

    const cached = cache.get(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    const { startIso, endIso } = getDateFilterRange(range, from, to);

    const accountStats = db
      .prepare(`
        SELECT
          COUNT(*) as totalAccounts,
          SUM(CASE WHEN session_status = 'active' THEN 1 ELSE 0 END) as activeAccounts
        FROM accounts WHERE owner_id = ?
      `)
      .get(ownerId) as { totalAccounts: number; activeAccounts: number };

    const taskTotals = db
      .prepare(`
        SELECT
          COUNT(*) as totalTasks,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completedTasks,
          SUM(CASE WHEN status IN ('new', 'pending_approval', 'approved', 'ready', 'in_progress', 'waiting_for_next_task') THEN 1 ELSE 0 END) as pendingTasks,
          SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejectedTasks,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failedTasks,
          SUM(CASE WHEN status = 'pending_approval' THEN 1 ELSE 0 END) as awaitingApproval
        FROM tasks
        WHERE owner_id = ? AND datetime(received_at) >= datetime(?) AND datetime(received_at) <= datetime(?)
      `)
      .get(ownerId, startIso, endIso) as {
      totalTasks: number;
      completedTasks: number;
      pendingTasks: number;
      rejectedTasks: number;
      failedTasks: number;
      awaitingApproval: number;
    };

    const timelineRows = db
      .prepare(`
        SELECT
          substr(received_at, 1, 10) as day,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
          SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed
        FROM tasks
        WHERE owner_id = ? AND datetime(received_at) >= datetime(?) AND datetime(received_at) <= datetime(?)
        GROUP BY substr(received_at, 1, 10)
        ORDER BY day ASC
      `)
      .all(ownerId, startIso, endIso) as Array<{ day: string; completed: number; rejected: number; failed: number }>;

    const accounts = buildAccountRecords(db, ownerId);
    const payload = {
      totals: {
        totalAccounts: accountStats.totalAccounts || 0,
        activeAccounts: accountStats.activeAccounts || 0,
        totalTasks: taskTotals.totalTasks || 0,
        completedTasks: taskTotals.completedTasks || 0,
        pendingTasks: taskTotals.pendingTasks || 0,
        rejectedTasks: taskTotals.rejectedTasks || 0,
        failedTasks: taskTotals.failedTasks || 0,
        awaitingApproval: taskTotals.awaitingApproval || 0,
      },
      timeline: timelineRows.map((r) => ({
        date: r.day,
        label: new Date(`${r.day}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }),
        completed: r.completed,
        rejected: r.rejected,
        failed: r.failed,
      })),
      accounts,
      androidConnected: realtimeHub.isAndroidOnline(ownerId),
    };

    cache.set(cacheKey, payload, 5_000);
    res.json(payload);
  });

  // --- ACCOUNT CENTER ---
  router.get('/accounts', requireAuth, (req: AuthedRequest, res) => {
    const accounts = buildAccountRecords(db, req.user!.id);
    res.json({ accounts });
  });

  router.post('/accounts', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      platform: z.string().min(2).max(40),
      username: z.string().min(2).max(80),
      display_name: z.string().min(2).max(80).optional(),
      delivery_mode: z
        .enum(['immediately', '1_day', '2_days', '3_days', 'custom', 'external_controlled', 'paused'])
        .optional()
        .default('immediately'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Valid platform and username are required' });
    }

    const ownerId = req.user!.id;
    const maxNum = db
      .prepare(`SELECT COALESCE(MAX(account_number), 0) as maxNum FROM accounts WHERE owner_id = ?`)
      .get(ownerId) as { maxNum: number };
    const nextNum = (maxNum?.maxNum || 0) + 1;
    const accId = `account_${String(nextNum).padStart(2, '0')}_${generateToken(3)}`;
    const normalizedUsername = parsed.data.username.startsWith('@')
      ? parsed.data.username
      : `@${parsed.data.username}`;
    const displayName = parsed.data.display_name || `Account ${String(nextNum).padStart(2, '0')}`;
    const nowIso = new Date().toISOString();

    try {
      db.prepare(`
        INSERT INTO accounts (id, owner_id, account_number, platform, username, display_name, login_status, session_status, last_activity_at)
        VALUES (?, ?, ?, ?, ?, ?, 'logged_out', 'idle', ?)
      `).run(accId, ownerId, nextNum, parsed.data.platform.toLowerCase(), normalizedUsername, displayName, nowIso);
    } catch {
      return res.status(409).json({ error: 'An account with this platform and username already exists' });
    }

    const partition = `persist:${accId}`;
    db.prepare(`
      INSERT INTO account_sessions (id, account_id, isolation_partition, encrypted_storage_vault, last_verified_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      `sess_${accId}`,
      accId,
      partition,
      encryptSecret(JSON.stringify({ partition, cookies: [], localStorage: {}, createdAt: nowIso })),
      nowIso
    );

    const defaultUrl = `https://workspace.internal/${parsed.data.platform.toLowerCase()}/${normalizedUsername.replace('@', '')}`;
    db.prepare(`
      INSERT INTO browser_contexts (id, account_id, worker_status, current_url, page_title, navigation_history_json, last_heartbeat_at)
      VALUES (?, ?, 'idle', ?, ?, ?, ?)
    `).run(
      `ctx_${accId}`,
      accId,
      defaultUrl,
      `${displayName} Workspace`,
      JSON.stringify([{ url: defaultUrl, title: `${displayName} Workspace`, timestamp: nowIso }]),
      nowIso
    );

    db.prepare(`
      INSERT INTO task_delivery_settings (account_id, mode, custom_delay_minutes, is_paused)
      VALUES (?, ?, 60, ?)
    `).run(accId, parsed.data.delivery_mode, parsed.data.delivery_mode === 'paused' ? 1 : 0);

    ensureProviderAccountLinks(db, ownerId);

    cache.invalidatePrefix(`dashboard:${ownerId}`);
    logAudit(db, ownerId, req.user!.email, 'account_created', 'account', accId, req.ip, {
      platform: parsed.data.platform,
      username: normalizedUsername,
    });
    realtimeHub.broadcastToUser(ownerId, 'account:created', { accountId: accId });

    const accounts = buildAccountRecords(db, ownerId);
    res.status(201).json({ account: accounts.find((a) => a.id === accId) });
  });

  router.delete('/accounts/:id', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const accId = String(req.params.id);
    const result = db.prepare(`DELETE FROM accounts WHERE id = ? AND owner_id = ?`).run(accId, ownerId);
    if (result.changes === 0) {
      return res.status(404).json({ error: 'Account not found' });
    }
    cache.invalidatePrefix(`dashboard:${ownerId}`);
    logAudit(db, ownerId, req.user!.email, 'account_removed', 'account', accId, req.ip);
    res.json({ ok: true });
  });

  router.post('/accounts/:id/session', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({ action: z.enum(['login', 'logout', 'reconnect']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid session action' });

    const ownerId = req.user!.id;
    const accId = String(req.params.id);
    if (parsed.data.action === 'logout') {
      const check = getEffectivePermission(db, ownerId, 'account_logout', accId);
      if (check.blocked) {
        return res.status(403).json({ error: 'Account logout is blocked by permission policy', check });
      }
    }

    try {
      browserWorkerManager.updateAccountSessionState(db, ownerId, accId, parsed.data.action);
      cache.invalidatePrefix(`dashboard:${ownerId}`);
      logAudit(db, ownerId, req.user!.email, `session_${parsed.data.action}`, 'account', accId, req.ip);
      const sessionMeta = browserWorkerManager.getIsolatedSessionMetadata(db, ownerId, accId);
      res.json({ ok: true, session: sessionMeta });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Account not found' });
    }
  });

  router.get('/accounts/:id/history', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const accId = String(req.params.id);
    const acc = db.prepare(`SELECT id FROM accounts WHERE id = ? AND owner_id = ?`).get(accId, ownerId);
    if (!acc) return res.status(404).json({ error: 'Account not found' });

    const events = db
      .prepare(`
        SELECT te.*, t.title as task_title
        FROM task_events te
        LEFT JOIN tasks t ON t.id = te.task_id
        WHERE te.account_id = ?
        ORDER BY te.created_at DESC
        LIMIT 100
      `)
      .all(accId);

    res.json({ events });
  });

  router.put('/accounts/:id/delivery', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      mode: z.enum(['immediately', '1_day', '2_days', '3_days', 'custom', 'external_controlled', 'paused']),
      custom_delay_minutes: z.number().int().min(1).max(43200).optional().default(60),
      is_paused: z.boolean().optional(),
      external_schedule_note: z.string().max(400).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid delivery settings' });

    const ownerId = req.user!.id;
    const accId = String(req.params.id);
    const acc = db.prepare(`SELECT id FROM accounts WHERE id = ? AND owner_id = ?`).get(accId, ownerId);
    if (!acc) return res.status(404).json({ error: 'Account not found' });

    const isPaused = parsed.data.is_paused ?? parsed.data.mode === 'paused';
    db.prepare(`
      UPDATE task_delivery_settings
      SET mode = ?, custom_delay_minutes = ?, is_paused = ?, external_schedule_note = COALESCE(?, external_schedule_note), updated_at = datetime('now')
      WHERE account_id = ?
    `).run(parsed.data.mode, parsed.data.custom_delay_minutes, isPaused ? 1 : 0, parsed.data.external_schedule_note ?? null, accId);

    cache.invalidatePrefix(`dashboard:${ownerId}`);
    logAudit(db, ownerId, req.user!.email, 'delivery_policy_updated', 'account', accId, req.ip, parsed.data);
    res.json({ ok: true });
  });

  // --- ISOLATED EMBEDDED BROWSER WORKSPACE ---
  router.get('/browser/:accountId', requireAuth, async (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const accountId = String(req.params.accountId);
    const acc = db.prepare(`SELECT id FROM accounts WHERE id = ? AND owner_id = ?`).get(accountId, ownerId);
    if (!acc) return res.status(404).json({ error: 'Account not found' });

    const snapshot = await browserWorkerManager.getSnapshot(db, accountId);
    const sessionMeta = browserWorkerManager.getIsolatedSessionMetadata(db, ownerId, accountId);
    res.json({ snapshot, session: sessionMeta });
  });

  router.post('/browser/:accountId/navigate', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({ url: z.string().min(1).max(2048) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Valid URL is required' });

    const ownerId = req.user!.id;
    const accountId = String(req.params.accountId);

    const permCheck = getEffectivePermission(db, ownerId, 'navigation', accountId);
    if (permCheck.blocked) {
      return res.status(403).json({ error: 'Navigation is blocked by permission policy', permCheck });
    }

    try {
      const snapshot = await browserWorkerManager.navigate(db, ownerId, accountId, parsed.data.url);
      logAudit(db, ownerId, req.user!.email, 'workspace_navigate', 'browser_context', accountId, req.ip, {
        url: parsed.data.url,
        embedMode: snapshot.embed_mode,
      });
      res.json({ snapshot });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Navigation failed' });
    }
  });

  router.get('/browser/:accountId/isolation-check', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const accountId = String(req.params.accountId);
    const session = browserWorkerManager.getIsolatedSessionMetadata(db, ownerId, accountId);
    if (!session) return res.status(404).json({ error: 'Account session not found' });

    const others = db
      .prepare(`SELECT s.account_id, s.isolation_partition FROM account_sessions s JOIN accounts a ON a.id = s.account_id WHERE a.owner_id = ? AND s.account_id != ?`)
      .all(ownerId, accountId) as Array<{ account_id: string; isolation_partition: string }>;

    const allUniquePartitions = others.every((o) => o.isolation_partition !== session.isolationPartition);
    res.json({
      accountId,
      isolationPartition: session.isolationPartition,
      strictlyIsolatedFromCount: others.length,
      partitionCollisionDetected: !allUniquePartitions,
      sessionEncrypted: true,
    });
  });

  // --- TASK CENTER (SERVER-SIDE PAGINATION) ---
  router.get('/tasks', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25)));
    const offset = (page - 1) * limit;
    const status = String(req.query.status || 'all');
    const accountId = String(req.query.accountId || 'all');
    const search = String(req.query.search || '').trim();
    const from = req.query.from ? String(req.query.from) : null;
    const to = req.query.to ? String(req.query.to) : null;

    const conditions = ['t.owner_id = ?'];
    const params: (string | number)[] = [ownerId];

    if (status !== 'all') {
      if (status === 'pending') {
        conditions.push(`t.status IN ('new', 'pending_approval', 'approved', 'ready', 'waiting_for_next_task')`);
      } else {
        conditions.push('t.status = ?');
        params.push(status);
      }
    }
    if (accountId !== 'all') {
      conditions.push('t.account_id = ?');
      params.push(accountId);
    }
    if (search) {
      conditions.push('(t.title LIKE ? OR t.description LIKE ? OR a.username LIKE ? OR t.id LIKE ?)');
      const pat = `%${search}%`;
      params.push(pat, pat, pat, pat);
    }
    if (from) {
      conditions.push('datetime(t.received_at) >= datetime(?)');
      params.push(from);
    }
    if (to) {
      conditions.push('datetime(t.received_at) <= datetime(?)');
      params.push(to);
    }

    const whereClause = conditions.join(' AND ');
    const countRow = db
      .prepare(`SELECT COUNT(*) as total FROM tasks t JOIN accounts a ON a.id = t.account_id WHERE ${whereClause}`)
      .get(...params) as { total: number };

    const items = db
      .prepare(`
        SELECT t.*, a.account_number, a.username, p.name as provider_name,
               COALESCE(s.isolation_partition, 'persist:' || t.account_id) as isolation_partition
        FROM tasks t
        JOIN accounts a ON a.id = t.account_id
        LEFT JOIN task_providers p ON p.id = t.provider_id
        LEFT JOIN account_sessions s ON s.account_id = t.account_id
        WHERE ${whereClause}
        ORDER BY t.received_at DESC
        LIMIT ? OFFSET ?
      `)
      .all(...params, limit, offset);

    res.json({
      tasks: items,
      pagination: {
        page,
        limit,
        total: countRow.total,
        totalPages: Math.max(1, Math.ceil(countRow.total / limit)),
      },
    });
  });

  router.get('/tasks/:id', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const taskId = String(req.params.id);
    const task = db
      .prepare(`
        SELECT t.*, a.account_number, a.username, a.login_status, a.session_status, p.name as provider_name,
               COALESCE(s.isolation_partition, 'persist:' || t.account_id) as isolation_partition
        FROM tasks t
        JOIN accounts a ON a.id = t.account_id
        LEFT JOIN task_providers p ON p.id = t.provider_id
        LEFT JOIN account_sessions s ON s.account_id = t.account_id
        WHERE t.id = ? AND t.owner_id = ?
      `)
      .get(taskId, ownerId);
    if (!task) return res.status(404).json({ error: 'Task not found' });

    const events = db.prepare(`SELECT * FROM task_events WHERE task_id = ? ORDER BY created_at DESC`).all(taskId);
    const approvals = db.prepare(`SELECT * FROM task_approvals WHERE task_id = ? ORDER BY decided_at DESC`).all(taskId);
    res.json({ task, events, approvals });
  });

  router.post('/tasks/:id/approve', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const taskId = String(req.params.id);
    const task = db.prepare(`SELECT * FROM tasks WHERE id = ? AND owner_id = ?`).get(taskId, ownerId) as
      | { id: string; account_id: string; platform: string; target_url: string; title: string }
      | undefined;
    if (!task) return res.status(404).json({ error: 'Task not found' });

    const permCheck = getEffectivePermission(db, ownerId, 'navigation', task.account_id);
    if (permCheck.blocked) {
      return res.status(403).json({ error: 'Action blocked by Permission Center or Emergency Stop', permCheck });
    }

    db.prepare(`
      UPDATE tasks SET status = 'approved', approval_status = 'approved', updated_at = datetime('now')
      WHERE id = ? AND owner_id = ?
    `).run(taskId, ownerId);

    db.prepare(`
      INSERT INTO task_approvals (id, task_id, decision, reviewer_id, note, permissions_snapshot_json)
      VALUES (?, ?, 'approved', ?, ?, ?)
    `).run(`app_${generateToken(8)}`, taskId, ownerId, String(req.body?.note || 'Approved by owner'), JSON.stringify(permCheck));

    db.prepare(`
      INSERT INTO task_events (id, task_id, account_id, event_type, actor, detail)
      VALUES (?, ?, ?, 'approved', ?, 'Owner approved task for workspace execution')
    `).run(`evt_${generateToken(8)}`, taskId, task.account_id, req.user!.email);

    cache.invalidatePrefix(`dashboard:${ownerId}`);
    realtimeHub.broadcastToUser(ownerId, 'task:updated', { id: taskId, status: 'approved' });

    const conn = db.prepare(`SELECT auto_relay_to_apk FROM connector_configs WHERE owner_id = ?`).get(ownerId) as
      | { auto_relay_to_apk: number }
      | undefined;
    if (!conn || conn.auto_relay_to_apk === 1) {
      db.prepare(`UPDATE connector_configs SET last_relay_at = datetime('now') WHERE owner_id = ?`).run(ownerId);
      realtimeHub.broadcastToUser(ownerId, 'connector:dispatch_task', {
        taskId,
        accountId: task.account_id,
        isolation_partition: `persist:${task.account_id}`,
        platform: task.platform,
        target_url: task.target_url,
        title: task.title,
      });
    }

    res.json({ ok: true, status: 'approved' });
  });

  router.post('/tasks/:id/reject', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const taskId = String(req.params.id);
    const reason = String(req.body?.reason || 'Rejected by owner');
    const task = db.prepare(`SELECT * FROM tasks WHERE id = ? AND owner_id = ?`).get(taskId, ownerId) as
      | { id: string; account_id: string }
      | undefined;
    if (!task) return res.status(404).json({ error: 'Task not found' });

    db.prepare(`
      UPDATE tasks SET status = 'rejected', approval_status = 'rejected', failure_reason = ?, updated_at = datetime('now')
      WHERE id = ? AND owner_id = ?
    `).run(reason, taskId, ownerId);

    db.prepare(`
      INSERT INTO task_approvals (id, task_id, decision, reviewer_id, note, permissions_snapshot_json)
      VALUES (?, ?, 'rejected', ?, ?, '{}')
    `).run(`app_${generateToken(8)}`, taskId, ownerId, reason);

    db.prepare(`
      INSERT INTO task_events (id, task_id, account_id, event_type, actor, detail)
      VALUES (?, ?, ?, 'rejected', ?, ?)
    `).run(`evt_${generateToken(8)}`, taskId, task.account_id, req.user!.email, reason);

    cache.invalidatePrefix(`dashboard:${ownerId}`);
    realtimeHub.broadcastToUser(ownerId, 'task:updated', { id: taskId, status: 'rejected' });
    res.json({ ok: true, status: 'rejected' });
  });

  router.post('/tasks/:id/start', requireAuth, async (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const taskId = String(req.params.id);
    const task = db.prepare(`SELECT * FROM tasks WHERE id = ? AND owner_id = ?`).get(taskId, ownerId) as
      | { id: string; account_id: string; target_url: string; approval_status: string }
      | undefined;
    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.approval_status !== 'approved') {
      return res.status(400).json({ error: 'Task must be approved before starting' });
    }

    const permCheck = getEffectivePermission(db, ownerId, 'navigation', task.account_id);
    if (permCheck.blocked) {
      return res.status(403).json({ error: 'Blocked by permission policy', permCheck });
    }

    db.prepare(`UPDATE tasks SET status = 'in_progress', updated_at = datetime('now') WHERE id = ?`).run(taskId);
    db.prepare(`
      INSERT INTO task_events (id, task_id, account_id, event_type, actor, detail)
      VALUES (?, ?, ?, 'started', ?, ?)
    `).run(`evt_${generateToken(8)}`, taskId, task.account_id, req.user!.email, `Opened ${task.target_url} in isolated workspace`);

    let snapshot = null;
    try {
      snapshot = await browserWorkerManager.navigate(db, ownerId, task.account_id, task.target_url);
    } catch {
      // Non-fatal: workspace URL flagged safely
    }

    cache.invalidatePrefix(`dashboard:${ownerId}`);
    realtimeHub.broadcastToUser(ownerId, 'task:updated', { id: taskId, status: 'in_progress' });
    res.json({ ok: true, status: 'in_progress', snapshot });
  });

  router.post('/tasks/:id/complete', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      confirmed: z.literal(true),
      verification_note: z.string().min(2).max(500).optional().default('Verified manually by owner'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Explicit completion confirmation (confirmed: true) is required' });
    }

    const ownerId = req.user!.id;
    const taskId = String(req.params.id);
    const task = db.prepare(`SELECT * FROM tasks WHERE id = ? AND owner_id = ?`).get(taskId, ownerId) as
      | { id: string; account_id: string; provider_id: string | null; title: string; approval_status: string }
      | undefined;
    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.approval_status === 'rejected') {
      return res.status(400).json({ error: 'Cannot complete a rejected task' });
    }

    const nowIso = new Date().toISOString();
    db.prepare(`
      UPDATE tasks SET status = 'completed', approval_status = 'approved', completed_at = ?, updated_at = datetime('now')
      WHERE id = ? AND owner_id = ?
    `).run(nowIso, taskId, ownerId);

    db.prepare(`
      INSERT INTO task_events (id, task_id, account_id, event_type, actor, detail)
      VALUES (?, ?, ?, 'completed', ?, ?)
    `).run(`evt_${generateToken(8)}`, taskId, task.account_id, req.user!.email, parsed.data.verification_note);

    const scheduleInfo = scheduleNextTaskWindowAfterCompletion(db, ownerId, task.account_id, taskId);

    db.prepare(`
      INSERT INTO notifications (id, user_id, type, title, message, related_entity_type, related_entity_id)
      VALUES (?, ?, 'task_completed', 'Task completed', ?, 'task', ?)
    `).run(
      `notif_${generateToken(6)}`,
      ownerId,
      `"${task.title}" completed. Delivery policy: ${scheduleInfo.mode}.`,
      taskId
    );

    let autoFetchedTasks = 0;
    if (task.provider_id && scheduleInfo.mode === 'immediately') {
      const prov = db
        .prepare(`SELECT id, auto_fetch_next, enabled FROM task_providers WHERE id = ? AND owner_id = ?`)
        .get(task.provider_id, ownerId) as { id: string; auto_fetch_next: number; enabled: number } | undefined;
      if (prov && prov.auto_fetch_next === 1 && prov.enabled === 1) {
        try {
          const pullRes = await pullTasksFromProvider(db, ownerId, prov.id, { accountId: task.account_id });
          autoFetchedTasks = pullRes.pulled;
        } catch {
          // Non-fatal: completion stays committed even if upstream provider is temporarily unreachable
        }
      }
    }

    cache.invalidatePrefix(`dashboard:${ownerId}`);
    logAudit(db, ownerId, req.user!.email, 'task_completed', 'task', taskId, req.ip, {
      ...scheduleInfo,
      autoFetchedTasks,
    });
    realtimeHub.broadcastToUser(ownerId, 'task:updated', {
      id: taskId,
      status: 'completed',
      scheduleInfo,
      autoFetchedTasks,
    });

    res.json({ ok: true, status: 'completed', scheduleInfo, autoFetchedTasks });
  });

  router.post('/tasks/:id/skip', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      reason: z.string().max(400).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    const reason = parsed.success && parsed.data.reason ? parsed.data.reason : 'Skipped by operator';

    const ownerId = req.user!.id;
    const taskId = String(req.params.id);
    const task = db.prepare(`SELECT * FROM tasks WHERE id = ? AND owner_id = ?`).get(taskId, ownerId) as
      | { id: string; account_id: string; provider_id: string | null; title: string; status: string }
      | undefined;
    if (!task) return res.status(404).json({ error: 'Task not found' });
    if (task.status === 'completed') {
      return res.status(400).json({ error: 'Cannot skip an already completed task' });
    }

    db.prepare(`
      UPDATE tasks SET status = 'skipped', approval_status = 'rejected', failure_reason = ?, updated_at = datetime('now')
      WHERE id = ? AND owner_id = ?
    `).run(reason, taskId, ownerId);

    db.prepare(`
      INSERT INTO task_events (id, task_id, account_id, event_type, actor, detail)
      VALUES (?, ?, ?, 'skipped', ?, ?)
    `).run(`evt_${generateToken(8)}`, taskId, task.account_id, req.user!.email, reason);

    let autoFetchedTasks = 0;
    if (task.provider_id) {
      const prov = db
        .prepare(`SELECT id, auto_fetch_next, enabled FROM task_providers WHERE id = ? AND owner_id = ?`)
        .get(task.provider_id, ownerId) as { id: string; auto_fetch_next: number; enabled: number } | undefined;
      if (prov && prov.auto_fetch_next === 1 && prov.enabled === 1) {
        try {
          const pullRes = await pullTasksFromProvider(db, ownerId, prov.id, { accountId: task.account_id });
          autoFetchedTasks = pullRes.pulled;
        } catch {
          // Non-fatal if external provider rejects or times out
        }
      }
    }

    cache.invalidatePrefix(`dashboard:${ownerId}`);
    logAudit(db, ownerId, req.user!.email, 'task_skipped', 'task', taskId, req.ip, {
      reason,
      autoFetchedTasks,
    });
    realtimeHub.broadcastToUser(ownerId, 'task:updated', { id: taskId, status: 'skipped', autoFetchedTasks });

    res.json({ ok: true, status: 'skipped', autoFetchedTasks });
  });

  router.post('/tasks/:id/fail', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const taskId = String(req.params.id);
    const reason = String(req.body?.reason || 'Reported failure during execution');
    const task = db.prepare(`SELECT * FROM tasks WHERE id = ? AND owner_id = ?`).get(taskId, ownerId) as
      | { id: string; account_id: string; title: string }
      | undefined;
    if (!task) return res.status(404).json({ error: 'Task not found' });

    db.prepare(`UPDATE tasks SET status = 'failed', failure_reason = ?, updated_at = datetime('now') WHERE id = ?`).run(
      reason,
      taskId
    );
    db.prepare(`
      INSERT INTO task_events (id, task_id, account_id, event_type, actor, detail)
      VALUES (?, ?, ?, 'failed', ?, ?)
    `).run(`evt_${generateToken(8)}`, taskId, task.account_id, req.user!.email, reason);

    db.prepare(`
      INSERT INTO notifications (id, user_id, type, title, message, related_entity_type, related_entity_id)
      VALUES (?, ?, 'task_failed', 'Task reported failed', ?, 'task', ?)
    `).run(`notif_${generateToken(6)}`, ownerId, `"${task.title}": ${reason}`, taskId);

    cache.invalidatePrefix(`dashboard:${ownerId}`);
    realtimeHub.broadcastToUser(ownerId, 'task:updated', { id: taskId, status: 'failed' });
    res.json({ ok: true, status: 'failed' });
  });

  // --- EXTERNAL TASK INTEGRATION & WEBHOOKS ---
  router.get('/integrations', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const integrations = db
      .prepare(`SELECT id, provider_name, api_key_prefix, callback_url, enabled, created_at, updated_at FROM external_integrations WHERE owner_id = ?`)
      .all(ownerId);
    const logs = db
      .prepare(`SELECT id, external_task_id, signature_valid, status, error_message, received_at FROM external_webhooks ORDER BY received_at DESC LIMIT 30`)
      .all();
    res.json({ integrations, logs });
  });

  router.post('/integrations/rotate-secret', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const newApiKey = `aap_${generateToken(16)}`;
    const newSecret = generateToken(24);
    db.prepare(`
      UPDATE external_integrations
      SET api_key_hash = ?, api_key_prefix = ?, webhook_secret_encrypted = ?, updated_at = datetime('now')
      WHERE owner_id = ?
    `).run(hashToken(newApiKey), newApiKey.slice(0, 10), encryptSecret(newSecret), ownerId);

    logAudit(db, ownerId, req.user!.email, 'integration_secret_rotated', 'integration', ownerId, req.ip);
    // Return newly rotated credentials once so owner can copy into external tool
    res.json({ apiKey: newApiKey, webhookSecret: newSecret });
  });

  // External Webhook Intake (supports HMAC signature OR authenticated owner session for testing)
  router.post('/webhooks/tasks', rateLimit(120, 60_000), (req: AuthedRequest, res) => {
    const parsed = IncomingTaskSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid external task payload', issues: parsed.error.issues });
    }

    let ownerId: string | null = null;
    let integrationId: string | null = null;
    let signatureValid = false;

    const apiKey = req.headers['x-api-key'] ? String(req.headers['x-api-key']) : null;
    const sig = req.headers['x-webhook-signature'] ? String(req.headers['x-webhook-signature']) : undefined;
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

    if (apiKey) {
      const integ = db
        .prepare(`SELECT id, owner_id, webhook_secret_encrypted FROM external_integrations WHERE api_key_hash = ? AND enabled = 1`)
        .get(hashToken(apiKey)) as { id: string; owner_id: string; webhook_secret_encrypted: string } | undefined;
      if (!integ) return res.status(401).json({ error: 'Invalid integration API key' });
      ownerId = integ.owner_id;
      integrationId = integ.id;
      const secret = decryptSecret(integ.webhook_secret_encrypted) || '';
      signatureValid = sig ? verifyHmacSignature(JSON.stringify(req.body), sig, secret) : false;
      if (sig && !signatureValid) {
        return res.status(401).json({ error: 'Invalid webhook HMAC signature' });
      }
    } else if (bearer) {
      const sess = db
        .prepare(`SELECT user_id FROM user_sessions WHERE token_hash = ? AND datetime(expires_at) > datetime('now')`)
        .get(hashToken(bearer)) as { user_id: string } | undefined;
      if (!sess) return res.status(401).json({ error: 'Invalid session token' });
      ownerId = sess.user_id;
      signatureValid = true;
    } else if (process.env.EXTERNAL_WEBHOOK_SECRET && sig) {
      if (!verifyHmacSignature(JSON.stringify(req.body), sig, process.env.EXTERNAL_WEBHOOK_SECRET)) {
        return res.status(401).json({ error: 'Invalid webhook signature' });
      }
      const firstUser = db.prepare(`SELECT id FROM users ORDER BY created_at ASC LIMIT 1`).get() as { id: string } | undefined;
      ownerId = firstUser?.id || null;
      signatureValid = true;
    } else {
      return res.status(401).json({ error: 'Missing X-API-Key, webhook signature, or Bearer authorization' });
    }

    if (!ownerId) return res.status(400).json({ error: 'No owner workspace configured' });

    try {
      const result = ingestExternalTask(db, ownerId, parsed.data, { integrationId, signatureValid });
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Task intake failed' });
    }
  });

  // Concurrent Batch Intake (processes N simultaneous tasks across multiple accounts without serial blocking)
  router.post('/webhooks/tasks/batch', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({ tasks: z.array(IncomingTaskSchema).min(1).max(50) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid batch payload', issues: parsed.error.issues });

    const ownerId = req.user!.id;
    const results = await Promise.all(
      parsed.data.tasks.map(async (item) => {
        try {
          return ingestExternalTask(db, ownerId, item, { integrationId: null, signatureValid: true });
        } catch (err) {
          return { accepted: false, external_task_id: item.external_task_id, error: err instanceof Error ? err.message : 'Failed' };
        }
      })
    );
    res.status(201).json({ results });
  });

  // --- PERMISSION CENTER ---
  router.get('/permissions', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const policies = db
      .prepare(`SELECT * FROM permissions WHERE owner_id = ? ORDER BY scope_level ASC, scope_target_id ASC`)
      .all(ownerId) as Array<{
      id: string;
      scope_level: string;
      scope_target_id: string;
      policy_json: string;
      emergency_stop: number;
      version_number: number;
      updated_at: string;
    }>;

    const versions = db
      .prepare(`
        SELECT pv.*, p.scope_level, p.scope_target_id
        FROM permission_versions pv
        JOIN permissions p ON p.id = pv.permission_id
        WHERE p.owner_id = ?
        ORDER BY pv.created_at DESC
        LIMIT 30
      `)
      .all(ownerId);

    res.json({
      policies: policies.map((p) => ({
        ...p,
        emergency_stop: p.emergency_stop === 1,
        policy: JSON.parse(p.policy_json),
      })),
      versions,
    });
  });

  router.put('/permissions', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      scope_level: z.enum(['global', 'account', 'workflow']),
      scope_target_id: z.string().min(1).max(120).default('global'),
      policy: PermissionPolicySchema,
      reason: z.string().max(240).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid permission policy structure', issues: parsed.error.issues });

    const ownerId = req.user!.id;
    const result = upsertPermissionPolicy(
      db,
      ownerId,
      parsed.data.scope_level,
      parsed.data.scope_target_id,
      parsed.data.policy as Record<string, PermissionRule>,
      req.user!.email,
      parsed.data.reason
    );

    logAudit(db, ownerId, req.user!.email, 'permission_policy_updated', 'permission', result.id, req.ip, {
      scope_level: parsed.data.scope_level,
      scope_target_id: parsed.data.scope_target_id,
      version: result.version_number,
    });
    realtimeHub.broadcastToUser(ownerId, 'permission:updated', result);
    res.json({ ok: true, ...result });
  });

  router.post('/permissions/emergency-stop', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({ active: z.boolean() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Boolean active flag required' });

    const ownerId = req.user!.id;
    db.prepare(`UPDATE permissions SET emergency_stop = ?, updated_at = datetime('now') WHERE owner_id = ? AND scope_level = 'global'`).run(
      parsed.data.active ? 1 : 0,
      ownerId
    );
    logAudit(db, ownerId, req.user!.email, parsed.data.active ? 'emergency_stop_engaged' : 'emergency_stop_cleared', 'permission', 'global', req.ip);
    realtimeHub.broadcastToUser(ownerId, 'permission:emergency_stop', { active: parsed.data.active });
    res.json({ ok: true, emergencyStop: parsed.data.active });
  });

  router.post('/permissions/restore', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({ version_id: z.string().min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'version_id required' });

    const ownerId = req.user!.id;
    const ver = db
      .prepare(`
        SELECT pv.policy_json, p.scope_level, p.scope_target_id
        FROM permission_versions pv
        JOIN permissions p ON p.id = pv.permission_id
        WHERE pv.id = ? AND p.owner_id = ?
      `)
      .get(parsed.data.version_id, ownerId) as
      | { policy_json: string; scope_level: 'global' | 'account' | 'workflow'; scope_target_id: string }
      | undefined;
    if (!ver) return res.status(404).json({ error: 'Policy version not found' });

    const restored = upsertPermissionPolicy(
      db,
      ownerId,
      ver.scope_level,
      ver.scope_target_id,
      JSON.parse(ver.policy_json),
      req.user!.email,
      `Restored from version ${parsed.data.version_id}`
    );
    res.json({ ok: true, ...restored });
  });

  router.post('/permissions/check', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      action: z.string().min(1),
      account_id: z.string().optional(),
      workflow_id: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Action name required' });

    const check = getEffectivePermission(db, req.user!.id, parsed.data.action, parsed.data.account_id, parsed.data.workflow_id);
    res.json({ check });
  });

  // --- TRAINING CENTER, LIVE TRAINING & LIBRARY ---
  router.get('/adapters', requireAuth, (_req, res) => {
    const adapters = db.prepare(`SELECT * FROM app_adapters ORDER BY app_name ASC`).all();
    res.json({ adapters });
  });

  router.get('/universal-rules', requireAuth, (_req, res) => {
    const rules = db.prepare(`SELECT * FROM universal_rules ORDER BY action_concept ASC`).all();
    res.json({ rules });
  });

  router.get('/training/sessions', requireAuth, (req: AuthedRequest, res) => {
    const sessions = db
      .prepare(`SELECT * FROM training_sessions WHERE owner_id = ? ORDER BY started_at DESC LIMIT 30`)
      .all(req.user!.id);
    res.json({ sessions });
  });

  router.post('/training/sessions', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(160),
      target_app: z.string().min(1).max(80),
      target_platform: z.string().min(1).max(60),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid training session payload' });

    const ownerId = req.user!.id;
    const permCheck = getEffectivePermission(db, ownerId, 'screen_observation');
    if (permCheck.blocked) {
      return res.status(403).json({ error: 'Screen observation is blocked by Permission Center', permCheck });
    }

    const sessionId = `ts_${generateToken(8)}`;
    db.prepare(`
      INSERT INTO training_sessions (id, owner_id, name, target_app, target_platform, status)
      VALUES (?, ?, ?, ?, ?, 'recording')
    `).run(sessionId, ownerId, parsed.data.name, parsed.data.target_app, parsed.data.target_platform);

    logAudit(db, ownerId, req.user!.email, 'training_session_started', 'training_session', sessionId, req.ip);
    res.status(201).json({ session: db.prepare(`SELECT * FROM training_sessions WHERE id = ?`).get(sessionId) });
  });

  router.post('/training/sessions/:id/events', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      spoken_instruction: z.string().max(1000).optional().nullable(),
      screen_state: z.string().min(1).max(200),
      action_type: z.string().min(1).max(80),
      element_selector: z.string().max(300).optional().nullable(),
      resulting_state: z.string().max(200).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid training event' });

    const ownerId = req.user!.id;
    const sessionId = String(req.params.id);
    const sess = db
      .prepare(`SELECT id FROM training_sessions WHERE id = ? AND owner_id = ?`)
      .get(sessionId, ownerId);
    if (!sess) return res.status(404).json({ error: 'Training session not found' });

    const maxSeq = db
      .prepare(`SELECT COALESCE(MAX(seq), 0) as maxSeq FROM training_events WHERE session_id = ?`)
      .get(sessionId) as { maxSeq: number };
    const nextSeq = (maxSeq?.maxSeq || 0) + 1;

    const eventId = `tev_${generateToken(8)}`;
    db.prepare(`
      INSERT INTO training_events (id, session_id, seq, timestamp_ms, spoken_instruction, screen_state, action_type, element_selector, resulting_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      eventId,
      sessionId,
      nextSeq,
      Date.now(),
      parsed.data.spoken_instruction || null,
      parsed.data.screen_state,
      parsed.data.action_type,
      parsed.data.element_selector || null,
      parsed.data.resulting_state || null
    );

    const event = db.prepare(`SELECT * FROM training_events WHERE id = ?`).get(eventId);
    realtimeHub.broadcastToUser(ownerId, 'training:event', { sessionId, event });
    res.status(201).json({ event });
  });

  // Two-way interactive comprehension check ("তুমি কি বুঝতে পেরেছ?" -> Yes or Clarifying Questions)
  // Strictly isolated to Training only — never touches or blocks execution automation!
  router.post('/training/sessions/:id/verify-understanding', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      question: z.string().max(1000).optional(),
      screen_context: z.string().max(500).optional(),
      preferred_lang: z.enum(['bn-BD', 'en-US']).optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'Invalid training verification request' });

    const ownerId = req.user!.id;
    const sessionId = String(req.params.id);
    const sess = db
      .prepare(`SELECT * FROM training_sessions WHERE id = ? AND owner_id = ?`)
      .get(sessionId, ownerId) as
      | { id: string; name: string; target_app: string; target_platform: string }
      | undefined;
    if (!sess) return res.status(404).json({ error: 'Training session not found' });

    const events = db
      .prepare(`SELECT seq, spoken_instruction, screen_state, action_type, element_selector FROM training_events WHERE session_id = ? ORDER BY seq ASC`)
      .all(sessionId) as Array<{
      seq: number;
      spoken_instruction: string | null;
      screen_state: string;
      action_type: string;
      element_selector: string | null;
    }>;

    const result = await runTrainingTutorComprehension(db, ownerId, {
      sessionName: sess.name,
      targetApp: sess.target_app,
      targetPlatform: sess.target_platform,
      events,
      question: parsed.data.question,
      screenContext: parsed.data.screen_context,
      preferredLang: parsed.data.preferred_lang,
    });

    res.json({ ...result, eventCount: events.length });
  });

  router.post('/training/sessions/:id/compile', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const sessionId = String(req.params.id);
    const sess = db
      .prepare(`SELECT * FROM training_sessions WHERE id = ? AND owner_id = ?`)
      .get(sessionId, ownerId) as
      | { id: string; name: string; target_app: string; target_platform: string }
      | undefined;
    if (!sess) return res.status(404).json({ error: 'Training session not found' });

    const events = db
      .prepare(`SELECT * FROM training_events WHERE session_id = ? ORDER BY seq ASC`)
      .all(sessionId) as Array<{
      seq: number;
      spoken_instruction: string | null;
      screen_state: string;
      action_type: string;
      element_selector: string | null;
      resulting_state: string | null;
    }>;

    if (events.length === 0) {
      return res.status(400).json({ error: 'Record at least one training event before compiling a Draft Workflow' });
    }

    const steps = compileTrainingEventsToDraftSteps(events);
    const compat = validateAdapterCompatibility(db, sess.target_platform, null, steps);
    const wfId = `wf_${generateToken(8)}`;

    db.prepare(`UPDATE training_sessions SET status = 'completed', ended_at = datetime('now') WHERE id = ?`).run(sessionId);

    // Always creates a 'draft' workflow — never auto-activated!
    db.prepare(`
      INSERT INTO training_workflows (id, owner_id, name, target_app, target_platform, adapter_id, status, current_version, action_count, required_permissions_json)
      VALUES (?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?)
    `).run(
      wfId,
      ownerId,
      sess.name,
      sess.target_app,
      sess.target_platform,
      compat.adapter?.id || null,
      steps.length,
      JSON.stringify(['navigation', 'screen_observation'])
    );

    createWorkflowVersionRecord(db, wfId, 1, steps, 'Compiled from live training session (Draft — pending owner approval)');

    // Persist spoken voice instructions & workflow steps into Assistant Mind memory (works with 0 AI API keys)
    const spokenNotes = events
      .map((ev) => ev.spoken_instruction?.trim())
      .filter((txt): txt is string => Boolean(txt));
    const memoryInstruction =
      spokenNotes.length > 0
        ? `Trained "${sess.name}" for ${sess.target_app}: ${spokenNotes.join(' -> ')} (${steps.length} steps)`
        : `Trained "${sess.name}" for ${sess.target_app} with ${steps.length} observed screen steps (${steps
            .map((s) => s.universal_action)
            .join(', ')})`;
    const savedMemory = saveAssistantMemory(db, ownerId, {
      trigger_phrase: sess.name,
      instruction_text: memoryInstruction,
      linked_workflow_id: wfId,
      source: 'voice_training',
    });

    db.prepare(`
      INSERT INTO notifications (id, user_id, type, title, message, related_entity_type, related_entity_id)
      VALUES (?, ?, 'training_ready', 'Draft workflow ready for review', ?, 'workflow', ?)
    `).run(`notif_${generateToken(6)}`, ownerId, `"${sess.name}" compiled with ${steps.length} steps. Review before activating.`, wfId);

    res.status(201).json({ workflowId: wfId, status: 'draft', steps, compatibility: compat, savedMemory });
  });

  router.get('/workflows', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const rows = db
      .prepare(`SELECT * FROM training_workflows WHERE owner_id = ? ORDER BY updated_at DESC`)
      .all(ownerId) as Array<{
      id: string;
      name: string;
      target_app: string;
      target_platform: string;
      adapter_id: string | null;
      status: string;
      current_version: number;
      action_count: number;
      required_permissions_json: string;
      created_at: string;
      updated_at: string;
    }>;

    const workflows = rows.map((w) => {
      const latestVer = db
        .prepare(`SELECT steps_json FROM workflow_versions WHERE workflow_id = ? AND version_number = ?`)
        .get(w.id, w.current_version) as { steps_json: string } | undefined;
      const versions = db
        .prepare(`SELECT id, version_number, changelog, created_at FROM workflow_versions WHERE workflow_id = ? ORDER BY version_number DESC`)
        .all(w.id);

      return {
        ...w,
        required_permissions: JSON.parse(w.required_permissions_json || '[]'),
        steps: latestVer ? JSON.parse(latestVer.steps_json) : [],
        versions,
      };
    });

    res.json({ workflows });
  });

  router.put('/workflows/:id', requireAuth, (req: AuthedRequest, res) => {
    const rawStr = JSON.stringify(req.body);
    if (containsUnsafeExecutableCode(rawStr)) {
      return res.status(400).json({ error: 'Executable JavaScript or script tags are strictly forbidden in workflows' });
    }

    const schema = z.object({
      name: z.string().min(2).max(160),
      steps: z.array(WorkflowStepSchema).min(1).max(100),
      required_permissions: z.array(z.string()).optional(),
      changelog: z.string().max(300).optional().default('Manual workflow edit'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid workflow structure', issues: parsed.error.issues });

    const ownerId = req.user!.id;
    const wfId = String(req.params.id);
    const wf = db
      .prepare(`SELECT * FROM training_workflows WHERE id = ? AND owner_id = ?`)
      .get(wfId, ownerId) as { id: string; current_version: number; target_platform: string; adapter_id: string | null } | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });

    const nextVersion = wf.current_version + 1;
    db.prepare(`
      UPDATE training_workflows
      SET name = ?, current_version = ?, action_count = ?, required_permissions_json = COALESCE(?, required_permissions_json), status = 'draft', updated_at = datetime('now')
      WHERE id = ?
    `).run(
      parsed.data.name,
      nextVersion,
      parsed.data.steps.length,
      parsed.data.required_permissions ? JSON.stringify(parsed.data.required_permissions) : null,
      wfId
    );

    createWorkflowVersionRecord(db, wfId, nextVersion, parsed.data.steps, parsed.data.changelog);
    logAudit(db, ownerId, req.user!.email, 'workflow_edited', 'workflow', wfId, req.ip, { version: nextVersion });
    res.json({ ok: true, version: nextVersion, status: 'draft' });
  });

  router.post('/workflows/:id/status', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({ action: z.enum(['approve', 'activate', 'disable', 'archive']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid workflow status action' });

    const ownerId = req.user!.id;
    const wfId = String(req.params.id);
    const wf = db.prepare(`SELECT * FROM training_workflows WHERE id = ? AND owner_id = ?`).get(wfId, ownerId) as
      | { id: string; status: string; target_platform: string; adapter_id: string | null; current_version: number }
      | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });

    const mapStatus: Record<string, string> = {
      approve: 'approved',
      activate: 'active',
      disable: 'disabled',
      archive: 'archived',
    };
    const nextStatus = mapStatus[parsed.data.action];

    if (nextStatus === 'active' && wf.status === 'draft') {
      return res.status(400).json({ error: 'Draft workflows must be approved before activation' });
    }

    db.prepare(`UPDATE training_workflows SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(nextStatus, wfId);
    logAudit(db, ownerId, req.user!.email, `workflow_${parsed.data.action}`, 'workflow', wfId, req.ip);
    res.json({ ok: true, status: nextStatus });
  });

  router.post('/workflows/:id/test', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const wfId = String(req.params.id);
    const wf = db.prepare(`SELECT * FROM training_workflows WHERE id = ? AND owner_id = ?`).get(wfId, ownerId) as
      | { id: string; target_platform: string; adapter_id: string | null; current_version: number; required_permissions_json: string }
      | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });

    const ver = db
      .prepare(`SELECT steps_json FROM workflow_versions WHERE workflow_id = ? AND version_number = ?`)
      .get(wfId, wf.current_version) as { steps_json: string } | undefined;
    const steps = ver ? JSON.parse(ver.steps_json) : [];
    const compat = validateAdapterCompatibility(db, wf.target_platform, wf.adapter_id, steps);

    const reqPerms = JSON.parse(wf.required_permissions_json || '[]') as string[];
    const permChecks = reqPerms.map((p) => getEffectivePermission(db, ownerId, p, undefined, wfId));
    const blocked = permChecks.filter((c) => c.blocked);

    res.json({
      passed: compat.compatible && blocked.length === 0,
      adapterCompatibility: compat,
      permissionChecks: permChecks,
      blockedActions: blocked.map((b) => b.action),
    });
  });

  router.post('/workflows/:id/restore', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({ version_number: z.number().int().positive() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'version_number required' });

    const ownerId = req.user!.id;
    const wfId = String(req.params.id);
    const wf = db.prepare(`SELECT id, current_version FROM training_workflows WHERE id = ? AND owner_id = ?`).get(wfId, ownerId) as
      | { id: string; current_version: number }
      | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });

    const ver = db
      .prepare(`SELECT steps_json FROM workflow_versions WHERE workflow_id = ? AND version_number = ?`)
      .get(wfId, parsed.data.version_number) as { steps_json: string } | undefined;
    if (!ver) return res.status(404).json({ error: 'Workflow version not found' });

    const steps = JSON.parse(ver.steps_json);
    const nextVersion = wf.current_version + 1;
    db.prepare(`UPDATE training_workflows SET current_version = ?, action_count = ?, status = 'draft', updated_at = datetime('now') WHERE id = ?`).run(
      nextVersion,
      steps.length,
      wfId
    );
    createWorkflowVersionRecord(db, wfId, nextVersion, steps, `Restored from v${parsed.data.version_number}`);
    res.json({ ok: true, restoredToVersion: nextVersion });
  });

  router.get('/workflows/:id/export', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const wfId = String(req.params.id);
    const wf = db.prepare(`SELECT * FROM training_workflows WHERE id = ? AND owner_id = ?`).get(wfId, ownerId) as
      | {
          id: string;
          name: string;
          target_app: string;
          target_platform: string;
          adapter_id: string | null;
          current_version: number;
          required_permissions_json: string;
        }
      | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found' });

    const ver = db
      .prepare(`SELECT steps_json FROM workflow_versions WHERE workflow_id = ? AND version_number = ?`)
      .get(wfId, wf.current_version) as { steps_json: string } | undefined;

    res.json({
      schema_version: '1.0.0',
      name: wf.name,
      target_app: wf.target_app,
      target_platform: wf.target_platform,
      adapter_id: wf.adapter_id,
      required_permissions: JSON.parse(wf.required_permissions_json || '[]'),
      steps: ver ? JSON.parse(ver.steps_json) : [],
    });
  });

  router.post('/workflows/import', requireAuth, (req: AuthedRequest, res) => {
    const rawStr = JSON.stringify(req.body);
    if (containsUnsafeExecutableCode(rawStr)) {
      return res.status(400).json({ error: 'Rejected: imported workflow contains disallowed script/executable content' });
    }

    const parsed = WorkflowPackageSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Incompatible workflow package format (expected schema_version 1.0.0)', issues: parsed.error.issues });
    }

    const ownerId = req.user!.id;
    const compat = validateAdapterCompatibility(db, parsed.data.target_platform, parsed.data.adapter_id, parsed.data.steps);
    if (!compat.adapter) {
      return res.status(422).json({ error: compat.warnings[0] || 'No compatible app adapter found' });
    }

    const wfId = `wf_${generateToken(8)}`;
    db.prepare(`
      INSERT INTO training_workflows (id, owner_id, name, target_app, target_platform, adapter_id, status, current_version, action_count, required_permissions_json)
      VALUES (?, ?, ?, ?, ?, ?, 'draft', 1, ?, ?)
    `).run(
      wfId,
      ownerId,
      parsed.data.name,
      parsed.data.target_app,
      parsed.data.target_platform,
      compat.adapter.id,
      parsed.data.steps.length,
      JSON.stringify(parsed.data.required_permissions)
    );

    createWorkflowVersionRecord(db, wfId, 1, parsed.data.steps, 'Imported workflow package (Draft — pending approval)');
    logAudit(db, ownerId, req.user!.email, 'workflow_imported', 'workflow', wfId, req.ip);
    res.status(201).json({ ok: true, workflowId: wfId, status: 'draft', compatibility: compat });
  });

  // --- ANALYTICS & CSV EXPORT ---
  router.get('/analytics', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const range = String(req.query.range || '30d');
    const { startIso, endIso } = getDateFilterRange(
      range,
      req.query.from ? String(req.query.from) : undefined,
      req.query.to ? String(req.query.to) : undefined
    );

    const accounts = buildAccountRecords(db, ownerId);
    const totals = db
      .prepare(`
        SELECT
          COUNT(*) as total,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
          SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejected,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed,
          SUM(CASE WHEN status IN ('new', 'pending_approval', 'approved', 'ready', 'in_progress', 'waiting_for_next_task') THEN 1 ELSE 0 END) as pending,
          AVG(CASE WHEN completed_at IS NOT NULL THEN (julianday(completed_at) - julianday(received_at)) * 86400 ELSE NULL END) as avgCompletionSeconds
        FROM tasks
        WHERE owner_id = ? AND datetime(received_at) >= datetime(?) AND datetime(received_at) <= datetime(?)
      `)
      .get(ownerId, startIso, endIso) as {
      total: number;
      completed: number;
      rejected: number;
      failed: number;
      pending: number;
      avgCompletionSeconds: number | null;
    };

    res.json({
      totals: {
        total: totals.total || 0,
        completed: totals.completed || 0,
        rejected: totals.rejected || 0,
        failed: totals.failed || 0,
        pending: totals.pending || 0,
        avgCompletionMinutes: totals.avgCompletionSeconds ? Math.round(totals.avgCompletionSeconds / 60) : 0,
      },
      accounts,
    });
  });

  router.get('/analytics/export.csv', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const rows = db
      .prepare(`
        SELECT t.id, t.external_task_id, a.account_number, a.username, t.platform, t.title, t.status, t.approval_status, t.received_at, t.completed_at, t.failure_reason
        FROM tasks t
        JOIN accounts a ON a.id = t.account_id
        WHERE t.owner_id = ?
        ORDER BY t.received_at DESC
      `)
      .all(ownerId) as Array<Record<string, unknown>>;

    const escapeCsv = (val: unknown) => {
      const str = String(val ?? '');
      return `"${str.replace(/"/g, '""')}"`;
    };
    const headers = ['Task ID', 'External ID', 'Account Number', 'Username', 'Platform', 'Title', 'Status', 'Approval', 'Received At', 'Completed At', 'Failure Reason'];
    const lines = [headers.join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.id,
          r.external_task_id,
          r.account_number,
          r.username,
          r.platform,
          r.title,
          r.status,
          r.approval_status,
          r.received_at,
          r.completed_at,
          r.failure_reason,
        ]
          .map(escapeCsv)
          .join(',')
      );
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="automation-analytics-report.csv"');
    res.send(lines.join('\n'));
  });

  // --- NOTIFICATIONS ---
  router.get('/notifications', requireAuth, (req: AuthedRequest, res) => {
    const items = db
      .prepare(`SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 60`)
      .all(req.user!.id) as Array<{ is_read: number; [k: string]: unknown }>;
    res.json({
      notifications: items.map((n) => ({ ...n, is_read: n.is_read === 1 })),
      unreadCount: items.filter((n) => n.is_read === 0).length,
    });
  });

  router.post('/notifications/:id/read', requireAuth, (req: AuthedRequest, res) => {
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?`).run(
      String(req.params.id),
      req.user!.id
    );
    res.json({ ok: true });
  });

  router.post('/notifications/read-all', requireAuth, (req: AuthedRequest, res) => {
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE user_id = ?`).run(req.user!.id);
    res.json({ ok: true });
  });

  // --- AI PROVIDER SETTINGS & ASSISTANT (STRICTLY TRAINING-ONLY ISOLATED) ---
  router.get('/settings/ai', requireAuth, (req: AuthedRequest, res) => {
    const row = db
      .prepare(
        `SELECT enabled, provider, model, training_only_isolation, fast_mode, auto_failover, server_env_key_enabled, usd_to_bdt_rate, usage_requests, usage_tokens, last_test_status, last_test_at FROM ai_provider_settings WHERE owner_id = ?`
      )
      .get(req.user!.id) as
      | {
          enabled: number;
          provider: string;
          model: string;
          training_only_isolation: number;
          fast_mode: number;
          auto_failover: number;
          server_env_key_enabled: number;
          usd_to_bdt_rate: number;
          usage_requests: number;
          usage_tokens: number;
          last_test_status: string | null;
          last_test_at: string | null;
        }
      | undefined;

    const poolRow = db
      .prepare(`SELECT COUNT(*) as total, SUM(CASE WHEN enabled = 1 AND status = 'active' THEN 1 ELSE 0 END) as active FROM ai_api_keys WHERE owner_id = ?`)
      .get(req.user!.id) as { total: number; active: number | null } | undefined;

    const normalizedModel =
      row?.model === 'gemini-helium'
        ? 'gemini-helium'
        : row?.model === 'gemini-4-hydrogen'
          ? 'gemini-4-hydrogen'
          : 'gemini-3.5-flash-lite';

    const rawEnvKeyPresent = Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    );
    const serverEnvKeyEnabled = row?.server_env_key_enabled !== 0;

    res.json({
      settings: {
        enabled: row?.enabled === 1,
        provider: row?.provider || 'gemini',
        model: normalizedModel,
        training_only_isolation: row?.training_only_isolation !== 0,
        fast_mode: row?.fast_mode !== 0,
        auto_failover: row?.auto_failover !== 0,
        server_env_key_enabled: serverEnvKeyEnabled,
        rawEnvKeyPresent,
        usd_to_bdt_rate: Number(row?.usd_to_bdt_rate || 120),
        usage_requests: row?.usage_requests || 0,
        usage_tokens: row?.usage_tokens || 0,
        last_test_status: row?.last_test_status || null,
        last_test_at: row?.last_test_at || null,
        poolKeysTotal: Number(poolRow?.total || 0),
        poolKeysActive: Number(poolRow?.active || 0),
        serverKeyConfigured:
          (rawEnvKeyPresent && serverEnvKeyEnabled) || Number(poolRow?.active || 0) > 0,
      },
    });
  });

  router.put('/settings/ai', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      enabled: z.boolean(),
      model: z
        .enum(['gemini-3.5-flash-lite', 'gemini-helium', 'gemini-4-hydrogen'])
        .optional()
        .default('gemini-3.5-flash-lite'),
      training_only_isolation: z.boolean().optional().default(true),
      fast_mode: z.boolean().optional(),
      auto_failover: z.boolean().optional(),
      server_env_key_enabled: z.boolean().optional(),
      usd_to_bdt_rate: z.number().min(1).max(10000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid AI settings' });

    // Always keep external AI strictly isolated from blocking automation execution
    const enforcedTrainingOnly = parsed.data.training_only_isolation !== false ? 1 : 1;

    db.prepare(`
      UPDATE ai_provider_settings
      SET
        enabled = ?,
        model = ?,
        training_only_isolation = ?,
        fast_mode = COALESCE(?, fast_mode),
        auto_failover = COALESCE(?, auto_failover),
        server_env_key_enabled = COALESCE(?, server_env_key_enabled),
        usd_to_bdt_rate = COALESCE(?, usd_to_bdt_rate),
        updated_at = datetime('now')
      WHERE owner_id = ?
    `).run(
      parsed.data.enabled ? 1 : 0,
      parsed.data.model,
      enforcedTrainingOnly,
      parsed.data.fast_mode === undefined ? null : parsed.data.fast_mode ? 1 : 0,
      parsed.data.auto_failover === undefined ? null : parsed.data.auto_failover ? 1 : 0,
      parsed.data.server_env_key_enabled === undefined
        ? null
        : parsed.data.server_env_key_enabled
          ? 1
          : 0,
      parsed.data.usd_to_bdt_rate ?? null,
      req.user!.id
    );

    logAudit(db, req.user!.id, req.user!.email, 'ai_settings_updated', 'settings', req.user!.id, req.ip, {
      enabled: parsed.data.enabled,
      model: parsed.data.model,
      server_env_key_enabled: parsed.data.server_env_key_enabled,
      training_only_isolation: true,
    });
    res.json({ ok: true, training_only_isolation: true });
  });

  router.post('/settings/ai/test', requireAuth, async (req: AuthedRequest, res) => {
    const result = await testAiProviderConnection(db, req.user!.id);
    res.json(result);
  });

  // --- AI API KEY POOL, CREDIT TRACKER & AUTO-FAILOVER ---
  const AiProviderEnum = z.enum([
    'gemini',
    'groq',
    'openrouter',
    'openai',
    'deepseek',
    'mistral',
    'anthropic',
    'custom',
  ]);

  router.get('/ai-keys/providers', requireAuth, (_req, res) => {
    res.json({ providers: Object.values(AI_PROVIDER_PRESETS) });
  });

  router.get('/ai-keys', requireAuth, (req: AuthedRequest, res) => {
    const snapshot = getAiKeyPoolSnapshot(db, req.user!.id, {
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      provider: typeof req.query.provider === 'string' ? req.query.provider : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      page: req.query.page ? Number(req.query.page) : 1,
      pageSize: req.query.pageSize ? Number(req.query.pageSize) : 25,
    });
    res.json(snapshot);
  });

  router.post('/ai-keys', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      label: z.string().min(1).max(120),
      provider: AiProviderEnum,
      model: z.string().min(1).max(120).optional(),
      base_url: z.string().max(400).optional().nullable(),
      api_key: z.string().min(4).max(400),
      is_free_tier: z.boolean().optional(),
      credit_limit_usd: z.number().min(0).max(1_000_000).optional(),
      credit_limit_tokens: z.number().min(0).max(10_000_000_000).optional(),
      input_price_per_1m: z.number().min(0).max(10_000).optional(),
      output_price_per_1m: z.number().min(0).max(10_000).optional(),
      priority: z.number().int().min(1).max(100_000).optional(),
      enabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid API key configuration' });
    }

    if (parsed.data.base_url && parsed.data.base_url.trim()) {
      const urlCheck = await validateSafeExternalUrl(parsed.data.base_url.trim());
      if (!urlCheck.ok) {
        return res.status(400).json({ error: urlCheck.reason || 'Custom endpoint URL is not allowed' });
      }
    }

    const key = createAiPoolKey(db, req.user!.id, parsed.data);
    logAudit(db, req.user!.id, req.user!.email, 'ai_pool_key_added', 'ai_key', key.id, req.ip, {
      provider: key.provider,
      model: key.model,
      is_free_tier: key.is_free_tier,
      credit_limit_usd: key.credit_limit_usd,
    });
    res.status(201).json({ key });
  });

  router.post('/ai-keys/bulk', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      raw_text: z.string().min(4).max(500_000),
      default_provider: AiProviderEnum.default('gemini'),
      default_model: z.string().min(1).max(120).optional(),
      default_base_url: z.string().max(400).optional().nullable(),
      default_is_free_tier: z.boolean().optional().default(true),
      default_credit_limit_usd: z.number().min(0).max(1_000_000).optional().default(0),
      default_credit_limit_tokens: z.number().min(0).max(10_000_000_000).optional().default(0),
      default_input_price_per_1m: z.number().min(0).max(10_000).optional(),
      default_output_price_per_1m: z.number().min(0).max(10_000).optional(),
      start_priority: z.number().int().min(1).max(100_000).optional().default(1),
      label_prefix: z.string().min(1).max(60).optional().default('Key'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid bulk import payload' });
    }

    const d = parsed.data;
    if (d.default_base_url && d.default_base_url.trim()) {
      const urlCheck = await validateSafeExternalUrl(d.default_base_url.trim());
      if (!urlCheck.ok) {
        return res.status(400).json({ error: urlCheck.reason || 'Custom endpoint URL is not allowed' });
      }
    }

    const validProviders = new Set(Object.keys(AI_PROVIDER_PRESETS));
    const lines = d.raw_text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));

    if (lines.length === 0) {
      return res.status(400).json({ error: 'No API keys found in input.' });
    }
    if (lines.length > 1000) {
      return res.status(400).json({ error: 'Maximum 1000 keys per bulk import batch.' });
    }

    const ownerId = req.user!.id;
    const existingCountRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM ai_api_keys WHERE owner_id = ?`)
      .get(ownerId) as { cnt: number };
    const startIndex = Number(existingCountRow?.cnt || 0);

    const insertStmt = db.prepare(`
      INSERT INTO ai_api_keys (
        id, owner_id, label, provider, model, base_url, api_key_encrypted, api_key_masked,
        is_free_tier, credit_limit_usd, credit_limit_tokens, input_price_per_1m, output_price_per_1m,
        priority, enabled, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'active')
    `);

    let imported = 0;
    let skipped = 0;

    db.exec('BEGIN');
    try {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const parts = line.split(',').map((p) => p.trim());
        let label = `${d.label_prefix} #${String(startIndex + imported + 1).padStart(3, '0')}`;
        let provider = d.default_provider;
        let rawKey = '';
        let creditLimitUsd = d.default_credit_limit_usd;
        let isFree = d.default_is_free_tier;

        if (parts.length === 1) {
          rawKey = parts[0];
        } else if (parts.length === 2) {
          label = parts[0] || label;
          rawKey = parts[1];
        } else {
          label = parts[0] || label;
          const maybeProv = parts[1].toLowerCase();
          if (validProviders.has(maybeProv)) {
            provider = maybeProv as z.infer<typeof AiProviderEnum>;
          }
          rawKey = parts[2] || '';
          if (parts[3] !== undefined && parts[3] !== '') {
            const num = Number(parts[3]);
            if (Number.isFinite(num) && num >= 0) creditLimitUsd = num;
          }
          if (parts[4] !== undefined && parts[4] !== '') {
            const flag = parts[4].toLowerCase();
            isFree = flag === 'free' || flag === 'true' || flag === '1';
          }
        }

        if (rawKey.length < 4 || rawKey.length > 400) {
          skipped += 1;
          continue;
        }

        const preset = AI_PROVIDER_PRESETS[provider] || AI_PROVIDER_PRESETS.custom;
        const model = (d.default_model || preset.defaultModel).trim();
        const baseUrl = d.default_base_url ? d.default_base_url.trim() : preset.baseUrl;
        const inPrice = isFree ? 0 : (d.default_input_price_per_1m ?? preset.defaultInputPricePer1m);
        const outPrice = isFree ? 0 : (d.default_output_price_per_1m ?? preset.defaultOutputPricePer1m);

        insertStmt.run(
          `aikey_${generateToken(8)}`,
          ownerId,
          label.slice(0, 120),
          provider,
          model,
          baseUrl,
          encryptSecret(rawKey),
          maskSecretApiKey(rawKey),
          isFree ? 1 : 0,
          creditLimitUsd,
          Math.floor(d.default_credit_limit_tokens || 0),
          inPrice,
          outPrice,
          d.start_priority + i
        );
        imported += 1;
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    logAudit(db, ownerId, req.user!.email, 'ai_pool_keys_bulk_imported', 'ai_key', null, req.ip, {
      imported,
      skipped,
      default_provider: d.default_provider,
    });

    res.status(201).json({ ok: true, imported, skipped });
  });

  router.put('/ai-keys/pool-settings', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      fast_mode: z.boolean().optional(),
      auto_failover: z.boolean().optional(),
      server_env_key_enabled: z.boolean().optional(),
      usd_to_bdt_rate: z.number().min(1).max(10000).optional(),
      model: z.enum(['gemini-3.5-flash-lite', 'gemini-helium', 'gemini-4-hydrogen']).optional(),
      enabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid pool settings' });

    const d = parsed.data;
    db.prepare(`
      UPDATE ai_provider_settings
      SET
        fast_mode = COALESCE(?, fast_mode),
        auto_failover = COALESCE(?, auto_failover),
        server_env_key_enabled = COALESCE(?, server_env_key_enabled),
        usd_to_bdt_rate = COALESCE(?, usd_to_bdt_rate),
        model = COALESCE(?, model),
        enabled = COALESCE(?, enabled),
        updated_at = datetime('now')
      WHERE owner_id = ?
    `).run(
      d.fast_mode === undefined ? null : d.fast_mode ? 1 : 0,
      d.auto_failover === undefined ? null : d.auto_failover ? 1 : 0,
      d.server_env_key_enabled === undefined ? null : d.server_env_key_enabled ? 1 : 0,
      d.usd_to_bdt_rate ?? null,
      d.model ?? null,
      d.enabled === undefined ? null : d.enabled ? 1 : 0,
      req.user!.id
    );
    res.json({ ok: true });
  });

  router.post('/ai-keys/bulk-action', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      action: z.enum([
        'reset_exhausted',
        'reset_all_status',
        'enable_all',
        'disable_all',
        'enable_provider',
        'disable_provider',
        'delete_ids',
      ]),
      provider: AiProviderEnum.optional(),
      ids: z.array(z.string()).max(1000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid bulk action' });

    const ownerId = req.user!.id;
    let affected = 0;

    if (parsed.data.action === 'reset_exhausted') {
      const r = db
        .prepare(`
          UPDATE ai_api_keys
          SET status = 'active', cooldown_until = NULL, last_error = NULL, updated_at = datetime('now')
          WHERE owner_id = ? AND enabled = 1 AND status IN ('exhausted', 'cooldown', 'error')
        `)
        .run(ownerId);
      affected = Number(r.changes || 0);
    } else if (parsed.data.action === 'reset_all_status') {
      const r = db
        .prepare(`
          UPDATE ai_api_keys
          SET status = 'active', cooldown_until = NULL, last_error = NULL,
              credit_used_usd = 0, tokens_input_used = 0, tokens_output_used = 0, tokens_total_used = 0,
              updated_at = datetime('now')
          WHERE owner_id = ? AND enabled = 1
        `)
        .run(ownerId);
      affected = Number(r.changes || 0);
    } else if (parsed.data.action === 'enable_all') {
      const r = db
        .prepare(`UPDATE ai_api_keys SET enabled = 1, status = CASE WHEN status = 'disabled' THEN 'active' ELSE status END, updated_at = datetime('now') WHERE owner_id = ?`)
        .run(ownerId);
      affected = Number(r.changes || 0);
    } else if (parsed.data.action === 'disable_all') {
      const r = db
        .prepare(`UPDATE ai_api_keys SET enabled = 0, status = 'disabled', updated_at = datetime('now') WHERE owner_id = ?`)
        .run(ownerId);
      affected = Number(r.changes || 0);
    } else if (parsed.data.action === 'enable_provider') {
      if (!parsed.data.provider) return res.status(400).json({ error: 'Provider is required' });
      const r = db
        .prepare(`UPDATE ai_api_keys SET enabled = 1, status = CASE WHEN status = 'disabled' THEN 'active' ELSE status END, updated_at = datetime('now') WHERE owner_id = ? AND provider = ?`)
        .run(ownerId, parsed.data.provider);
      affected = Number(r.changes || 0);
    } else if (parsed.data.action === 'disable_provider') {
      if (!parsed.data.provider) return res.status(400).json({ error: 'Provider is required' });
      const r = db
        .prepare(`UPDATE ai_api_keys SET enabled = 0, status = 'disabled', updated_at = datetime('now') WHERE owner_id = ? AND provider = ?`)
        .run(ownerId, parsed.data.provider);
      affected = Number(r.changes || 0);
    } else if (parsed.data.action === 'delete_ids' && parsed.data.ids?.length) {
      const del = db.prepare(`DELETE FROM ai_api_keys WHERE id = ? AND owner_id = ?`);
      db.exec('BEGIN');
      try {
        for (const id of parsed.data.ids) {
          affected += Number(del.run(id, ownerId).changes || 0);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }

    res.json({ ok: true, affected });
  });

  router.post('/ai-keys/test-failover', requireAuth, async (req: AuthedRequest, res) => {
    const result = await testAiProviderConnection(db, req.user!.id);
    res.json(result);
  });

  router.put('/ai-keys/:id', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      label: z.string().min(1).max(120).optional(),
      provider: AiProviderEnum.optional(),
      model: z.string().min(1).max(120).optional(),
      base_url: z.string().max(400).optional().nullable(),
      api_key: z.string().min(4).max(400).optional(),
      is_free_tier: z.boolean().optional(),
      credit_limit_usd: z.number().min(0).max(1_000_000).optional(),
      credit_limit_tokens: z.number().min(0).max(10_000_000_000).optional(),
      input_price_per_1m: z.number().min(0).max(10_000).optional(),
      output_price_per_1m: z.number().min(0).max(10_000).optional(),
      priority: z.number().int().min(1).max(100_000).optional(),
      enabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid update payload' });

    const keyId = String(req.params.id);
    const ownerId = req.user!.id;
    const existing = db.prepare(`SELECT * FROM ai_api_keys WHERE id = ? AND owner_id = ?`).get(keyId, ownerId) as RawAiKeyRow | undefined;
    if (!existing) return res.status(404).json({ error: 'API key not found' });

    const d = parsed.data;
    if (d.base_url && d.base_url.trim()) {
      const urlCheck = await validateSafeExternalUrl(d.base_url.trim());
      if (!urlCheck.ok) {
        return res.status(400).json({ error: urlCheck.reason || 'Custom endpoint URL is not allowed' });
      }
    }

    const nextEnabled = d.enabled !== undefined ? (d.enabled ? 1 : 0) : existing.enabled;
    const nextStatus: string =
      d.enabled === false
        ? 'disabled'
        : d.enabled === true && existing.status === 'disabled'
          ? 'active'
          : existing.status;

    const nextFree = d.is_free_tier !== undefined ? (d.is_free_tier ? 1 : 0) : existing.is_free_tier;
    const encrypted = d.api_key ? encryptSecret(d.api_key.trim()) : existing.api_key_encrypted;
    const masked = d.api_key ? maskSecretApiKey(d.api_key.trim()) : existing.api_key_masked;

    db.prepare(`
      UPDATE ai_api_keys
      SET
        label = ?,
        provider = ?,
        model = ?,
        base_url = ?,
        api_key_encrypted = ?,
        api_key_masked = ?,
        is_free_tier = ?,
        credit_limit_usd = ?,
        credit_limit_tokens = ?,
        input_price_per_1m = ?,
        output_price_per_1m = ?,
        priority = ?,
        enabled = ?,
        status = ?,
        updated_at = datetime('now')
      WHERE id = ? AND owner_id = ?
    `).run(
      d.label !== undefined ? d.label.trim() : existing.label,
      d.provider ?? existing.provider,
      d.model !== undefined ? d.model.trim() : existing.model,
      d.base_url !== undefined ? (d.base_url ? d.base_url.trim() : null) : existing.base_url,
      encrypted,
      masked,
      nextFree,
      d.credit_limit_usd ?? existing.credit_limit_usd,
      d.credit_limit_tokens !== undefined ? Math.floor(d.credit_limit_tokens) : existing.credit_limit_tokens,
      nextFree === 1 ? 0 : (d.input_price_per_1m ?? existing.input_price_per_1m),
      nextFree === 1 ? 0 : (d.output_price_per_1m ?? existing.output_price_per_1m),
      d.priority ?? existing.priority,
      nextEnabled,
      nextStatus,
      keyId,
      ownerId
    );

    const updated = db.prepare(`SELECT * FROM ai_api_keys WHERE id = ? AND owner_id = ?`).get(keyId, ownerId) as unknown as RawAiKeyRow;
    res.json({ key: mapRawKeyToRecord(updated) });
  });

  router.post('/ai-keys/:id/reset', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({ resetUsage: z.boolean().optional().default(false) });
    const parsed = schema.safeParse(req.body || {});
    const resetUsage = parsed.success && parsed.data.resetUsage;
    const keyId = String(req.params.id);
    const ownerId = req.user!.id;

    const existing = db.prepare(`SELECT id, enabled FROM ai_api_keys WHERE id = ? AND owner_id = ?`).get(keyId, ownerId) as { id: string; enabled: number } | undefined;
    if (!existing) return res.status(404).json({ error: 'API key not found' });

    if (resetUsage) {
      db.prepare(`
        UPDATE ai_api_keys
        SET status = ?, cooldown_until = NULL, last_error = NULL,
            credit_used_usd = 0, tokens_input_used = 0, tokens_output_used = 0, tokens_total_used = 0,
            requests_total = 0, requests_failed = 0, updated_at = datetime('now')
        WHERE id = ? AND owner_id = ?
      `).run(existing.enabled === 1 ? 'active' : 'disabled', keyId, ownerId);
    } else {
      db.prepare(`
        UPDATE ai_api_keys
        SET status = ?, cooldown_until = NULL, last_error = NULL, updated_at = datetime('now')
        WHERE id = ? AND owner_id = ?
      `).run(existing.enabled === 1 ? 'active' : 'disabled', keyId, ownerId);
    }

    const updated = db.prepare(`SELECT * FROM ai_api_keys WHERE id = ? AND owner_id = ?`).get(keyId, ownerId) as unknown as RawAiKeyRow;
    res.json({ key: mapRawKeyToRecord(updated) });
  });

  router.post('/ai-keys/:id/test', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const result = await testSinglePoolKey(db, req.user!.id, String(req.params.id));
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Test failed' });
    }
  });

  router.delete('/ai-keys/:id', requireAuth, (req: AuthedRequest, res) => {
    const deleted = db.prepare(`DELETE FROM ai_api_keys WHERE id = ? AND owner_id = ?`).run(String(req.params.id), req.user!.id);
    if (deleted.changes === 0) return res.status(404).json({ error: 'API key not found' });
    res.json({ ok: true });
  });

  router.get('/assistant/memories', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const memories = listAssistantMemories(db, ownerId);
    const wfCount = db
      .prepare(`SELECT COUNT(*) as cnt FROM training_workflows WHERE owner_id = ?`)
      .get(ownerId) as { cnt: number };
    res.json({ memories, workflowsCount: wfCount?.cnt || 0 });
  });

  router.post('/assistant/memories', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      trigger_phrase: z.string().min(2).max(180),
      instruction_text: z.string().min(2).max(1500),
      linked_workflow_id: z.string().optional().nullable(),
      source: z.enum(['chat_taught', 'voice_training', 'manual']).optional().default('manual'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Trigger phrase and instruction text are required' });

    const ownerId = req.user!.id;
    if (parsed.data.linked_workflow_id) {
      const wfExists = db
        .prepare(`SELECT id FROM training_workflows WHERE id = ? AND owner_id = ?`)
        .get(parsed.data.linked_workflow_id, ownerId);
      if (!wfExists) return res.status(404).json({ error: 'Linked workflow not found' });
    }

    const memory = saveAssistantMemory(db, ownerId, {
      trigger_phrase: parsed.data.trigger_phrase,
      instruction_text: parsed.data.instruction_text,
      linked_workflow_id: parsed.data.linked_workflow_id || null,
      source: parsed.data.source,
    });
    logAudit(db, ownerId, req.user!.email, 'assistant_memory_saved', 'assistant_memory', memory.id, req.ip, {
      trigger_phrase: memory.trigger_phrase,
    });
    res.status(201).json({ memory });
  });

  router.delete('/assistant/memories/:id', requireAuth, (req: AuthedRequest, res) => {
    const deleted = db
      .prepare(`DELETE FROM assistant_memories WHERE id = ? AND owner_id = ?`)
      .run(String(req.params.id), req.user!.id);
    if (deleted.changes === 0) return res.status(404).json({ error: 'Memory rule not found' });
    res.json({ ok: true });
  });

  router.post('/assistant/chat', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({ message: z.string().min(1).max(2000) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Message required' });

    const ownerId = req.user!.id;
    const counts = db
      .prepare(`
        SELECT
          (SELECT COUNT(*) FROM accounts WHERE owner_id = ?) as accounts,
          (SELECT COUNT(*) FROM tasks WHERE owner_id = ? AND status = 'pending_approval') as awaitingApproval,
          (SELECT COUNT(*) FROM tasks WHERE owner_id = ? AND status = 'completed') as completed,
          (SELECT COUNT(*) FROM assistant_memories WHERE owner_id = ?) as memories
      `)
      .get(ownerId, ownerId, ownerId, ownerId) as {
      accounts: number;
      awaitingApproval: number;
      completed: number;
      memories: number;
    };

    const contextSummary = `${counts.accounts} connected accounts, ${counts.awaitingApproval} tasks awaiting approval, ${counts.completed} completed tasks, ${counts.memories} saved Assistant Mind rules.`;
    const result = await runAssistantReasoning(db, ownerId, parsed.data.message, contextSummary);
    res.json(result);
  });

  // --- ANDROID COMPANION DEVICES ---
  router.get('/devices', requireAuth, (req: AuthedRequest, res) => {
    const devices = db
      .prepare(`SELECT id, device_name, device_model, android_version, app_version, status, permissions_granted_json, last_seen_at, created_at FROM device_registrations WHERE owner_id = ? ORDER BY created_at DESC`)
      .all(req.user!.id);
    res.json({ devices });
  });

  router.post('/devices/register', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      device_name: z.string().min(2).max(80),
      device_model: z.string().min(2).max(80),
      android_version: z.string().min(1).max(20),
      app_version: z.string().min(1).max(20).default('1.0.0'),
      permissions_granted: z.record(z.string(), z.boolean()).optional().default({}),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid Android device payload' });

    const deviceId = `dev_${generateToken(6)}`;
    const deviceToken = `and_${generateToken(24)}`;
    db.prepare(`
      INSERT INTO device_registrations (id, owner_id, device_name, device_model, android_version, app_version, auth_token_hash, status, permissions_granted_json, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'registered', ?, datetime('now'))
    `).run(
      deviceId,
      req.user!.id,
      parsed.data.device_name,
      parsed.data.device_model,
      parsed.data.android_version,
      parsed.data.app_version,
      hashToken(deviceToken),
      JSON.stringify(parsed.data.permissions_granted)
    );

    logAudit(db, req.user!.id, req.user!.email, 'android_device_registered', 'device', deviceId, req.ip);
    res.status(201).json({
      deviceId,
      deviceToken,
      wsEndpoint: `/ws?client=android&deviceId=${deviceId}&token=${deviceToken}`,
    });
  });

  router.delete('/devices/:id', requireAuth, (req: AuthedRequest, res) => {
    db.prepare(`DELETE FROM device_registrations WHERE id = ? AND owner_id = ?`).run(
      String(req.params.id),
      req.user!.id
    );
    res.json({ ok: true });
  });

  // Sync logged-in accounts from paired Android Execution APK OR Web Admin lineup
  router.post('/devices/accounts/sync', (req: AuthedRequest, res) => {
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const deviceHeader = req.headers['x-device-token'] ? String(req.headers['x-device-token']).trim() : null;

    let ownerId: string | null = null;
    let sourceDeviceId: string | null = null;
    let actor = 'apk_device';

    const deviceToken = deviceHeader || (bearer?.startsWith('and_') ? bearer : null);
    if (deviceToken) {
      const dev = db
        .prepare(`SELECT id, owner_id, device_name FROM device_registrations WHERE auth_token_hash = ?`)
        .get(hashToken(deviceToken)) as { id: string; owner_id: string; device_name: string } | undefined;
      if (!dev) return res.status(401).json({ error: 'Invalid Android device token' });
      ownerId = dev.owner_id;
      sourceDeviceId = dev.id;
      actor = dev.device_name;
      db.prepare(`UPDATE device_registrations SET status = 'online', last_seen_at = datetime('now') WHERE id = ?`).run(dev.id);
    } else if (bearer) {
      const row = db
        .prepare(`
          SELECT u.id, u.email
          FROM user_sessions s
          JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND datetime(s.expires_at) > datetime('now')
        `)
        .get(hashToken(bearer)) as { id: string; email: string } | undefined;
      if (!row) return res.status(401).json({ error: 'Invalid session token' });
      ownerId = row.id;
      actor = row.email;
    } else {
      return res.status(401).json({ error: 'Authentication or device token required' });
    }

    const schema = z.object({
      accounts: z
        .array(
          z.object({
            platform: z.string().min(2).max(40),
            username: z.string().min(2).max(80),
            display_name: z.string().min(2).max(80).optional(),
            login_status: z.enum(['logged_in', 'logged_out', 'attention_required']).optional().default('logged_in'),
          })
        )
        .min(1)
        .max(50),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Valid accounts array required', issues: parsed.error.issues });
    }

    const nowIso = new Date().toISOString();
    let created = 0;
    let updated = 0;

    for (const item of parsed.data.accounts) {
      const plat = item.platform.toLowerCase();
      const normalizedUsername = item.username.startsWith('@') ? item.username : `@${item.username}`;
      const existing = db
        .prepare(`SELECT id FROM accounts WHERE owner_id = ? AND platform = ? AND username = ?`)
        .get(ownerId, plat, normalizedUsername) as { id: string } | undefined;

      if (existing) {
        db.prepare(`
          UPDATE accounts
          SET display_name = COALESCE(?, display_name),
              login_status = ?,
              session_status = ?,
              source_device_id = COALESCE(?, source_device_id),
              last_activity_at = ?,
              updated_at = datetime('now')
          WHERE id = ?
        `).run(
          item.display_name || null,
          item.login_status,
          item.login_status === 'logged_in' ? 'active' : 'disconnected',
          sourceDeviceId,
          nowIso,
          existing.id
        );
        updated += 1;
      } else {
        const maxNum = db
          .prepare(`SELECT COALESCE(MAX(account_number), 0) as maxNum FROM accounts WHERE owner_id = ?`)
          .get(ownerId) as { maxNum: number };
        const nextNum = (maxNum?.maxNum || 0) + 1;
        const accId = `account_${String(nextNum).padStart(2, '0')}_${generateToken(3)}`;
        const displayName = item.display_name || `Account ${String(nextNum).padStart(2, '0')}`;

        db.prepare(`
          INSERT INTO accounts (id, owner_id, account_number, platform, username, display_name, login_status, session_status, source_device_id, last_activity_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          accId,
          ownerId,
          nextNum,
          plat,
          normalizedUsername,
          displayName,
          item.login_status,
          item.login_status === 'logged_in' ? 'active' : 'disconnected',
          sourceDeviceId,
          nowIso
        );

        const partition = `persist:${accId}`;
        db.prepare(`
          INSERT INTO account_sessions (id, account_id, isolation_partition, encrypted_storage_vault, last_verified_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(
          `sess_${accId}`,
          accId,
          partition,
          encryptSecret(JSON.stringify({ partition, cookies: [], localStorage: { syncedFrom: actor }, createdAt: nowIso })),
          nowIso
        );

        const defaultUrl = `https://workspace.internal/${plat}/${normalizedUsername.replace('@', '')}`;
        db.prepare(`
          INSERT INTO browser_contexts (id, account_id, worker_status, current_url, page_title, navigation_history_json, last_heartbeat_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          `ctx_${accId}`,
          accId,
          item.login_status === 'logged_in' ? 'ready' : 'idle',
          defaultUrl,
          `${displayName} Workspace`,
          JSON.stringify([{ url: defaultUrl, title: `${displayName} Workspace`, timestamp: nowIso }]),
          nowIso
        );

        db.prepare(`
          INSERT INTO task_delivery_settings (account_id, mode, custom_delay_minutes, is_paused)
          VALUES (?, 'immediately', 60, 0)
        `).run(accId);
        created += 1;
      }
    }

    ensureProviderAccountLinks(db, ownerId);

    if (created > 0) {
      db.prepare(`
        INSERT INTO notifications (id, user_id, type, title, message, related_entity_type, related_entity_id)
        VALUES (?, ?, 'account_approval_required', 'New APK accounts waiting approval', ?, 'account', ?)
      `).run(
        `notif_${generateToken(6)}`,
        ownerId,
        `${created} logged-in account(s) synced from ${actor} and are pending provider approval in Task Providers.`,
        sourceDeviceId || ownerId
      );
    }

    cache.invalidatePrefix(`dashboard:${ownerId}`);
    logAudit(db, ownerId, actor, 'accounts_synced', 'account', sourceDeviceId || ownerId, req.ip, {
      created,
      updated,
    });
    realtimeHub.broadcastToUser(ownerId, 'account:updated', { synced: created + updated });

    const accounts = buildAccountRecords(db, ownerId);
    res.status(200).json({ ok: true, created, updated, accounts });
  });

  // --- EXTERNAL TASK PROVIDERS (API KEY + ENDPOINT LINK BRIDGE) ---
  router.get('/providers/analytics', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const providerId = req.query.providerId && req.query.providerId !== 'all' ? String(req.query.providerId) : null;

    const filterSql = providerId ? 'AND t.provider_id = ?' : 'AND t.provider_id IS NOT NULL';
    const params: string[] = providerId ? [ownerId, providerId] : [ownerId];

    const summaryRow = db
      .prepare(`
        SELECT
          COUNT(*) as total_received,
          SUM(CASE WHEN t.approval_status = 'approved' THEN 1 ELSE 0 END) as approved_count,
          SUM(CASE WHEN t.status = 'completed' THEN 1 ELSE 0 END) as completed_count,
          SUM(CASE WHEN t.status = 'rejected' THEN 1 ELSE 0 END) as rejected_count,
          SUM(CASE WHEN t.status = 'skipped' THEN 1 ELSE 0 END) as skipped_count,
          SUM(CASE WHEN t.status = 'failed' THEN 1 ELSE 0 END) as failed_count,
          SUM(CASE WHEN t.status IN ('new', 'pending_approval', 'approved', 'ready', 'in_progress', 'waiting_for_next_task') THEN 1 ELSE 0 END) as pending_count,
          COALESCE(SUM(CASE WHEN t.status = 'completed' THEN t.reward_amount ELSE 0 END), 0) as total_earnings,
          COALESCE(SUM(CASE WHEN t.status IN ('new', 'pending_approval', 'approved', 'ready', 'in_progress', 'waiting_for_next_task') THEN t.reward_amount ELSE 0 END), 0) as pending_earnings,
          MAX(t.currency) as currency
        FROM tasks t
        WHERE t.owner_id = ? ${filterSql}
      `)
      .get(...params) as {
      total_received: number;
      approved_count: number;
      completed_count: number;
      rejected_count: number;
      skipped_count: number;
      failed_count: number;
      pending_count: number;
      total_earnings: number;
      pending_earnings: number;
      currency: string | null;
    };

    const perProvider = db
      .prepare(`
        SELECT
          p.id as provider_id,
          p.name as provider_name,
          p.currency,
          COUNT(t.id) as total_received,
          SUM(CASE WHEN t.approval_status = 'approved' THEN 1 ELSE 0 END) as approved_count,
          SUM(CASE WHEN t.status = 'completed' THEN 1 ELSE 0 END) as completed_count,
          SUM(CASE WHEN t.status = 'rejected' THEN 1 ELSE 0 END) as rejected_count,
          SUM(CASE WHEN t.status = 'skipped' THEN 1 ELSE 0 END) as skipped_count,
          COALESCE(SUM(CASE WHEN t.status = 'completed' THEN t.reward_amount ELSE 0 END), 0) as total_earnings
        FROM task_providers p
        LEFT JOIN tasks t ON t.provider_id = p.id
        WHERE p.owner_id = ?
        GROUP BY p.id
        ORDER BY p.created_at DESC
      `)
      .all(ownerId) as TaskProviderAnalytics['perProvider'];

    const joinTaskFilter = providerId ? 't.provider_id = ?' : 't.provider_id IS NOT NULL';
    const accParams: string[] = providerId ? [providerId, ownerId] : [ownerId];
    const perAccount = db
      .prepare(`
        SELECT
          a.id as account_id,
          a.account_number,
          a.username,
          COALESCE(a.display_name, 'Account 0' || a.account_number) as display_name,
          a.platform,
          a.login_status,
          COUNT(t.id) as received,
          SUM(CASE WHEN t.approval_status = 'approved' THEN 1 ELSE 0 END) as approved,
          SUM(CASE WHEN t.status = 'completed' THEN 1 ELSE 0 END) as completed,
          SUM(CASE WHEN t.status = 'rejected' THEN 1 ELSE 0 END) as rejected,
          SUM(CASE WHEN t.status = 'skipped' THEN 1 ELSE 0 END) as skipped,
          COALESCE(SUM(CASE WHEN t.status = 'completed' THEN t.reward_amount ELSE 0 END), 0) as earnings
        FROM accounts a
        LEFT JOIN tasks t ON t.account_id = a.id AND ${joinTaskFilter}
        WHERE a.owner_id = ?
        GROUP BY a.id
        ORDER BY a.account_number ASC
      `)
      .all(...accParams) as TaskProviderAnalytics['perAccount'];

    const recentTasks = db
      .prepare(`
        SELECT t.*, a.account_number, a.username, p.name as provider_name
        FROM tasks t
        JOIN accounts a ON a.id = t.account_id
        LEFT JOIN task_providers p ON p.id = t.provider_id
        WHERE t.owner_id = ? ${filterSql}
        ORDER BY t.received_at DESC
        LIMIT 30
      `)
      .all(...params);

    const analytics: TaskProviderAnalytics = {
      summary: {
        total_received: summaryRow.total_received || 0,
        approved_count: summaryRow.approved_count || 0,
        completed_count: summaryRow.completed_count || 0,
        rejected_count: summaryRow.rejected_count || 0,
        skipped_count: summaryRow.skipped_count || 0,
        failed_count: summaryRow.failed_count || 0,
        pending_count: summaryRow.pending_count || 0,
        total_earnings: Number((summaryRow.total_earnings || 0).toFixed(2)),
        pending_earnings: Number((summaryRow.pending_earnings || 0).toFixed(2)),
        currency: summaryRow.currency || perProvider[0]?.currency || 'BDT',
      },
      perProvider: perProvider.map((p) => ({
        ...p,
        total_received: p.total_received || 0,
        approved_count: p.approved_count || 0,
        completed_count: p.completed_count || 0,
        rejected_count: p.rejected_count || 0,
        skipped_count: p.skipped_count || 0,
        total_earnings: Number((p.total_earnings || 0).toFixed(2)),
      })),
      perAccount: perAccount.map((a) => ({
        ...a,
        received: a.received || 0,
        approved: a.approved || 0,
        completed: a.completed || 0,
        rejected: a.rejected || 0,
        skipped: a.skipped || 0,
        earnings: Number((a.earnings || 0).toFixed(2)),
      })),
      recentTasks: recentTasks as unknown as TaskProviderAnalytics['recentTasks'],
    };

    res.json(analytics);
  });

  router.get('/providers', requireAuth, (req: AuthedRequest, res) => {
    const rows = db
      .prepare(`
        SELECT id, name, api_base_url, account_sync_url, api_key_masked, auth_header_name, currency, default_reward,
               auto_fetch_next, enabled, last_sync_at, last_sync_status, last_error, created_at
        FROM task_providers
        WHERE owner_id = ?
        ORDER BY created_at DESC
      `)
      .all(req.user!.id) as Array<{
      id: string;
      name: string;
      api_base_url: string;
      account_sync_url: string | null;
      api_key_masked: string;
      auth_header_name: 'X-API-Key' | 'Authorization';
      currency: string;
      default_reward: number;
      auto_fetch_next: number;
      enabled: number;
      last_sync_at: string | null;
      last_sync_status: string | null;
      last_error: string | null;
      created_at: string;
    }>;

    res.json({
      providers: rows.map((p) => ({
        ...p,
        auto_fetch_next: p.auto_fetch_next === 1,
        enabled: p.enabled === 1,
      })),
    });
  });

  router.post('/providers', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(100),
      api_base_url: z.string().url().max(1024),
      account_sync_url: z.string().url().max(1024).optional().nullable().or(z.literal('')),
      api_key: z.string().min(4).max(512),
      auth_header_name: z.enum(['X-API-Key', 'Authorization']).optional().default('X-API-Key'),
      currency: z.string().min(2).max(10).optional().default('BDT'),
      default_reward: z.number().min(0).max(100_000).optional().default(0),
      auto_fetch_next: z.boolean().optional().default(true),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Valid provider name, HTTPS/HTTP endpoint URL, and API key are required' });
    }

    const normalizedSyncUrl = parsed.data.account_sync_url ? parsed.data.account_sync_url.trim() : null;

    if (process.env.ALLOW_LOCAL_PROVIDER_TEST !== 'true') {
      const urlCheck = await validateSafeExternalUrl(parsed.data.api_base_url);
      if (!urlCheck.ok) {
        return res.status(400).json({ error: urlCheck.reason || 'External provider URL is not allowed' });
      }
      if (normalizedSyncUrl) {
        const syncCheck = await validateSafeExternalUrl(normalizedSyncUrl);
        if (!syncCheck.ok) {
          return res.status(400).json({ error: syncCheck.reason || 'External account sync URL is not allowed' });
        }
      }
    }

    const ownerId = req.user!.id;
    const providerId = `prv_${generateToken(8)}`;
    const masked = maskApiKey(parsed.data.api_key);
    const encrypted = encryptSecret(parsed.data.api_key.trim());

    db.prepare(`
      INSERT INTO task_providers (id, owner_id, name, api_base_url, account_sync_url, api_key_encrypted, api_key_masked, auth_header_name, currency, default_reward, auto_fetch_next, enabled)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).run(
      providerId,
      ownerId,
      parsed.data.name.trim(),
      parsed.data.api_base_url.trim(),
      normalizedSyncUrl,
      encrypted,
      masked,
      parsed.data.auth_header_name,
      parsed.data.currency.toUpperCase(),
      parsed.data.default_reward,
      parsed.data.auto_fetch_next ? 1 : 0
    );

    ensureProviderAccountLinks(db, ownerId, providerId);

    const connection = await testProviderConnection(db, ownerId, providerId).catch((err) => ({
      connected: false,
      status: 'disconnected' as const,
      httpStatus: null,
      reason: err instanceof Error ? err.message : 'Initial connection verification failed',
      checkedAt: new Date().toISOString(),
    }));

    logAudit(db, ownerId, req.user!.email, 'task_provider_connected', 'provider', providerId, req.ip, {
      name: parsed.data.name,
      api_base_url: parsed.data.api_base_url,
      account_sync_url: normalizedSyncUrl,
      connectionStatus: connection.status,
    });

    const saved = db
      .prepare(
        `SELECT last_sync_at, last_sync_status, last_error, created_at FROM task_providers WHERE id = ? AND owner_id = ?`
      )
      .get(providerId, ownerId) as
      | { last_sync_at: string | null; last_sync_status: string | null; last_error: string | null; created_at: string }
      | undefined;

    res.status(201).json({
      provider: {
        id: providerId,
        name: parsed.data.name.trim(),
        api_base_url: parsed.data.api_base_url.trim(),
        account_sync_url: normalizedSyncUrl,
        api_key_masked: masked,
        auth_header_name: parsed.data.auth_header_name,
        currency: parsed.data.currency.toUpperCase(),
        default_reward: parsed.data.default_reward,
        auto_fetch_next: parsed.data.auto_fetch_next,
        enabled: true,
        last_sync_at: saved?.last_sync_at || connection.checkedAt,
        last_sync_status: saved?.last_sync_status || connection.status,
        last_error: saved?.last_error ?? connection.reason,
        created_at: saved?.created_at || new Date().toISOString(),
      },
      connection,
    });
  });

  router.put('/providers/:id', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      name: z.string().min(2).max(100).optional(),
      api_base_url: z.string().url().max(1024).optional(),
      account_sync_url: z.string().url().max(1024).optional().nullable().or(z.literal('')),
      api_key: z.string().min(4).max(512).optional(),
      auth_header_name: z.enum(['X-API-Key', 'Authorization']).optional(),
      currency: z.string().min(2).max(10).optional(),
      default_reward: z.number().min(0).max(100_000).optional(),
      auto_fetch_next: z.boolean().optional(),
      enabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid provider settings' });
    }

    const ownerId = req.user!.id;
    const providerId = String(req.params.id);
    const existing = db
      .prepare(`SELECT id, account_sync_url FROM task_providers WHERE id = ? AND owner_id = ?`)
      .get(providerId, ownerId) as { id: string; account_sync_url: string | null } | undefined;
    if (!existing) return res.status(404).json({ error: 'Provider not found' });

    const hasSyncUrlUpdate = parsed.data.account_sync_url !== undefined;
    const nextSyncUrl = hasSyncUrlUpdate
      ? parsed.data.account_sync_url
        ? parsed.data.account_sync_url.trim()
        : null
      : existing.account_sync_url;

    if (process.env.ALLOW_LOCAL_PROVIDER_TEST !== 'true') {
      if (parsed.data.api_base_url) {
        const check = await validateSafeExternalUrl(parsed.data.api_base_url);
        if (!check.ok) return res.status(400).json({ error: check.reason || 'External provider URL blocked' });
      }
      if (hasSyncUrlUpdate && nextSyncUrl) {
        const syncCheck = await validateSafeExternalUrl(nextSyncUrl);
        if (!syncCheck.ok) return res.status(400).json({ error: syncCheck.reason || 'Account sync URL blocked' });
      }
    }

    const newEncrypted = parsed.data.api_key ? encryptSecret(parsed.data.api_key.trim()) : null;
    const newMasked = parsed.data.api_key ? maskApiKey(parsed.data.api_key) : null;

    db.prepare(`
      UPDATE task_providers
      SET name = COALESCE(?, name),
          api_base_url = COALESCE(?, api_base_url),
          account_sync_url = ?,
          api_key_encrypted = COALESCE(?, api_key_encrypted),
          api_key_masked = COALESCE(?, api_key_masked),
          auth_header_name = COALESCE(?, auth_header_name),
          currency = COALESCE(?, currency),
          default_reward = COALESCE(?, default_reward),
          auto_fetch_next = COALESCE(?, auto_fetch_next),
          enabled = COALESCE(?, enabled),
          updated_at = datetime('now')
      WHERE id = ? AND owner_id = ?
    `).run(
      parsed.data.name ?? null,
      parsed.data.api_base_url ?? null,
      nextSyncUrl,
      newEncrypted,
      newMasked,
      parsed.data.auth_header_name ?? null,
      parsed.data.currency ? parsed.data.currency.toUpperCase() : null,
      parsed.data.default_reward ?? null,
      parsed.data.auto_fetch_next === undefined ? null : parsed.data.auto_fetch_next ? 1 : 0,
      parsed.data.enabled === undefined ? null : parsed.data.enabled ? 1 : 0,
      providerId,
      ownerId
    );

    const currentRow = db
      .prepare(`SELECT enabled FROM task_providers WHERE id = ? AND owner_id = ?`)
      .get(providerId, ownerId) as { enabled: number } | undefined;

    let connection = null;
    if (currentRow?.enabled === 0) {
      const checkedAt = new Date().toISOString();
      const pauseReason = 'Provider connection is paused by owner';
      db.prepare(`
        UPDATE task_providers
        SET last_sync_at = ?, last_sync_status = 'disconnected', last_error = ?, updated_at = datetime('now')
        WHERE id = ? AND owner_id = ?
      `).run(checkedAt, pauseReason, providerId, ownerId);
      connection = { connected: false, status: 'disconnected', httpStatus: null, reason: pauseReason, checkedAt };
    } else if (
      parsed.data.enabled === true ||
      parsed.data.api_key !== undefined ||
      parsed.data.api_base_url !== undefined ||
      parsed.data.auth_header_name !== undefined
    ) {
      connection = await testProviderConnection(db, ownerId, providerId).catch(() => null);
    }

    logAudit(db, ownerId, req.user!.email, 'task_provider_updated', 'provider', providerId, req.ip);
    res.json({ ok: true, connection });
  });

  router.post('/providers/:id/test-connection', requireAuth, async (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const providerId = String(req.params.id);
    const exists = db.prepare(`SELECT id FROM task_providers WHERE id = ? AND owner_id = ?`).get(providerId, ownerId);
    if (!exists) return res.status(404).json({ error: 'Provider not found' });

    try {
      const result = await testProviderConnection(db, ownerId, providerId);
      logAudit(db, ownerId, req.user!.email, 'provider_connection_tested', 'provider', providerId, req.ip, {
        status: result.status,
        httpStatus: result.httpStatus,
        reason: result.reason,
      });
      res.json({ ok: result.connected, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Connection verification failed' });
    }
  });

  router.delete('/providers/:id', requireAuth, (req: AuthedRequest, res) => {
    const resDel = db
      .prepare(`DELETE FROM task_providers WHERE id = ? AND owner_id = ?`)
      .run(String(req.params.id), req.user!.id);
    if (resDel.changes === 0) return res.status(404).json({ error: 'Provider not found' });
    logAudit(db, req.user!.id, req.user!.email, 'task_provider_deleted', 'provider', String(req.params.id), req.ip);
    res.json({ ok: true });
  });

  router.get('/providers/:id/accounts', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const providerId = String(req.params.id);
    const prov = db.prepare(`SELECT id FROM task_providers WHERE id = ? AND owner_id = ?`).get(providerId, ownerId);
    if (!prov) return res.status(404).json({ error: 'Provider not found' });

    ensureProviderAccountLinks(db, ownerId, providerId);

    const rows = db
      .prepare(`
        SELECT pa.id, pa.provider_id, p.name as provider_name, pa.account_id, a.account_number,
               a.username, COALESCE(a.display_name, 'Account 0' || a.account_number) as display_name,
               a.platform, a.login_status, COALESCE(s.isolation_partition, 'persist:' || a.id) as isolation_partition,
               pa.approval_status, pa.provider_sync_status, pa.external_account_ref,
               pa.last_synced_at, pa.last_error, pa.approved_at
        FROM provider_accounts pa
        JOIN task_providers p ON p.id = pa.provider_id
        JOIN accounts a ON a.id = pa.account_id
        LEFT JOIN account_sessions s ON s.account_id = a.id
        WHERE pa.owner_id = ? AND pa.provider_id = ?
        ORDER BY a.account_number ASC
      `)
      .all(ownerId, providerId);

    res.json({ accounts: rows });
  });

  router.post('/providers/:id/accounts/:accountId/approve', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({ manual_confirm: z.boolean().optional().default(false) });
    const parsed = schema.safeParse(req.body || {});
    const ownerId = req.user!.id;
    const providerId = String(req.params.id);
    const accountId = String(req.params.accountId);

    try {
      const result = await approveAndSyncAccountToProvider(db, ownerId, providerId, accountId, {
        approvedBy: req.user!.email,
        manualConfirm: parsed.success ? parsed.data.manual_confirm : false,
      });
      logAudit(db, ownerId, req.user!.email, 'provider_account_approved', 'provider_account', accountId, req.ip, {
        providerId,
        ...result,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Approval failed' });
    }
  });

  router.post('/providers/:id/accounts/:accountId/reject', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const providerId = String(req.params.id);
    const accountId = String(req.params.accountId);

    ensureProviderAccountLinks(db, ownerId, providerId);
    const updated = db
      .prepare(`
        UPDATE provider_accounts
        SET approval_status = 'rejected',
            provider_sync_status = 'unlinked',
            last_error = NULL,
            updated_at = datetime('now')
        WHERE owner_id = ? AND provider_id = ? AND account_id = ?
      `)
      .run(ownerId, providerId, accountId);

    if (updated.changes === 0) return res.status(404).json({ error: 'Provider account mapping not found' });

    logAudit(db, ownerId, req.user!.email, 'provider_account_rejected', 'provider_account', accountId, req.ip, {
      providerId,
    });
    realtimeHub.broadcastToUser(ownerId, 'provider:account_updated', {
      providerId,
      accountId,
      approval_status: 'rejected',
      provider_sync_status: 'unlinked',
    });

    res.json({ ok: true, approval_status: 'rejected' });
  });

  router.post('/providers/:id/pull', requireAuth, async (req: AuthedRequest, res) => {
    const schema = z.object({
      account_id: z.string().optional(),
      simulate: z.boolean().optional().default(false),
    });
    const parsed = schema.safeParse(req.body || {});
    try {
      const result = await pullTasksFromProvider(db, req.user!.id, String(req.params.id), {
        accountId: parsed.success ? parsed.data.account_id : undefined,
        simulate: parsed.success ? parsed.data.simulate : false,
      });
      logAudit(db, req.user!.id, req.user!.email, 'task_provider_pulled', 'provider', String(req.params.id), req.ip, {
        pulled: result.pulled,
        simulate: parsed.success ? parsed.data.simulate : false,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not fetch tasks from provider' });
    }
  });

  // --- CONNECTOR HUB (UPSTREAM PROVIDER <-> ADMIN HUB <-> EXECUTION APK) ---
  router.get('/connector', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    let config = db.prepare(`SELECT * FROM connector_configs WHERE owner_id = ?`).get(ownerId) as
      | {
          id: string;
          auto_relay_to_apk: number;
          sync_approved_workflows: number;
          enforce_permission_gate: number;
          downstream_apk_endpoint: string;
          last_relay_at: string | null;
          updated_at: string;
        }
      | undefined;

    if (!config) {
      db.prepare(`
        INSERT INTO connector_configs (id, owner_id, auto_relay_to_apk, sync_approved_workflows, enforce_permission_gate)
        VALUES (?, ?, 1, 1, 1)
      `).run(`conn_${ownerId}`, ownerId);
      config = db.prepare(`SELECT * FROM connector_configs WHERE owner_id = ?`).get(ownerId) as typeof config;
    }

    const integrations = db
      .prepare(`SELECT id, provider_name, api_key_prefix, callback_url, enabled FROM external_integrations WHERE owner_id = ?`)
      .all(ownerId);
    const devices = db
      .prepare(`SELECT id, device_name, device_model, android_version, status, last_seen_at FROM device_registrations WHERE owner_id = ?`)
      .all(ownerId);
    const approvedWorkflows = db
      .prepare(`SELECT id, name, target_app, status, current_version FROM training_workflows WHERE owner_id = ? AND status IN ('approved', 'active')`)
      .all(ownerId);

    res.json({
      config: {
        auto_relay_to_apk: config!.auto_relay_to_apk === 1,
        sync_approved_workflows: config!.sync_approved_workflows === 1,
        enforce_permission_gate: config!.enforce_permission_gate === 1,
        downstream_apk_endpoint: config!.downstream_apk_endpoint,
        last_relay_at: config!.last_relay_at,
      },
      integrations,
      devices,
      approvedWorkflows,
      androidOnline: realtimeHub.isAndroidOnline(ownerId),
    });
  });

  router.put('/connector', requireAuth, (req: AuthedRequest, res) => {
    const schema = z.object({
      auto_relay_to_apk: z.boolean(),
      sync_approved_workflows: z.boolean(),
      enforce_permission_gate: z.boolean(),
      downstream_apk_endpoint: z.string().min(4).max(300),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid connector configuration' });

    const ownerId = req.user!.id;
    db.prepare(`
      INSERT INTO connector_configs (id, owner_id, auto_relay_to_apk, sync_approved_workflows, enforce_permission_gate, downstream_apk_endpoint)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_id) DO UPDATE SET
        auto_relay_to_apk = excluded.auto_relay_to_apk,
        sync_approved_workflows = excluded.sync_approved_workflows,
        enforce_permission_gate = excluded.enforce_permission_gate,
        downstream_apk_endpoint = excluded.downstream_apk_endpoint,
        updated_at = datetime('now')
    `).run(
      `conn_${ownerId}`,
      ownerId,
      parsed.data.auto_relay_to_apk ? 1 : 0,
      parsed.data.sync_approved_workflows ? 1 : 0,
      parsed.data.enforce_permission_gate ? 1 : 0,
      parsed.data.downstream_apk_endpoint
    );

    logAudit(db, ownerId, req.user!.email, 'connector_updated', 'connector', ownerId, req.ip, parsed.data);
    res.json({ ok: true });
  });

  router.post('/connector/relay-test', requireAuth, (req: AuthedRequest, res) => {
    const ownerId = req.user!.id;
    const nowIso = new Date().toISOString();
    db.prepare(`UPDATE connector_configs SET last_relay_at = ? WHERE owner_id = ?`).run(nowIso, ownerId);

    const workflows = db
      .prepare(`SELECT id, name, target_app, current_version FROM training_workflows WHERE owner_id = ? AND status IN ('approved', 'active')`)
      .all(ownerId);

    realtimeHub.broadcastToUser(ownerId, 'connector:sync_bundle', {
      type: 'workflow_and_task_relay_ping',
      workflowsCount: workflows.length,
      timestamp: nowIso,
    });

    logAudit(db, ownerId, req.user!.email, 'connector_relay_tested', 'connector', ownerId, req.ip, {
      workflowsSynced: workflows.length,
      androidOnline: realtimeHub.isAndroidOnline(ownerId),
    });

    res.json({
      ok: true,
      relayedAt: nowIso,
      workflowsSynced: workflows.length,
      androidOnline: realtimeHub.isAndroidOnline(ownerId),
    });
  });

  // --- FULL SOURCE CODE ZIP EXPORT ---
  router.get('/export-source.zip', requireAuth, (req: AuthedRequest, res) => {
    try {
      const buffer = buildSourceArchiveBuffer(process.cwd());
      logAudit(db, req.user!.id, req.user!.email, 'source_archive_downloaded', 'system', null, req.ip, {
        bytes: buffer.length,
      });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="ai-automation-platform-source.zip"');
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to package source archive' });
    }
  });

  // --- SECURITY & AUDIT LOGS ---
  router.get('/audit-logs', requireAuth, (req: AuthedRequest, res) => {
    const logs = db
      .prepare(`SELECT * FROM audit_logs WHERE owner_id = ? OR owner_id IS NULL ORDER BY created_at DESC LIMIT 100`)
      .all(req.user!.id);
    res.json({ logs });
  });

  // --- OPENAPI SPECIFICATION ---
  router.get('/openapi.json', (_req, res) => {
    res.json({
      openapi: '3.1.0',
      info: {
        title: 'AI Automation Platform API',
        version: '1.0.0',
        description: 'Cloud-based multi-account orchestration, isolated browser workers, external task webhook intake, universal live training, and permission governance.',
      },
      paths: {
        '/api/auth/setup': { post: { summary: 'Initialize first-run owner account' } },
        '/api/auth/login': { post: { summary: 'Authenticate owner and issue Bearer session token' } },
        '/api/dashboard': { get: { summary: 'Retrieve real-time aggregated metrics and timeline' } },
        '/api/accounts': { get: { summary: 'List isolated accounts' }, post: { summary: 'Create isolated account workspace' } },
        '/api/browser/{accountId}/navigate': { post: { summary: 'Navigate isolated account worker safely' } },
        '/api/webhooks/tasks': { post: { summary: 'Idempotent external task intake webhook (HMAC / API Key)' } },
        '/api/webhooks/tasks/batch': { post: { summary: 'Concurrent multi-account task intake' } },
        '/api/tasks': { get: { summary: 'Paginated multi-account task list' } },
        '/api/tasks/{id}/approve': { post: { summary: 'Approve task for workspace execution' } },
        '/api/tasks/{id}/complete': { post: { summary: 'Confirm auditable task completion and auto-fetch next provider task' } },
        '/api/tasks/{id}/skip': { post: { summary: 'Skip task and optionally auto-fetch replacement task from linked provider' } },
        '/api/providers': { get: { summary: 'List connected external provider APIs (masked keys)' }, post: { summary: 'Connect external task provider link & API key' } },
        '/api/providers/{id}/test-connection': { post: { summary: 'Verify live API key & endpoint connectivity and return disconnect reason' } },
        '/api/providers/{id}/pull': { post: { summary: 'Pull distinct per-account tasks for logged-in accounts' } },
        '/api/providers/analytics': { get: { summary: 'Per-API-key task metrics, skip/reject counts, and earnings breakdown' } },
        '/api/permissions': { get: { summary: 'List 3-level permission policies' }, put: { summary: 'Update & validate policy' } },
        '/api/permissions/emergency-stop': { post: { summary: 'Engage or clear global emergency stop' } },
        '/api/training/sessions': { post: { summary: 'Start live screen & voice training session' } },
        '/api/workflows/import': { post: { summary: 'Validate & import versioned workflow JSON package' } },
        '/api/devices/register': { post: { summary: 'Register Android companion APK device' } },
        '/api/devices/accounts/sync': { post: { summary: 'Sync logged-in multi-account lineup from Android Execution APK' } },
      },
    });
  });

  return router;
}
