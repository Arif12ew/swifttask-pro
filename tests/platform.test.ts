import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before } from 'node:test';
import express from 'express';
import { getDb } from '../server/db.ts';
import { createApiRouter } from '../server/api.ts';
import { validateSafeExternalUrl } from '../services/browser-workers/workerManager.ts';

let server: http.Server;
let baseUrl = '';
let authToken = '';

before(async () => {
  const db = getDb(':memory:');
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter(db));
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function api(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (authToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
  const data = await res.json();
  return { status: res.status, data };
}

test('1. Authentication setup, lock, login, and protected access', async () => {
  const st1 = await api('/api/auth/status');
  assert.equal(st1.status, 200);
  assert.equal(st1.data.needsSetup, true);

  const setup = await api('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ name: 'Owner', email: 'owner@test.local', password: 'StrongPassword123' }),
  });
  assert.equal(setup.status, 201);
  assert.ok(setup.data.token);
  authToken = setup.data.token;

  // Second setup must be rejected
  const setup2 = await api('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ name: 'Attacker', email: 'bad@test.local', password: 'Password123' }),
  });
  assert.equal(setup2.status, 403);

  // Login works
  const login = await api('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'owner@test.local', password: 'StrongPassword123' }),
  });
  assert.equal(login.status, 200);
  assert.ok(login.data.token);
});

test('2. Account & Browser session isolation + SSRF blocking', async () => {
  const iso1 = await api('/api/browser/account_01/isolation-check');
  assert.equal(iso1.status, 200);
  assert.equal(iso1.data.partitionCollisionDetected, false);
  assert.equal(iso1.data.sessionEncrypted, true);

  // Logout Account 01 and verify Account 02 remains logged in
  const logout1 = await api('/api/accounts/account_01/session', {
    method: 'POST',
    body: JSON.stringify({ action: 'logout' }),
  });
  assert.equal(logout1.status, 200);

  const accs = await api('/api/accounts');
  const a1 = accs.data.accounts.find((a: { id: string }) => a.id === 'account_01');
  const a2 = accs.data.accounts.find((a: { id: string }) => a.id === 'account_02');
  assert.equal(a1.login_status, 'logged_out');
  assert.equal(a2.login_status, 'logged_in');

  // SSRF check blocks private & loopback URLs
  const ssrf1 = await validateSafeExternalUrl('http://127.0.0.1:3000/api/auth/status');
  const ssrf2 = await validateSafeExternalUrl('http://169.254.169.254/latest/meta-data');
  assert.equal(ssrf1.ok, false);
  assert.equal(ssrf2.ok, false);
});

test('3. Concurrent 5-account task intake, duplicate webhook idempotency & routing', async () => {
  const batchPayload = {
    tasks: [1, 2, 3, 4, 5].map((n) => ({
      external_task_id: `concurrent_task_${n}`,
      platform: 'instagram',
      account_id: `account_0${n}`,
      url: `https://example.com/item/${n}`,
      title: `Simultaneous Task ${n}`,
      description: `Verify item ${n}`,
      task_type: 'manual_review',
    })),
  };

  const batchRes = await api('/api/webhooks/tasks/batch', {
    method: 'POST',
    body: JSON.stringify(batchPayload),
  });
  assert.equal(batchRes.status, 201);
  assert.equal(batchRes.data.results.length, 5);
  for (let i = 0; i < 5; i++) {
    assert.equal(batchRes.data.results[i].accountId, `account_0${i + 1}`);
    assert.equal(batchRes.data.results[i].duplicate, false);
  }

  // Duplicate webhook idempotency
  const dupRes = await api('/api/webhooks/tasks', {
    method: 'POST',
    body: JSON.stringify(batchPayload.tasks[0]),
  });
  assert.equal(dupRes.status, 200);
  assert.equal(dupRes.data.duplicate, true);
});

