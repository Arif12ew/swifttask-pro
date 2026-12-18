import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { generateToken } from '../../server/crypto.ts';
import type { DeliveryMode } from '../../packages/shared-types/index.ts';
import { cache } from '../cache.ts';
import { realtimeHub } from '../realtime.ts';

export const IncomingTaskSchema = z.object({
  external_task_id: z.string().min(1).max(128),
  platform: z.string().min(1).max(40),
  account_id: z.string().min(1).max(128),
  url: z.string().min(1).max(2048),
  title: z.string().min(1).max(240),
  description: z.string().max(4000).optional().default(''),
  task_type: z.string().min(1).max(64).optional().default('manual_review'),
  provider_id: z.string().max(128).optional().nullable(),
  reward_amount: z.number().min(0).max(1_000_000).optional(),
  currency: z.string().min(1).max(12).optional(),
  scheduled_for: z.string().optional().nullable(),
  external_schedule_note: z.string().max(500).optional(),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
});

export type IncomingTaskInput = z.infer<typeof IncomingTaskSchema>;

export function computeNextExpectedTimestamp(mode: DeliveryMode, customMinutes = 60): string | null {
  const now = Date.now();
  switch (mode) {
    case 'immediately':
      return new Date(now).toISOString();
    case '1_day':
      return new Date(now + 86_400_000).toISOString();
    case '2_days':
      return new Date(now + 2 * 86_400_000).toISOString();
    case '3_days':
      return new Date(now + 3 * 86_400_000).toISOString();
    case 'custom':
      return new Date(now + Math.max(1, customMinutes) * 60_000).toISOString();
    case 'external_controlled':
    case 'paused':
    default:
      return null;
  }
}

export function ingestExternalTask(
  db: DatabaseSync,
  ownerId: string,
  payload: IncomingTaskInput,
  options: {
    integrationId?: string | null;
    providerId?: string | null;
    defaultReward?: number;
    defaultCurrency?: string;
    signatureValid: boolean;
  }
): { accepted: boolean; duplicate: boolean; taskId: string; accountId: string } {
  // 1. Idempotency check
  const existingWebhook = db
    .prepare(`SELECT id, external_task_id FROM external_webhooks WHERE idempotency_key = ?`)
    .get(payload.external_task_id) as { id: string; external_task_id: string } | undefined;

  const existingTask = db
    .prepare(`SELECT id, account_id FROM tasks WHERE external_task_id = ?`)
    .get(payload.external_task_id) as { id: string; account_id: string } | undefined;

  if (existingWebhook || existingTask) {
    return {
      accepted: true,
      duplicate: true,
      taskId: existingTask?.id || '',
      accountId: existingTask?.account_id || payload.account_id,
    };
  }

  // 2. Verify exact target account ownership (never assign to arbitrary account)
  const targetAccount = db
    .prepare(`
      SELECT a.id, a.account_number, a.username, d.is_paused
      FROM accounts a
      LEFT JOIN task_delivery_settings d ON d.account_id = a.id
      WHERE a.owner_id = ? AND (a.id = ? OR a.username = ? OR ('account_0' || a.account_number) = ?)
    `)
    .get(ownerId, payload.account_id, payload.account_id, payload.account_id) as
    | { id: string; account_number: number; username: string; is_paused: number | null }
    | undefined;

  if (!targetAccount) {
    db.prepare(`
      INSERT INTO external_webhooks (id, integration_id, external_task_id, idempotency_key, signature_valid, status, payload_json, error_message)
      VALUES (?, ?, ?, ?, ?, 'rejected', ?, ?)
    `).run(
      `wh_${generateToken(8)}`,
      options.integrationId || null,
      payload.external_task_id,
      payload.external_task_id,
      options.signatureValid ? 1 : 0,
      JSON.stringify(payload),
      `Unknown target account: ${payload.account_id}`
    );
    throw new Error(`Target account "${payload.account_id}" not found`);
  }

  const taskId = `task_${generateToken(8)}`;
  const nowIso = new Date().toISOString();
  const status = targetAccount.is_paused === 1 ? 'waiting_for_next_task' : 'pending_approval';

  const maxQueue = db
    .prepare(`SELECT COALESCE(MAX(queue_position), 0) as maxPos FROM task_assignments WHERE account_id = ?`)
    .get(targetAccount.id) as { maxPos: number };

  const resolvedProviderId = payload.provider_id ?? options.providerId ?? null;
  const resolvedReward =
    typeof payload.reward_amount === 'number' ? payload.reward_amount : options.defaultReward ?? 0;
  const resolvedCurrency = payload.currency || options.defaultCurrency || 'BDT';

  db.prepare(`
    INSERT INTO tasks (id, owner_id, external_task_id, provider_id, account_id, platform, title, description, target_url, task_type, status, approval_status, reward_amount, currency, scheduled_for, received_at, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)
  `).run(
    taskId,
    ownerId,
    payload.external_task_id,
    resolvedProviderId,
    targetAccount.id,
    payload.platform,
    payload.title,
    payload.description,
    payload.url,
    payload.task_type,
    status,
    resolvedReward,
    resolvedCurrency,
    payload.scheduled_for || null,
    nowIso,
    JSON.stringify(payload.metadata || {})
  );

  db.prepare(`
    INSERT INTO task_assignments (id, task_id, account_id, queue_position, isolated_context_id)
    VALUES (?, ?, ?, ?, ?)
  `).run(`assign_${taskId}`, taskId, targetAccount.id, (maxQueue?.maxPos || 0) + 1, `ctx_${targetAccount.id}`);

  db.prepare(`
    INSERT INTO task_events (id, task_id, account_id, event_type, actor, detail)
    VALUES (?, ?, ?, 'received', 'external_webhook', ?)
  `).run(`evt_${generateToken(8)}`, taskId, targetAccount.id, `Received external task ${payload.external_task_id}`);

  db.prepare(`
    INSERT INTO external_webhooks (id, integration_id, external_task_id, idempotency_key, signature_valid, status, payload_json)
    VALUES (?, ?, ?, ?, ?, 'accepted', ?)
  `).run(
    `wh_${generateToken(8)}`,
    options.integrationId || null,
    payload.external_task_id,
    payload.external_task_id,
    options.signatureValid ? 1 : 0,
    JSON.stringify(payload)
  );

  if (payload.external_schedule_note || payload.scheduled_for) {
    db.prepare(`
      UPDATE task_delivery_settings
      SET next_expected_at = COALESCE(?, next_expected_at),
          external_schedule_note = COALESCE(?, external_schedule_note),
          updated_at = datetime('now')
      WHERE account_id = ?
    `).run(payload.scheduled_for || null, payload.external_schedule_note || null, targetAccount.id);
  }

  db.prepare(`
    INSERT INTO notifications (id, user_id, type, title, message, related_entity_type, related_entity_id)
    VALUES (?, ?, 'task_arrived', ?, ?, 'task', ?)
  `).run(
    `notif_${generateToken(6)}`,
    ownerId,
    `New task for Account 0${targetAccount.account_number}`,
    `"${payload.title}" arrived for ${targetAccount.username} and is awaiting approval.`,
    taskId
  );

  cache.invalidatePrefix(`dashboard:${ownerId}`);
  realtimeHub.broadcastToUser(ownerId, 'task:created', {
    id: taskId,
    account_id: targetAccount.id,
    isolation_partition: `persist:${targetAccount.id}`,
    target_url: payload.url,
    platform: payload.platform,
    title: payload.title,
    status,
  });

  return { accepted: true, duplicate: false, taskId, accountId: targetAccount.id };
}

