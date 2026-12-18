import type { DatabaseSync } from 'node:sqlite';
import { decryptSecret, generateToken } from '../../server/crypto.ts';
import { validateSafeExternalUrl } from '../browser-workers/workerManager.ts';
import { ingestExternalTask } from './scheduler.ts';
import { realtimeHub } from '../realtime.ts';

export function maskApiKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}••••${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 4)}••••••${trimmed.slice(-4)}`;
}

interface ProviderRow {
  id: string;
  owner_id: string;
  name: string;
  api_base_url: string;
  account_sync_url: string | null;
  api_key_encrypted: string;
  api_key_masked: string;
  auth_header_name: 'X-API-Key' | 'Authorization';
  currency: string;
  default_reward: number;
  auto_fetch_next: number;
  enabled: number;
}

interface ReadyAccountRow {
  id: string;
  account_number: number;
  platform: string;
  username: string;
  display_name: string | null;
  login_status: string;
  isolation_partition: string;
  is_paused: number | null;
  mode: string | null;
}

interface ExternalRawTask {
  external_task_id?: string;
  id?: string | number;
  task_id?: string | number;
  platform?: string;
  account_id?: string;
  username?: string;
  url?: string;
  target_url?: string;
  link?: string;
  title?: string;
  name?: string;
  description?: string;
  instructions?: string;
  task_type?: string;
  reward_amount?: number | string;
  reward?: number | string;
  payout?: number | string;
  currency?: string;
  scheduled_for?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Ensures every account owned by `ownerId` has a tracking record in `provider_accounts`
 * for the specified provider (or all active providers), starting in `pending` approval state.
 */
export function ensureProviderAccountLinks(db: DatabaseSync, ownerId: string, providerId?: string) {
  const providers = providerId
    ? (db.prepare(`SELECT id FROM task_providers WHERE owner_id = ? AND id = ?`).all(ownerId, providerId) as Array<{ id: string }>)
    : (db.prepare(`SELECT id FROM task_providers WHERE owner_id = ?`).all(ownerId) as Array<{ id: string }>);

  if (providers.length === 0) return;

  const accounts = db
    .prepare(`SELECT id FROM accounts WHERE owner_id = ?`)
    .all(ownerId) as Array<{ id: string }>;

  const insert = db.prepare(`
    INSERT OR IGNORE INTO provider_accounts (id, owner_id, provider_id, account_id, approval_status, provider_sync_status)
    VALUES (?, ?, ?, ?, 'pending', 'unlinked')
  `);

  for (const p of providers) {
    for (const a of accounts) {
      insert.run(`pa_${generateToken(8)}`, ownerId, p.id, a.id);
    }
  }
}

/**
 * Approves an account inside SwiftTask Pro and pushes it automatically to the external provider
 * website (via `account_sync_url` + API Key) when configured, or marks it confirmed manually.
 */
export async function approveAndSyncAccountToProvider(
  db: DatabaseSync,
  ownerId: string,
  providerId: string,
  accountId: string,
  opts: {
    approvedBy: string;
    manualConfirm?: boolean;
    allowLocalTest?: boolean;
  }
): Promise<{
  ok: boolean;
  approval_status: 'approved';
  provider_sync_status: 'synced' | 'failed';
  syncedRemotely: boolean;
  external_account_ref: string | null;
  error: string | null;
}> {
  const provider = db
    .prepare(`SELECT * FROM task_providers WHERE id = ? AND owner_id = ?`)
    .get(providerId, ownerId) as ProviderRow | undefined;
  if (!provider) {
    throw new Error('Task provider not found');
  }

  const acc = db
    .prepare(`
      SELECT a.id, a.account_number, a.platform, a.username, a.display_name, a.login_status,
             COALESCE(s.isolation_partition, 'persist:' || a.id) as isolation_partition
      FROM accounts a
      LEFT JOIN account_sessions s ON s.account_id = a.id
      WHERE a.id = ? AND a.owner_id = ?
    `)
    .get(accountId, ownerId) as
    | {
        id: string;
        account_number: number;
        platform: string;
        username: string;
        display_name: string | null;
        login_status: string;
        isolation_partition: string;
      }
    | undefined;
  if (!acc) {
    throw new Error('Account not found');
  }

  ensureProviderAccountLinks(db, ownerId, providerId);

  const nowIso = new Date().toISOString();
  db.prepare(`
    UPDATE provider_accounts
    SET approval_status = 'approved',
        approved_by = ?,
        approved_at = ?,
        updated_at = datetime('now')
    WHERE provider_id = ? AND account_id = ? AND owner_id = ?
  `).run(opts.approvedBy, nowIso, providerId, accountId, ownerId);

  const shouldPushRemote = Boolean(provider.account_sync_url && provider.account_sync_url.trim()) && !opts.manualConfirm;

  if (!shouldPushRemote) {
    db.prepare(`
      UPDATE provider_accounts
      SET provider_sync_status = 'synced',
          external_account_ref = COALESCE(external_account_ref, ?),
          last_synced_at = ?,
          last_error = NULL,
          updated_at = datetime('now')
      WHERE provider_id = ? AND account_id = ?
    `).run(acc.username, nowIso, providerId, accountId);

    realtimeHub.broadcastToUser(ownerId, 'provider:account_updated', {
      providerId,
      accountId,
      approval_status: 'approved',
      provider_sync_status: 'synced',
    });

    return {
      ok: true,
      approval_status: 'approved',
      provider_sync_status: 'synced',
      syncedRemotely: false,
      external_account_ref: acc.username,
      error: null,
    };
  }

  const syncUrl = provider.account_sync_url!.trim();
  const allowLocal = opts.allowLocalTest || process.env.ALLOW_LOCAL_PROVIDER_TEST === 'true';
  if (!allowLocal) {
    const check = await validateSafeExternalUrl(syncUrl);
    if (!check.ok) {
      const reason = check.reason || 'Provider account sync URL is not permitted';
      db.prepare(`
        UPDATE provider_accounts
        SET provider_sync_status = 'failed', last_error = ?, updated_at = datetime('now')
        WHERE provider_id = ? AND account_id = ?
      `).run(reason, providerId, accountId);
      return {
        ok: false,
        approval_status: 'approved',
        provider_sync_status: 'failed',
        syncedRemotely: false,
        external_account_ref: null,
        error: reason,
      };
    }
  }

  const apiKey = decryptSecret(provider.api_key_encrypted) || '';
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'AIAutomationPlatform-ProviderBridge/1.0',
  };
  if (provider.auth_header_name === 'Authorization') {
    headers.Authorization = apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`;
  } else {
    headers['X-API-Key'] = apiKey;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(syncUrl, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        action: 'approve_account',
        provider_id: provider.id,
        account_id: acc.id,
        account_number: acc.account_number,
        platform: acc.platform,
        username: acc.username,
        display_name: acc.display_name || `Account ${String(acc.account_number).padStart(2, '0')}`,
        login_status: acc.login_status,
        isolation_partition: acc.isolation_partition,
      }),
    });

    if (!resp.ok) {
      const bodyTxt = await resp.text().catch(() => '');
      throw new Error(`Provider returned HTTP ${resp.status}${bodyTxt ? `: ${bodyTxt.slice(0, 140)}` : ''}`);
    }

    let ref = acc.username;
    try {
      const data = (await resp.json()) as Record<string, unknown>;
      if (data && (data.account_ref || data.external_account_id || data.id)) {
        ref = String(data.account_ref || data.external_account_id || data.id);
      }
    } catch {
      // Non-JSON 200 OK is still accepted as confirmed
    }

    db.prepare(`
      UPDATE provider_accounts
      SET provider_sync_status = 'synced',
          external_account_ref = ?,
          last_synced_at = ?,
          last_error = NULL,
          updated_at = datetime('now')
      WHERE provider_id = ? AND account_id = ?
    `).run(ref, nowIso, providerId, accountId);

    realtimeHub.broadcastToUser(ownerId, 'provider:account_updated', {
      providerId,
      accountId,
      approval_status: 'approved',
      provider_sync_status: 'synced',
      external_account_ref: ref,
    });

    return {
      ok: true,
      approval_status: 'approved',
      provider_sync_status: 'synced',
      syncedRemotely: true,
      external_account_ref: ref,
      error: null,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Remote provider sync failed';
    db.prepare(`
      UPDATE provider_accounts
      SET provider_sync_status = 'failed', last_error = ?, updated_at = datetime('now')
      WHERE provider_id = ? AND account_id = ?
    `).run(errMsg.slice(0, 350), providerId, accountId);

    return {
      ok: false,
      approval_status: 'approved',
      provider_sync_status: 'failed',
      syncedRemotely: false,
      external_account_ref: null,
      error: errMsg,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function pullTasksFromProvider(
  db: DatabaseSync,
  ownerId: string,
  providerId: string,
  opts: {
    accountId?: string;
    simulate?: boolean;
    allowLocalTest?: boolean;
  } = {}
): Promise<{
  ok: boolean;
  pulled: number;
  skippedAccounts: number;
  tasks: Array<{ taskId: string; accountId: string; duplicate: boolean }>;
  message: string;
}> {
  const provider = db
    .prepare(`SELECT * FROM task_providers WHERE id = ? AND owner_id = ?`)
    .get(providerId, ownerId) as ProviderRow | undefined;

  if (!provider) {
    throw new Error('Task provider connection not found');
  }
  if (provider.enabled !== 1) {
    throw new Error(`Provider "${provider.name}" is currently paused`);
  }

  ensureProviderAccountLinks(db, ownerId, provider.id);

  // Strict gate: only logged-in accounts that are owner-approved AND synced/confirmed on this provider
  const approvedLoggedIn = db
    .prepare(`
      SELECT a.id, a.account_number, a.platform, a.username, a.display_name, a.login_status,
             COALESCE(s.isolation_partition, 'persist:' || a.id) as isolation_partition,
             d.is_paused, d.mode
      FROM accounts a
      JOIN provider_accounts pa ON pa.account_id = a.id AND pa.provider_id = ?
      LEFT JOIN account_sessions s ON s.account_id = a.id
      LEFT JOIN task_delivery_settings d ON d.account_id = a.id
      WHERE a.owner_id = ?
        AND a.login_status = 'logged_in'
        AND pa.approval_status = 'approved'
        AND pa.provider_sync_status = 'synced'
      ORDER BY a.account_number ASC
    `)
    .all(provider.id, ownerId) as unknown as ReadyAccountRow[];

  const scopedLoggedIn = opts.accountId
    ? approvedLoggedIn.filter((a) => a.id === opts.accountId)
    : approvedLoggedIn;

  if (scopedLoggedIn.length === 0) {
    const msg = opts.accountId
      ? 'Target account is either logged out, pending approval, or not synced with this provider.'
      : 'No logged-in, owner-approved & provider-synced accounts available yet. Approve accounts below first.';
    return { ok: true, pulled: 0, skippedAccounts: 0, tasks: [], message: msg };
  }

  // Determine which approved accounts are free (no open active task & not paused)
  const openTaskRows = db
    .prepare(`
      SELECT DISTINCT account_id
      FROM tasks
      WHERE owner_id = ? AND status IN ('new', 'pending_approval', 'approved', 'ready', 'in_progress')
    `)
    .all(ownerId) as Array<{ account_id: string }>;

  const busyAccountIds = new Set(openTaskRows.map((r) => r.account_id));
  const readyAccounts = scopedLoggedIn.filter(
    (a) => a.is_paused !== 1 && a.mode !== 'paused' && !busyAccountIds.has(a.id)
  );
  const skippedAccounts = scopedLoggedIn.length - readyAccounts.length;

  if (readyAccounts.length === 0) {
    return {
      ok: true,
      pulled: 0,
      skippedAccounts,
      tasks: [],
      message: 'All approved accounts already have active open tasks or are paused.',
    };
  }

  const ingested: Array<{ taskId: string; accountId: string; duplicate: boolean }> = [];

  try {
    if (opts.simulate) {
      for (const acc of readyAccounts) {
        const extId = `prv_${generateToken(6)}_${acc.id}`;
        const label = acc.display_name || `Account ${String(acc.account_number).padStart(2, '0')}`;
        const res = ingestExternalTask(
          db,
          ownerId,
          {
            external_task_id: extId,
            platform: acc.platform,
            account_id: acc.id,
            url: `https://example.com/provider/${provider.id}/${acc.id}`,
            title: `${provider.name} · Task for ${label}`,
            description: `Isolated in-app WebView task from ${provider.name} for ${acc.username} (${acc.isolation_partition}).`,
            task_type: 'manual_review',
            provider_id: provider.id,
            reward_amount: provider.default_reward,
            currency: provider.currency,
            metadata: {
              source: 'provider_simulation',
              providerName: provider.name,
              isolation_partition: acc.isolation_partition,
            },
          },
          {
            providerId: provider.id,
            defaultReward: provider.default_reward,
            defaultCurrency: provider.currency,
            signatureValid: true,
          }
        );
        ingested.push({ taskId: res.taskId, accountId: res.accountId, duplicate: res.duplicate });
      }
    } else {
      const allowLocal = opts.allowLocalTest || process.env.ALLOW_LOCAL_PROVIDER_TEST === 'true';
      if (!allowLocal) {
        const check = await validateSafeExternalUrl(provider.api_base_url);
        if (!check.ok) {
          throw new Error(check.reason || 'Provider endpoint URL is not permitted');
        }
      }

      const apiKey = decryptSecret(provider.api_key_encrypted) || '';
      if (!apiKey) {
        throw new Error('Stored provider API key could not be decrypted');
      }

      const headers: Record<string, string> = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'AIAutomationPlatform-ProviderBridge/1.0',
      };
      if (provider.auth_header_name === 'Authorization') {
        headers.Authorization = apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}`;
      } else {
        headers['X-API-Key'] = apiKey;
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);
      let resp: globalThis.Response;
      try {
        resp = await fetch(provider.api_base_url, {
          method: 'POST',
          headers,
          signal: controller.signal,
          body: JSON.stringify({
            provider_id: provider.id,
            accounts: readyAccounts.map((a) => ({
              account_id: a.id,
              account_number: a.account_number,
              username: a.username,
              platform: a.platform,
              isolation_partition: a.isolation_partition,
            })),
            requested_count: readyAccounts.length,
          }),
        });

        if (resp.status === 405 || resp.status === 501) {
          const url = new URL(provider.api_base_url);
          url.searchParams.set('count', String(readyAccounts.length));
          url.searchParams.set('accounts', readyAccounts.map((a) => a.username).join(','));
          resp = await fetch(url.toString(), {
            method: 'GET',
            headers: {
              Accept: 'application/json',
              ...(provider.auth_header_name === 'Authorization'
                ? { Authorization: headers.Authorization }
                : { 'X-API-Key': headers['X-API-Key'] }),
            },
            signal: controller.signal,
          });
        }
      } finally {
        clearTimeout(timeoutId);
      }

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new Error(`Provider API returned HTTP ${resp.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`);
      }

      const json = (await resp.json()) as Record<string, unknown> | ExternalRawTask[];
      let rawItems: ExternalRawTask[] = [];
      if (Array.isArray(json)) {
        rawItems = json;
      } else if (json && Array.isArray(json.tasks)) {
        rawItems = json.tasks as ExternalRawTask[];
      } else if (json && Array.isArray(json.data)) {
        rawItems = json.data as ExternalRawTask[];
      } else if (json && Array.isArray(json.items)) {
        rawItems = json.items as ExternalRawTask[];
      } else if (json && typeof json === 'object' && (json.title || json.url || json.target_url)) {
        rawItems = [json as ExternalRawTask];
      }

      // Assign strictly one distinct task per approved logged-in account
      const assignedAccounts = new Set<string>();
      for (const raw of rawItems) {
        if (assignedAccounts.size >= readyAccounts.length) break;

        let targetAcc: ReadyAccountRow | undefined;
        if (raw.account_id || raw.username) {
          targetAcc = readyAccounts.find(
            (a) =>
              !assignedAccounts.has(a.id) &&
              (a.id === raw.account_id ||
                a.username === raw.username ||
                a.username === raw.account_id ||
                `account_0${a.account_number}` === raw.account_id)
          );
        }
        if (!targetAcc) {
          targetAcc = readyAccounts.find((a) => !assignedAccounts.has(a.id));
        }
        if (!targetAcc) continue;

        assignedAccounts.add(targetAcc.id);
        const extId = String(raw.external_task_id || raw.task_id || raw.id || `prv_${generateToken(6)}_${targetAcc.id}`);
        const rewardVal = Number(raw.reward_amount ?? raw.reward ?? raw.payout ?? provider.default_reward);
        const resolvedReward = Number.isFinite(rewardVal) && rewardVal >= 0 ? rewardVal : provider.default_reward;
        const resolvedUrl = String(raw.url || raw.target_url || raw.link || 'https://example.com');
        const resolvedTitle = String(
          raw.title || raw.name || `${provider.name} Task for ${targetAcc.display_name || targetAcc.username}`
        ).slice(0, 230);

        const res = ingestExternalTask(
          db,
          ownerId,
          {
            external_task_id: extId,
            platform: String(raw.platform || targetAcc.platform || 'web'),
            account_id: targetAcc.id,
            url: resolvedUrl,
            title: resolvedTitle,
            description: String(
              raw.description || raw.instructions || `Fetched from ${provider.name} for ${targetAcc.username}.`
            ).slice(0, 3900),
            task_type: String(raw.task_type || 'manual_review'),
            provider_id: provider.id,
            reward_amount: resolvedReward,
            currency: String(raw.currency || provider.currency || 'BDT'),
            scheduled_for: raw.scheduled_for || null,
            metadata: {
              ...(raw.metadata || {}),
              providerId: provider.id,
              providerName: provider.name,
              isolation_partition: targetAcc.isolation_partition,
            },
          },
          {
            providerId: provider.id,
            defaultReward: provider.default_reward,
            defaultCurrency: provider.currency,
            signatureValid: true,
          }
        );
        ingested.push({ taskId: res.taskId, accountId: res.accountId, duplicate: res.duplicate });
      }
    }

    const newCount = ingested.filter((i) => !i.duplicate).length;
    db.prepare(`
      UPDATE task_providers
      SET last_sync_at = datetime('now'), last_sync_status = 'connected', last_error = NULL, updated_at = datetime('now')
      WHERE id = ?
    `).run(provider.id);

    realtimeHub.broadcastToUser(ownerId, 'provider:synced', {
      providerId: provider.id,
      pulled: newCount,
    });

    return {
      ok: true,
      pulled: newCount,
      skippedAccounts,
      tasks: ingested,
      message:
        newCount > 0
          ? `Assigned ${newCount} separate task(s) across ${newCount} approved account(s).`
          : 'Provider returned no new unassigned tasks for approved accounts.',
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Provider sync failed';
    db.prepare(`
      UPDATE task_providers
      SET last_sync_at = datetime('now'), last_sync_status = 'disconnected', last_error = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(errMsg.slice(0, 400), provider.id);
    throw err;
  }
}

function formatConnectionError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'AbortError' || /abort/i.test(err.message)) {
      return 'Connection timed out after 6s — external provider server did not respond';
    }
    const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code) {
      if (cause.code === 'ECONNREFUSED') {
        return 'Connection refused by provider host (ECONNREFUSED) — server offline or port closed';
      }
      if (cause.code === 'ENOTFOUND') {
        return 'Provider domain could not be resolved (DNS ENOTFOUND) — check endpoint URL';
      }
      if (cause.code === 'ECONNRESET') {
        return 'Connection reset unexpectedly by provider server (ECONNRESET)';
      }
      if (cause.code === 'ETIMEDOUT') {
        return 'Network timeout while reaching provider server (ETIMEDOUT)';
      }
      return `Network error (${cause.code}): ${cause.message || err.message}`;
    }
    return err.message;
  }
  return 'Unknown connection failure';
}

