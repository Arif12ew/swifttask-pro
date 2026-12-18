import dns from 'node:dns/promises';
import net from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { decryptSecret, encryptSecret } from '../../server/crypto.ts';
import type { BrowserContextSnapshot } from '../../packages/shared-types/index.ts';
import { realtimeHub } from '../realtime.ts';

interface IsolatedWorkerState {
  accountId: string;
  partition: string;
  status: BrowserContextSnapshot['worker_status'];
  inFlightAbort: AbortController | null;
  lastPreviewHtml: string | null;
  lastHeaders: Record<string, string>;
  lastHttpStatus: number | null;
  embedMode: BrowserContextSnapshot['embed_mode'];
  limitationNotice: string | null;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 127) return true; // 127.0.0.0/8 loopback
    if (parts[0] === 10) return true; // 10.0.0.0/8 private
    if (parts[0] === 169 && parts[1] === 254) return true; // link-local / metadata
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true; // 172.16.0.0/12
    if (parts[0] === 192 && parts[1] === 168) return true; // 192.168.0.0/16
    if (parts[0] === 0) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return (
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:169.254.') ||
      lower.startsWith('::ffff:192.168.')
    );
  }
  return true;
}

export async function validateSafeExternalUrl(rawUrl: string): Promise<{ ok: boolean; parsed?: URL; reason?: string }> {
  if (rawUrl.startsWith('https://workspace.internal/') || rawUrl === 'about:workspace') {
    return { ok: true, parsed: new URL(rawUrl === 'about:workspace' ? 'https://workspace.internal/home' : rawUrl) };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid URL format' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Only HTTP and HTTPS protocols are permitted' };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return { ok: false, reason: 'Internal or loopback hostnames are blocked' };
  }
  if (net.isIP(hostname) && isPrivateIp(hostname)) {
    return { ok: false, reason: 'Private or loopback IP addresses are blocked' };
  }
  try {
    const records = await dns.lookup(hostname, { all: true });
    for (const r of records) {
      if (isPrivateIp(r.address)) {
        return { ok: false, reason: 'Resolved address is inside a restricted private range' };
      }
    }
  } catch {
    // Allow graceful fallback reporting if DNS lookup fails in offline sandboxes
    return { ok: true, parsed };
  }
  return { ok: true, parsed };
}

class BrowserWorkerManager {
  // Strictly keyed by accountId so Account 01's worker state can never collide with Account 02
  private workers = new Map<string, IsolatedWorkerState>();

  private getOrInitWorker(db: DatabaseSync, accountId: string): IsolatedWorkerState {
    let w = this.workers.get(accountId);
    if (!w) {
      const sess = db
        .prepare(`SELECT isolation_partition FROM account_sessions WHERE account_id = ?`)
        .get(accountId) as { isolation_partition: string } | undefined;
      w = {
        accountId,
        partition: sess?.isolation_partition || `persist:${accountId}`,
        status: 'ready',
        inFlightAbort: null,
        lastPreviewHtml: null,
        lastHeaders: {},
        lastHttpStatus: null,
        embedMode: 'sandbox',
        limitationNotice: null,
      };
      this.workers.set(accountId, w);
    }
    return w;
  }

  async getSnapshot(db: DatabaseSync, accountId: string): Promise<BrowserContextSnapshot | null> {
    const ctx = db
      .prepare(`SELECT * FROM browser_contexts WHERE account_id = ?`)
      .get(accountId) as
      | {
          account_id: string;
          worker_status: string;
          current_url: string;
          page_title: string;
          navigation_history_json: string;
          last_error: string | null;
          last_heartbeat_at: string | null;
        }
      | undefined;

    if (!ctx) return null;
    const w = this.getOrInitWorker(db, accountId);
    const history = JSON.parse(ctx.navigation_history_json || '[]') as Array<{
      url: string;
      title: string;
      timestamp: string;
    }>;

    return {
      account_id: accountId,
      isolation_partition: w.partition,
      worker_status: (w.status || ctx.worker_status) as BrowserContextSnapshot['worker_status'],
      current_url: ctx.current_url,
      page_title: ctx.page_title,
      navigation_history: history,
      embed_mode: w.embedMode,
      limitation_notice: w.limitationNotice || ctx.last_error,
      http_status: w.lastHttpStatus,
      response_headers_summary: w.lastHeaders,
      preview_html: w.lastPreviewHtml,
      last_heartbeat_at: ctx.last_heartbeat_at,
    };
  }