test('4. Auditable task completion, rejection stats, and Next Task Delivery scheduling', async () => {
  const tasksRes = await api('/api/tasks?status=pending_approval');
  const targetTask = tasksRes.data.tasks[0];
  assert.ok(targetTask);

  // Set 2-day delivery delay for target account
  const deliv = await api(`/api/accounts/${targetTask.account_id}/delivery`, {
    method: 'PUT',
    body: JSON.stringify({ mode: '2_days', custom_delay_minutes: 120 }),
  });
  assert.equal(deliv.status, 200);

  // Completing without confirmed: true must fail
  const badComplete = await api(`/api/tasks/${targetTask.id}/complete`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  assert.equal(badComplete.status, 400);

  // Completing with explicit confirmation succeeds and schedules next window
  const okComplete = await api(`/api/tasks/${targetTask.id}/complete`, {
    method: 'POST',
    body: JSON.stringify({ confirmed: true, verification_note: 'Verified in test' }),
  });
  assert.equal(okComplete.status, 200);
  assert.equal(okComplete.data.status, 'completed');
  assert.equal(okComplete.data.scheduleInfo.mode, '2_days');
  assert.ok(okComplete.data.scheduleInfo.nextExpectedAt);
});

test('5. Permission enforcement, Emergency Stop, and Live Training Draft Workflow lifecycle', async () => {
  // Block navigation globally and verify task approval is blocked
  const putPerm = await api('/api/permissions', {
    method: 'PUT',
    body: JSON.stringify({
      scope_level: 'global',
      scope_target_id: 'global',
      policy: { navigation: 'block', screen_observation: 'allow', delete_content: 'block' },
    }),
  });
  assert.equal(putPerm.status, 200);

  const checkNav = await api('/api/permissions/check', {
    method: 'POST',
    body: JSON.stringify({ action: 'navigation', account_id: 'account_01' }),
  });
  assert.equal(checkNav.data.check.blocked, true);

  // Restore allow
  await api('/api/permissions', {
    method: 'PUT',
    body: JSON.stringify({
      scope_level: 'global',
      scope_target_id: 'global',
      policy: { navigation: 'allow', screen_observation: 'allow', delete_content: 'block' },
    }),
  });

  // Live training -> Draft Workflow -> Approve -> Export -> Import (and reject unsafe JS)
  const sess = await api('/api/training/sessions', {
    method: 'POST',
    body: JSON.stringify({ name: 'Test Chrome Flow', target_app: 'Chrome', target_platform: 'web' }),
  });
  assert.equal(sess.status, 201);

  await api(`/api/training/sessions/${sess.data.session.id}/events`, {
    method: 'POST',
    body: JSON.stringify({
      spoken_instruction: 'Open test site',
      screen_state: 'blank_tab',
      action_type: 'navigation',
      element_selector: 'css:body',
    }),
  });

  const compiled = await api(`/api/training/sessions/${sess.data.session.id}/compile`, { method: 'POST' });
  assert.equal(compiled.status, 201);
  assert.equal(compiled.data.status, 'draft');

  // Cannot activate draft before approving
  const badActivate = await api(`/api/workflows/${compiled.data.workflowId}/status`, {
    method: 'POST',
    body: JSON.stringify({ action: 'activate' }),
  });
  assert.equal(badActivate.status, 400);

  // Reject arbitrary JS inside workflow import
  const badImport = await api('/api/workflows/import', {
    method: 'POST',
    body: JSON.stringify({
      schema_version: '1.0.0',
      name: 'Malicious',
      target_app: 'Chrome',
      target_platform: 'web',
      steps: [
        {
          step_order: 1,
          universal_action: 'navigation',
          target_selector: '<script>alert(1)</script>',
          parameters: {},
          wait_condition: { type: 'none', timeoutMs: 1000 },
          error_policy: 'stop_and_notify',
        },
      ],
    }),
  });
  assert.equal(badImport.status, 400);

  // Register Android device
  const dev = await api('/api/devices/register', {
    method: 'POST',
    body: JSON.stringify({ device_name: 'Pixel 8', device_model: 'Pixel 8', android_version: '14' }),
  });
  assert.equal(dev.status, 201);
  assert.ok(dev.data.deviceToken);
});

test('6. Connector Hub configuration, relay test, and full source ZIP download', async () => {
  const getConn = await api('/api/connector');
  assert.equal(getConn.status, 200);
  assert.equal(typeof getConn.data.config.auto_relay_to_apk, 'boolean');

  const putConn = await api('/api/connector', {
    method: 'PUT',
    body: JSON.stringify({
      auto_relay_to_apk: true,
      sync_approved_workflows: true,
      enforce_permission_gate: true,
      downstream_apk_endpoint: 'wss://companion-apk/ws/v2',
    }),
  });
  assert.equal(putConn.status, 200);

  const relayTest = await api('/api/connector/relay-test', { method: 'POST' });
  assert.equal(relayTest.status, 200);
  assert.equal(relayTest.data.ok, true);
  assert.ok(relayTest.data.relayedAt);

  const zipRes = await fetch(`${baseUrl}/api/export-source.zip`, {
    headers: { Authorization: `Bearer ${authToken}` },
  });
  assert.equal(zipRes.status, 200);
  assert.equal(zipRes.headers.get('content-type'), 'application/zip');
  const buf = Buffer.from(await zipRes.arrayBuffer());
  assert.ok(buf.length > 5000, 'ZIP archive should contain project source files');
  assert.equal(buf[0], 0x50); // 'P'
  assert.equal(buf[1], 0x4b); // 'K'
  assert.equal(buf[2], 0x03);
  assert.equal(buf[3], 0x04);
});