export function scheduleNextTaskWindowAfterCompletion(db: DatabaseSync, ownerId: string, accountId: string, completedTaskId: string) {
  const settings = db
    .prepare(`SELECT * FROM task_delivery_settings WHERE account_id = ?`)
    .get(accountId) as
    | {
        account_id: string;
        mode: DeliveryMode;
        custom_delay_minutes: number;
        is_paused: number;
      }
    | undefined;

  if (!settings || settings.is_paused === 1 || settings.mode === 'paused') {
    return { nextExpectedAt: null, mode: 'paused' };
  }

  const nextExpectedAt = computeNextExpectedTimestamp(settings.mode, settings.custom_delay_minutes);
  db.prepare(`UPDATE task_delivery_settings SET next_expected_at = ?, updated_at = datetime('now') WHERE account_id = ?`).run(
    nextExpectedAt,
    accountId
  );

  if (nextExpectedAt) {
    db.prepare(`
      INSERT INTO scheduled_jobs (id, job_type, account_id, payload_json, run_at, status)
      VALUES (?, 'delivery_window_ready', ?, ?, ?, 'pending')
    `).run(
      `job_${generateToken(8)}`,
      accountId,
      JSON.stringify({ ownerId, completedTaskId, mode: settings.mode }),
      nextExpectedAt
    );
  }

  return { nextExpectedAt, mode: settings.mode };
}

let schedulerTimer: NodeJS.Timeout | null = null;

export function startPersistentScheduler(db: DatabaseSync) {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    try {
      const dueJobs = db
        .prepare(`SELECT * FROM scheduled_jobs WHERE status = 'pending' AND datetime(run_at) <= datetime('now') LIMIT 20`)
        .all() as Array<{ id: string; job_type: string; account_id: string; payload_json: string }>;

      for (const job of dueJobs) {
        const payload = JSON.parse(job.payload_json) as { ownerId?: string; mode?: string };
        db.prepare(`UPDATE scheduled_jobs SET status = 'completed' WHERE id = ?`).run(job.id);
        if (payload.ownerId && job.job_type === 'delivery_window_ready') {
          db.prepare(`
            INSERT INTO notifications (id, user_id, type, title, message, related_entity_type, related_entity_id)
            VALUES (?, ?, 'delivery_window', 'Account ready for next external task', ?, 'account', ?)
          `).run(
            `notif_${generateToken(6)}`,
            payload.ownerId,
            `Delivery window (${payload.mode || 'scheduled'}) elapsed for ${job.account_id}. Ready to receive next external task.`,
            job.account_id
          );
          realtimeHub.broadcastToUser(payload.ownerId, 'delivery:ready', { accountId: job.account_id });
        }
      }
    } catch {
      // Keep background scheduler resilient
    }
  }, 15_000);
  schedulerTimer.unref();
}