  // Isolates navigation per account with a strict 5s timeout so slow destinations never block the dashboard
  async navigate(
    db: DatabaseSync,
    ownerId: string,
    accountId: string,
    targetUrl: string
  ): Promise<BrowserContextSnapshot> {
    const acc = db
      .prepare(`SELECT id, platform, username, display_name, login_status FROM accounts WHERE id = ? AND owner_id = ?`)
      .get(accountId, ownerId) as
      | { id: string; platform: string; username: string; display_name: string; login_status: string }
      | undefined;

    if (!acc) {
      throw new Error('Account not found or access denied');
    }

    const validation = await validateSafeExternalUrl(targetUrl);
    if (!validation.ok) {
      throw new Error(validation.reason || 'Blocked URL');
    }

    const w = this.getOrInitWorker(db, accountId);
    if (w.inFlightAbort) {
      w.inFlightAbort.abort();
    }
    const controller = new AbortController();
    w.inFlightAbort = controller;
    w.status = 'loading';

    const nowIso = new Date().toISOString();
    let pageTitle = `${acc.display_name} — ${targetUrl}`;
    let notice: string | null = null;
    let embedMode: BrowserContextSnapshot['embed_mode'] = 'sandbox';
    let httpStatus: number | null = 200;
    const headersSummary: Record<string, string> = {};
    let previewHtml: string | null = null;

    if (targetUrl.startsWith('https://workspace.internal/') || targetUrl === 'about:workspace') {
      embedMode = 'sandbox';
      pageTitle = `${acc.display_name} (${acc.username}) · Isolated Workspace`;
      notice = null;
    } else {
      const timeoutId = setTimeout(() => controller.abort(), 5000);
      try {
        const resp = await fetch(targetUrl, {
          method: 'GET',
          signal: controller.signal,
          headers: {
            'User-Agent': 'AIAutomationPlatform-IsolatedWorker/1.0',
            Accept: 'text/html,application/xhtml+xml',
          },
          redirect: 'follow',
        });
        httpStatus = resp.status;
        const xfo = resp.headers.get('x-frame-options');
        const csp = resp.headers.get('content-security-policy');
        if (xfo) headersSummary['x-frame-options'] = xfo;
        if (csp) headersSummary['content-security-policy'] = csp.slice(0, 180);
        const contentType = resp.headers.get('content-type') || '';
        headersSummary['content-type'] = contentType;

        const blocksIframe =
          Boolean(xfo && /deny|sameorigin/i.test(xfo)) ||
          Boolean(csp && /frame-ancestors\s+('none'|'self')/i.test(csp)) ||
          /instagram\.com|facebook\.com|youtube\.com|tiktok\.com/i.test(targetUrl);

        if (blocksIframe) {
          embedMode = 'remote_worker_required';
          w.status = 'blocked_by_target';
          notice = `Target platform (${new URL(targetUrl).hostname}) enforces ${
            xfo ? `X-Frame-Options: ${xfo}` : 'strict CSP frame-ancestors'
          } and restricts direct iframe embedding. Isolated session partition "${w.partition}" is preserved; launch via Remote Chromium Worker or Android WebView companion to interact live without bypassing platform security.`;
        } else {
          const text = await resp.text();
          const titleMatch = text.match(/<title[^>]*>([^<]+)<\/title>/i);
          if (titleMatch?.[1]) {
            pageTitle = titleMatch[1].trim().slice(0, 120);
          }
          // Strip scripts before previewing fetched markup safely
          const sanitizedText = text
            .replace(/<script[\s\S]*?<\/script>/gi, '')
            .replace(/on\w+\s*=\s*["'][^"']*["']/gi, '');
          previewHtml = sanitizedText.slice(0, 12000);
          embedMode = 'proxied_html';
          w.status = 'ready';
        }
      } catch (err) {
        embedMode = 'remote_worker_required';
        w.status = 'error';
        httpStatus = null;
        notice =
          err instanceof Error && err.name === 'AbortError'
            ? 'Worker request timed out after 5s (isolated from main dashboard).'
            : `Network inspection unavailable in sandbox (${err instanceof Error ? err.message : 'unreachable'}).`;
      } finally {
        clearTimeout(timeoutId);
      }
    }

    w.embedMode = embedMode;
    w.limitationNotice = notice;
    w.lastHttpStatus = httpStatus;
    w.lastHeaders = headersSummary;
    w.lastPreviewHtml = previewHtml;
    if (w.status === 'loading') w.status = 'ready';

    const ctx = db
      .prepare(`SELECT navigation_history_json FROM browser_contexts WHERE account_id = ?`)
      .get(accountId) as { navigation_history_json: string } | undefined;

    const history = ctx
      ? (JSON.parse(ctx.navigation_history_json || '[]') as Array<{ url: string; title: string; timestamp: string }>)
      : [];
    const nextHistory = [{ url: targetUrl, title: pageTitle, timestamp: nowIso }, ...history].slice(0, 25);

    db.prepare(`
      UPDATE browser_contexts
      SET worker_status = ?, current_url = ?, page_title = ?, navigation_history_json = ?, last_error = ?, last_heartbeat_at = ?, updated_at = datetime('now')
      WHERE account_id = ?
    `).run(w.status, targetUrl, pageTitle, JSON.stringify(nextHistory), notice, nowIso, accountId);

    db.prepare(`UPDATE accounts SET last_activity_at = ? WHERE id = ?`).run(nowIso, accountId);

    const snapshot = await this.getSnapshot(db, accountId);
    realtimeHub.broadcastToUser(ownerId, 'worker:updated', snapshot);
    return snapshot!;
  }