/**
 * Verifies live reachability & API key authentication against the connected external provider.
 * Always updates `last_sync_status` ('connected' | 'disconnected'), `last_sync_at`, and `last_error`.
 */
export async function testProviderConnection(
  db: DatabaseSync,
  ownerId: string,
  providerId: string,
  opts: { allowLocalTest?: boolean } = {}
): Promise<{
  connected: boolean;
  status: 'connected' | 'disconnected';
  httpStatus: number | null;
  reason: string | null;
  checkedAt: string;
}> {
  const provider = db
    .prepare(`SELECT * FROM task_providers WHERE id = ? AND owner_id = ?`)
    .get(providerId, ownerId) as ProviderRow | undefined;

  if (!provider) {
    throw new Error('Task provider connection not found');
  }

  const checkedAt = new Date().toISOString();

  const persistStatus = (status: 'connected' | 'disconnected', reason: string | null) => {
    db.prepare(`
      UPDATE task_providers
      SET last_sync_at = ?, last_sync_status = ?, last_error = ?, updated_at = datetime('now')
      WHERE id = ? AND owner_id = ?
    `).run(checkedAt, status, reason ? reason.slice(0, 400) : null, provider.id, ownerId);

    realtimeHub.broadcastToUser(ownerId, 'provider:connection_updated', {
      providerId: provider.id,
      status,
      reason,
      checkedAt,
    });
  };

  if (provider.enabled !== 1) {
    const reason = 'Provider connection is paused by owner';
    persistStatus('disconnected', reason);
    return { connected: false, status: 'disconnected', httpStatus: null, reason, checkedAt };
  }

  const allowLocal = opts.allowLocalTest || process.env.ALLOW_LOCAL_PROVIDER_TEST === 'true';
  if (!allowLocal) {
    const check = await validateSafeExternalUrl(provider.api_base_url);
    if (!check.ok) {
      const reason = check.reason || 'Provider endpoint URL blocked by security policy';
      persistStatus('disconnected', reason);
      return { connected: false, status: 'disconnected', httpStatus: null, reason, checkedAt };
    }
  }

  const apiKey = decryptSecret(provider.api_key_encrypted) || '';
  if (!apiKey) {
    const reason = 'Stored provider API key is missing or cannot be decrypted';
    persistStatus('disconnected', reason);
    return { connected: false, status: 'disconnected', httpStatus: null, reason, checkedAt };
  }

  const authHeaders: Record<string, string> =
    provider.auth_header_name === 'Authorization'
      ? { Authorization: apiKey.startsWith('Bearer ') ? apiKey : `Bearer ${apiKey}` }
      : { 'X-API-Key': apiKey };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6000);

  try {
    let resp = await fetch(provider.api_base_url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'AIAutomationPlatform-ProviderBridge/1.0',
        ...authHeaders,
      },
      signal: controller.signal,
    });

    if (resp.status === 405 || resp.status === 501) {
      resp = await fetch(provider.api_base_url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'AIAutomationPlatform-ProviderBridge/1.0',
          ...authHeaders,
        },
        signal: controller.signal,
        body: JSON.stringify({
          action: 'connection_check',
          provider_id: provider.id,
          accounts: [],
          requested_count: 0,
        }),
      });
    }

    if (resp.ok) {
      persistStatus('connected', null);
      return {
        connected: true,
        status: 'connected',
        httpStatus: resp.status,
        reason: null,
        checkedAt,
      };
    }

    let snippet = '';
    try {
      const text = (await resp.text()).trim();
      if (text) {
        try {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          snippet = String(parsed.error || parsed.message || text).slice(0, 140);
        } catch {
          snippet = text.slice(0, 140);
        }
      }
    } catch {
      // ignore body read error
    }

    let reason: string;
    if (resp.status === 401 || resp.status === 403) {
      reason = `API key rejected by provider (HTTP ${resp.status})${snippet ? `: ${snippet}` : ''}`;
    } else if (resp.status === 404) {
      reason = `Provider endpoint URL not found (HTTP 404)${snippet ? `: ${snippet}` : ''}`;
    } else if (resp.status === 429) {
      reason = `Provider rate limit exceeded (HTTP 429)${snippet ? `: ${snippet}` : ''}`;
    } else if (resp.status >= 500) {
      reason = `External provider server error (HTTP ${resp.status})${snippet ? `: ${snippet}` : ''}`;
    } else {
      reason = `Provider returned HTTP ${resp.status}${snippet ? `: ${snippet}` : ''}`;
    }

    persistStatus('disconnected', reason);
    return {
      connected: false,
      status: 'disconnected',
      httpStatus: resp.status,
      reason,
      checkedAt,
    };
  } catch (err) {
    const reason = formatConnectionError(err);
    persistStatus('disconnected', reason);
    return {
      connected: false,
      status: 'disconnected',
      httpStatus: null,
      reason,
      checkedAt,
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