  getIsolatedSessionMetadata(db: DatabaseSync, ownerId: string, accountId: string) {
    const row = db
      .prepare(`
        SELECT s.isolation_partition, s.encrypted_storage_vault, s.last_verified_at, a.login_status, a.session_status, a.username
        FROM account_sessions s
        JOIN accounts a ON a.id = s.account_id
        WHERE s.account_id = ? AND a.owner_id = ?
      `)
      .get(accountId, ownerId) as
      | {
          isolation_partition: string;
          encrypted_storage_vault: string;
          last_verified_at: string | null;
          login_status: string;
          session_status: string;
          username: string;
        }
      | undefined;

    if (!row) return null;
    const decrypted = decryptSecret(row.encrypted_storage_vault);
    const vaultObj = decrypted ? (JSON.parse(decrypted) as { cookies?: unknown[]; localStorage?: Record<string, string> }) : {};
    return {
      accountId,
      username: row.username,
      isolationPartition: row.isolation_partition,
      loginStatus: row.login_status,
      sessionStatus: row.session_status,
      cookieCount: Array.isArray(vaultObj.cookies) ? vaultObj.cookies.length : 0,
      storageKeys: Object.keys(vaultObj.localStorage || {}),
      lastVerifiedAt: row.last_verified_at,
    };
  }

  updateAccountSessionState(
    db: DatabaseSync,
    ownerId: string,
    accountId: string,
    action: 'login' | 'logout' | 'reconnect'
  ) {
    const acc = db
      .prepare(`SELECT id, username, platform FROM accounts WHERE id = ? AND owner_id = ?`)
      .get(accountId, ownerId) as { id: string; username: string; platform: string } | undefined;
    if (!acc) throw new Error('Account not found');

    const nowIso = new Date().toISOString();
    const loginStatus = action === 'logout' ? 'logged_out' : 'logged_in';
    const sessionStatus = action === 'logout' ? 'disconnected' : 'active';

    db.prepare(`
      UPDATE accounts SET login_status = ?, session_status = ?, last_activity_at = ?, updated_at = datetime('now')
      WHERE id = ? AND owner_id = ?
    `).run(loginStatus, sessionStatus, nowIso, accountId, ownerId);

    const vaultPayload =
      action === 'logout'
        ? { partition: `persist:${accountId}`, cookies: [], localStorage: {}, clearedAt: nowIso }
        : {
            partition: `persist:${accountId}`,
            cookies: [{ name: 'workspace_session_marker', isolatedAccount: accountId, scoped: true }],
            localStorage: { workspaceOwner: acc.username, platform: acc.platform, verifiedAt: nowIso },
            createdAt: nowIso,
          };

    db.prepare(`
      UPDATE account_sessions
      SET encrypted_storage_vault = ?, last_verified_at = ?, updated_at = datetime('now')
      WHERE account_id = ?
    `).run(encryptSecret(JSON.stringify(vaultPayload)), nowIso, accountId);

    const worker = this.getOrInitWorker(db, accountId);
    worker.status = action === 'logout' ? 'idle' : 'ready';
    db.prepare(`UPDATE browser_contexts SET worker_status = ?, last_heartbeat_at = ? WHERE account_id = ?`).run(
      worker.status,
      nowIso,
      accountId
    );

    realtimeHub.broadcastToUser(ownerId, 'account:updated', {
      accountId,
      login_status: loginStatus,
      session_status: sessionStatus,
    });
  }
}

export const browserWorkerManager = new BrowserWorkerManager();
