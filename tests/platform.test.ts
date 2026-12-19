import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before } from 'node:test';
import express from 'express';
import { WebSocket } from 'ws';
import { getDb } from '../server/db.ts';
import { createApiRouter } from '../server/api.ts';
import { realtimeHub } from '../services/realtime.ts';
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
      realtimeHub.attach(server, db);
      resolve();
    });
  });
});

after(async () => {
  realtimeHub.close();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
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
  assert.ok(buf.includes(Buffer.from('render.yaml', 'utf8')), 'ZIP should include render.yaml');
  assert.ok(
    buf.includes(Buffer.from('services/task-engine/providerSync.ts', 'utf8')),
    'ZIP should include providerSync.ts'
  );
  assert.ok(
    buf.includes(Buffer.from('src/views/TaskProvidersView.tsx', 'utf8')),
    'ZIP should include TaskProvidersView.tsx'
  );
});

test('7. External Provider API Key bridge, APK account approval gate, auto-confirm sync & analytics', async () => {
  let seq = 0;
  let receivedApiKeyHeader = '';
  const remotelyConfirmedUsernames: string[] = [];

  const rawApiKey = 'live_provider_secret_key_9988';
  const mockProviderServer = http.createServer((req, res) => {
    receivedApiKeyHeader = String(req.headers['x-api-key'] || '');
    if (receivedApiKeyHeader !== rawApiKey) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid API key provided' }));
      return;
    }

    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, status: 'healthy' }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const parsedBody = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      if (req.url === '/accounts/approve') {
        if (parsedBody.username) {
          remotelyConfirmedUsernames.push(parsedBody.username);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            account_ref: `ext_acc_${parsedBody.username}`,
          })
        );
        return;
      }

      const reqAccounts: Array<{ account_id: string; username: string; platform: string }> = parsedBody.accounts || [];
      const tasks = reqAccounts.map((a) => {
        seq += 1;
        return {
          external_task_id: `mock_prov_task_${seq}`,
          account_id: a.account_id,
          platform: a.platform,
          url: `https://example.com/work/${seq}`,
          title: `Provider Work #${seq} for ${a.username}`,
          reward_amount: 25,
          currency: 'BDT',
        };
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ tasks }));
    });
  });

  await new Promise<void>((resolve) => mockProviderServer.listen(0, '127.0.0.1', () => resolve()));
  const provAddr = mockProviderServer.address() as { port: number };
  const provUrl = `http://127.0.0.1:${provAddr.port}/tasks/next`;
  const accountSyncUrl = `http://127.0.0.1:${provAddr.port}/accounts/approve`;

  const prevFlag = process.env.ALLOW_LOCAL_PROVIDER_TEST;
  process.env.ALLOW_LOCAL_PROVIDER_TEST = 'true';

  try {
    // Pair Android Execution APK device and sync two fresh logged-in accounts
    const devReg = await api('/api/devices/register', {
      method: 'POST',
      body: JSON.stringify({ device_name: 'APK Runner 01', device_model: 'Pixel 7', android_version: '14' }),
    });
    assert.equal(devReg.status, 201);

    const syncRes = await api('/api/devices/accounts/sync', {
      method: 'POST',
      headers: { 'X-Device-Token': devReg.data.deviceToken },
      body: JSON.stringify({
        accounts: [
          { platform: 'instagram', username: '@apk_synced_1', display_name: 'APK Sync 01', login_status: 'logged_in' },
          { platform: 'youtube', username: '@apk_synced_2', display_name: 'APK Sync 02', login_status: 'logged_in' },
        ],
      }),
    });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.data.created, 2);

    const apkAcc1 = syncRes.data.accounts.find((a: { username: string }) => a.username === '@apk_synced_1');
    const apkAcc2 = syncRes.data.accounts.find((a: { username: string }) => a.username === '@apk_synced_2');
    assert.ok(apkAcc1 && apkAcc2);
    assert.ok(apkAcc1.isolation_partition?.startsWith('persist:'));

    // Connect External Provider with API Key + Account Approve/Sync URL
    const createProv = await api('/api/providers', {
      method: 'POST',
      body: JSON.stringify({
        name: 'TaskVendor Pro',
        api_base_url: provUrl,
        account_sync_url: accountSyncUrl,
        api_key: rawApiKey,
        auth_header_name: 'X-API-Key',
        currency: 'BDT',
        default_reward: 25,
        auto_fetch_next: true,
      }),
    });
    assert.equal(createProv.status, 201);
    const providerId = createProv.data.provider.id;
    assert.ok(!createProv.data.provider.api_key_masked.includes(rawApiKey));
    assert.equal(createProv.data.provider.last_sync_status, 'connected');
    assert.equal(createProv.data.connection.connected, true);

    // Live connection test button endpoint
    const testConnOk = await api(`/api/providers/${providerId}/test-connection`, { method: 'POST' });
    assert.equal(testConnOk.status, 200);
    assert.equal(testConnOk.data.connected, true);
    assert.equal(testConnOk.data.status, 'connected');

    // Verify GET /api/providers masks the API key
    const listProv = await api('/api/providers');
    assert.equal(listProv.status, 200);
    assert.ok(!JSON.stringify(listProv.data).includes(rawApiKey));

    // Pulling before approving accounts must pull 0 tasks (strict owner approval gate)
    const pullBlocked = await api(`/api/providers/${providerId}/pull`, {
      method: 'POST',
      body: JSON.stringify({ simulate: false }),
    });
    assert.equal(pullBlocked.status, 200);
    assert.equal(pullBlocked.data.pulled, 0);

    // Owner approves apkAcc1 & apkAcc2 -> auto-pushes & confirms them on provider via API Key
    const app1 = await api(`/api/providers/${providerId}/accounts/${apkAcc1.id}/approve`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const app2 = await api(`/api/providers/${providerId}/accounts/${apkAcc2.id}/approve`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(app1.status, 200);
    assert.equal(app1.data.syncedRemotely, true);
    assert.equal(app1.data.provider_sync_status, 'synced');
    assert.equal(app2.status, 200);
    assert.equal(app2.data.syncedRemotely, true);
    assert.deepEqual(remotelyConfirmedUsernames.sort(), ['@apk_synced_1', '@apk_synced_2']);

    // Pull tasks: ONLY approved & confirmed logged-in accounts receive 1 distinct task each
    const pull1 = await api(`/api/providers/${providerId}/pull`, {
      method: 'POST',
      body: JSON.stringify({ simulate: false }),
    });
    assert.equal(pull1.status, 200);
    assert.equal(receivedApiKeyHeader, rawApiKey);
    assert.equal(pull1.data.pulled, 2);

    const taskForApk1 = pull1.data.tasks.find((t: { accountId: string }) => t.accountId === apkAcc1.id);
    const taskForApk2 = pull1.data.tasks.find((t: { accountId: string }) => t.accountId === apkAcc2.id);
    assert.ok(taskForApk1 && taskForApk2);
    assert.notEqual(taskForApk1.taskId, taskForApk2.taskId);

    // Skip apkAcc1's task -> auto-fetches next task from provider
    const skipRes = await api(`/api/tasks/${taskForApk1.taskId}/skip`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Not matching criteria' }),
    });
    assert.equal(skipRes.status, 200);
    assert.equal(skipRes.data.status, 'skipped');
    assert.equal(skipRes.data.autoFetchedTasks, 1);

    // Complete apkAcc2's task -> earns reward + auto-fetches next task
    const compRes = await api(`/api/tasks/${taskForApk2.taskId}/complete`, {
      method: 'POST',
      body: JSON.stringify({ confirmed: true, verification_note: 'Done' }),
    });
    assert.equal(compRes.status, 200);
    assert.equal(compRes.data.status, 'completed');
    assert.equal(compRes.data.autoFetchedTasks, 1);

    // Verify dedicated provider analytics & earnings + isolation_partition on recentTasks
    const ana = await api(`/api/providers/analytics?providerId=${providerId}`);
    assert.equal(ana.status, 200);
    assert.equal(ana.data.summary.skipped_count, 1);
    assert.equal(ana.data.summary.completed_count, 1);
    assert.equal(ana.data.summary.total_earnings, 25);
    assert.equal(ana.data.summary.total_received, 4);

    // Simulate invalid API key -> verify status becomes disconnected with explicit reason
    const badKeyUpdate = await api(`/api/providers/${providerId}`, {
      method: 'PUT',
      body: JSON.stringify({ api_key: 'wrong_invalid_key' }),
    });
    assert.equal(badKeyUpdate.status, 200);
    assert.equal(badKeyUpdate.data.connection.connected, false);
    assert.equal(badKeyUpdate.data.connection.status, 'disconnected');
    assert.ok(badKeyUpdate.data.connection.reason.includes('401'));
    assert.ok(badKeyUpdate.data.connection.reason.includes('Invalid API key'));

    const testBadConn = await api(`/api/providers/${providerId}/test-connection`, { method: 'POST' });
    assert.equal(testBadConn.status, 200);
    assert.equal(testBadConn.data.connected, false);
    assert.ok(testBadConn.data.reason.includes('API key rejected'));

    // Pause provider -> verify disconnected reason indicates owner pause
    const pauseProv = await api(`/api/providers/${providerId}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(pauseProv.status, 200);
    assert.equal(pauseProv.data.connection.status, 'disconnected');
    assert.ok(pauseProv.data.connection.reason.includes('paused'));

    // Restore valid key & resume -> reconnects cleanly
    const restoreProv = await api(`/api/providers/${providerId}`, {
      method: 'PUT',
      body: JSON.stringify({ enabled: true, api_key: rawApiKey }),
    });
    assert.equal(restoreProv.status, 200);
    assert.equal(restoreProv.data.connection.connected, true);
    assert.equal(restoreProv.data.connection.status, 'connected');
  } finally {
    if (prevFlag === undefined) {
      delete process.env.ALLOW_LOCAL_PROVIDER_TEST;
    } else {
      process.env.ALLOW_LOCAL_PROVIDER_TEST = prevFlag;
    }
    await new Promise<void>((resolve) => mockProviderServer.close(() => resolve()));
  }
});

test('8. Zero-API-Key Assistant Mind persistent memory, Bengali/English teaching & recall, and training memory sync', async () => {
  // Ensure external AI works gracefully even when GEMINI_API_KEY is absent
  const prevGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  try {
    // 1. Teach a rule in English via chat without any AI API key
    const teachEn = await api('/api/assistant/chat', {
      method: 'POST',
      body: JSON.stringify({ message: 'Remember: always verify channel badge before completing YouTube tasks' }),
    });
    assert.equal(teachEn.status, 200);
    assert.equal(teachEn.data.usedExternalAi, false);
    assert.ok(teachEn.data.savedMemory?.id);

    // 2. Teach a rule in Bengali via chat without any AI API key
    const teachBn = await api('/api/assistant/chat', {
      method: 'POST',
      body: JSON.stringify({ message: 'মনে রাখো: ইনস্টাগ্রাম ফলো করার আগে প্রোফাইল চেক করবে' }),
    });
    assert.equal(teachBn.status, 200);
    assert.equal(teachBn.data.usedExternalAi, false);
    assert.ok(teachBn.data.savedMemory?.id);

    // 3. Recall rule later via chat without any AI API key
    const recall = await api('/api/assistant/chat', {
      method: 'POST',
      body: JSON.stringify({ message: 'How should I handle YouTube badge checks?' }),
    });
    assert.equal(recall.status, 200);
    assert.equal(recall.data.usedExternalAi, false);
    assert.ok(recall.data.reply.includes('verify channel badge'));

    // 4. Verify compiled live training session automatically indexes into Assistant Mind memories
    const memList = await api('/api/assistant/memories');
    assert.equal(memList.status, 200);
    assert.ok(memList.data.memories.some((m: { source: string }) => m.source === 'voice_training'));
    assert.ok(memList.data.memories.some((m: { source: string }) => m.source === 'chat_taught'));

    // 5. Manual CRUD on Assistant Mind memory
    const createdMem = await api('/api/assistant/memories', {
      method: 'POST',
      body: JSON.stringify({
        trigger_phrase: 'Manual Test Rule',
        instruction_text: 'Wait 3 seconds after scroll before clicking',
        source: 'manual',
      }),
    });
    assert.equal(createdMem.status, 201);
    const delMem = await api(`/api/assistant/memories/${createdMem.data.memory.id}`, { method: 'DELETE' });
    assert.equal(delMem.status, 200);

    // 6. Verify settings reject paid-only model without entitlement flow and allow free defaults
    const badModel = await api('/api/settings/ai', {
      method: 'PUT',
      body: JSON.stringify({ enabled: false, model: 'gemini-4-neon' }),
    });
    assert.equal(badModel.status, 400);
  } finally {
    if (prevGemini !== undefined) {
      process.env.GEMINI_API_KEY = prevGemini;
    }
  }
});

test('9. Phone-wide screen training, two-way understanding check ("বুঝতে পেরেছ?"), and strict Training-Only AI isolation', async () => {
  // 1. Start a live training session targeting Phone Home / All Apps (phone_screen)
  const sess = await api('/api/training/sessions', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Phone Home to YouTube Subscribe',
      target_app: 'Phone Home / All Apps',
      target_platform: 'phone_screen',
    }),
  });
  assert.equal(sess.status, 201);
  const sessionId = sess.data.session.id;

  // 2a. Ask "তুমি কি আমার কথা শুনতে পাচ্ছ?" -> must confirm hearing right away
  const checkHear = await api(`/api/training/sessions/${sessionId}/verify-understanding`, {
    method: 'POST',
    body: JSON.stringify({
      question: 'তুমি কি আমার কথা শুনতে পাচ্ছ?',
      screen_context: 'phone_home_screen',
      preferred_lang: 'bn-BD',
    }),
  });
  assert.equal(checkHear.status, 200);
  assert.equal(checkHear.data.understood, true);
  assert.ok(checkHear.data.reply.includes('শুনতে পাচ্ছি'));

  // 2b. Ask "Did you understand?" BEFORE adding steps -> must return understood: false with a clarifying question
  const checkEmpty = await api(`/api/training/sessions/${sessionId}/verify-understanding`, {
    method: 'POST',
    body: JSON.stringify({
      question: 'তুমি কি বুঝতে পেরেছ?',
      screen_context: 'phone_home_screen',
      preferred_lang: 'bn-BD',
    }),
  });
  assert.equal(checkEmpty.status, 200);
  assert.equal(checkEmpty.data.understood, false);
  assert.equal(checkEmpty.data.scope, 'training_only');
  assert.ok(Array.isArray(checkEmpty.data.followUpQuestions) && checkEmpty.data.followUpQuestions.length > 0);

  // 3. Record Phone Home -> YouTube navigation + action + completion steps
  await api(`/api/training/sessions/${sessionId}/events`, {
    method: 'POST',
    body: JSON.stringify({
      spoken_instruction: 'ফোনের হোম স্ক্রিন থেকে ইউটিউব ওপেন করো',
      screen_state: 'phone_home_screen',
      action_type: 'navigation',
      element_selector: 'accessibility:youtube_app_icon',
    }),
  });
  await api(`/api/training/sessions/${sessionId}/events`, {
    method: 'POST',
    body: JSON.stringify({
      spoken_instruction: 'চ্যানেল সার্চ করে সাবস্ক্রাইব বাটনে ক্লিক করো',
      screen_state: 'youtube_channel_page',
      action_type: 'element_recognition',
      element_selector: 'accessibility:subscribe_button',
    }),
  });

  // 4. Ask "তুমি কি বুঝতে পেরেছ?" again -> must confirm understanding ("হ্যাঁ, আমি...") with scope training_only
  const checkReady = await api(`/api/training/sessions/${sessionId}/verify-understanding`, {
    method: 'POST',
    body: JSON.stringify({
      question: 'তুমি কি বুঝতে পেরেছ?',
      screen_context: 'youtube_channel_page',
      preferred_lang: 'bn-BD',
    }),
  });
  assert.equal(checkReady.status, 200);
  assert.equal(checkReady.data.understood, true);
  assert.equal(checkReady.data.scope, 'training_only');
  assert.ok(checkReady.data.reply.includes('হ্যাঁ'));

  // 5. Compile phone_screen session into Draft Workflow using adapter_phone_home
  const compiled = await api(`/api/training/sessions/${sessionId}/compile`, { method: 'POST' });
  assert.equal(compiled.status, 201);
  assert.equal(compiled.data.compatibility.adapter.id, 'adapter_phone_home');

  // 6. Verify Training-Only AI isolation cannot be disabled & never blocks automation/tasks even when AI is enabled with missing key
  const prevGemini = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const putAi = await api('/api/settings/ai', {
      method: 'PUT',
      body: JSON.stringify({ enabled: true, model: 'gemini-4-hydrogen', training_only_isolation: false }),
    });
    assert.equal(putAi.status, 200);
    assert.equal(putAi.data.training_only_isolation, true);

    const getAi = await api('/api/settings/ai');
    assert.equal(getAi.status, 200);
    assert.equal(getAi.data.settings.training_only_isolation, true);

    // Automation endpoints (tasks, permission check, chat) continue working completely unimpeded
    const tasksRes = await api('/api/tasks');
    assert.equal(tasksRes.status, 200);

    const chatCheck = await api('/api/assistant/chat', {
      method: 'POST',
      body: JSON.stringify({ message: 'তুমি কি বুঝতে পেরেছ?' }),
    });
    assert.equal(chatCheck.status, 200);
    assert.equal(chatCheck.data.aiScope, 'training_only');
  } finally {
    if (prevGemini !== undefined) {
      process.env.GEMINI_API_KEY = prevGemini;
    }
  }
});

test('10. Android Companion two-way WebSocket background training & voice Q&A relay + APK CI export', async () => {
  const dev = await api('/api/devices/register', {
    method: 'POST',
    body: JSON.stringify({
      device_name: 'Overlay Phone',
      device_model: 'Pixel 9',
      android_version: '14',
    }),
  });
  assert.equal(dev.status, 201);

  const wsUrl = baseUrl.replace('http://', 'ws://') + dev.data.wsEndpoint;
  const ws = new WebSocket(wsUrl);
  const inbox: Array<{ event: string; payload: Record<string, unknown> }> = [];
  ws.on('message', (raw) => {
    inbox.push(JSON.parse(raw.toString()));
  });

  try {
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', (err) => reject(err));
    });

    const waitForEvent = async (eventName: string) => {
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline) {
        const found = inbox.find((m) => m.event === eventName);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Timed out waiting for WS event: ${eventName}`);
    };

    await waitForEvent('connected');

    // 1. Start background live training from Android floating orb
    ws.send(
      JSON.stringify({
        event: 'training:start',
        payload: { name: 'Minimized YouTube Flow', target_app: 'Phone Home / All Apps', target_platform: 'phone_screen' },
      })
    );
    const started = await waitForEvent('training:started');
    const sessionId = String(started.payload.sessionId);
    assert.ok(sessionId.startsWith('tsess_'));

    // 2. Send observed accessibility steps across Home -> YouTube
    ws.send(
      JSON.stringify({
        event: 'training:event',
        payload: {
          sessionId,
          packageName: 'com.google.android.youtube',
          screen_state: 'com.google.android.youtube:HomeActivity',
          action_type: 'navigation',
          element_selector: 'accessibility:youtube_search',
          spoken_instruction: 'ইউটিউব খুলে সার্চ করো',
        },
      })
    );
    ws.send(
      JSON.stringify({
        event: 'training:event',
        payload: {
          sessionId,
          packageName: 'com.google.android.youtube',
          screen_state: 'com.google.android.youtube:ChannelActivity',
          action_type: 'element_recognition',
          element_selector: 'accessibility:subscribe_btn',
          spoken_instruction: 'সাবস্ক্রাইব বাটনে চাপো',
        },
      })
    );

    await new Promise((r) => setTimeout(r, 50));

    // 3. Ask "তুমি কি বুঝতে পেরেছ?" from Android floating overlay mic
    ws.send(
      JSON.stringify({
        event: 'assistant:ask',
        payload: {
          sessionId,
          question: 'তুমি কি বুঝতে পেরেছ?',
          preferred_lang: 'bn-BD',
        },
      })
    );
    const replyFrame = await waitForEvent('assistant:reply');
    assert.equal(replyFrame.payload.understood, true);
    assert.equal(replyFrame.payload.scope, 'training_only');
    assert.ok(String(replyFrame.payload.reply).includes('হ্যাঁ'));
  } finally {
    ws.terminate();
  }

  // 4. Verify ZIP includes Android Gradle project & GitHub Actions APK workflow
  const zipRes = await fetch(`${baseUrl}/api/export-source.zip`, {
    headers: { Authorization: `Bearer ${authToken}` },
  });
  const buf = Buffer.from(await zipRes.arrayBuffer());
  assert.ok(buf.includes(Buffer.from('apps/android/app/build.gradle.kts', 'utf8')));
  assert.ok(buf.includes(Buffer.from('.github/workflows/build-android-apk.yml', 'utf8')));
});

test('Test 11: Multi-Key AI Pool supports 450+ keys bulk import, masked secrets, credits & fast mode', async () => {
  // 1. Add a paid OpenAI key with $10 budget
  const addPaid = await api('/api/ai-keys', {
    method: 'POST',
    body: JSON.stringify({
      label: 'OpenAI Primary',
      provider: 'openai',
      model: 'gpt-4o-mini',
      api_key: 'sk-test-secret-value-1234567890',
      is_free_tier: false,
      credit_limit_usd: 10,
      priority: 1,
    }),
  });
  assert.equal(addPaid.status, 201);
  const rawBodyStr = JSON.stringify(addPaid.data);
  assert.ok(!rawBodyStr.includes('sk-test-secret-value-1234567890'), 'Raw API key must never be returned');
  assert.ok(!rawBodyStr.includes('api_key_encrypted'), 'Encrypted blob must never be exposed to client');
  assert.equal(addPaid.data.key.api_key_masked, 'sk-t••••7890');
  assert.equal(addPaid.data.key.credit_remaining_usd, 10);

  // 2. Bulk import 450 Gemini free keys in one batch
  const bulkLines = Array.from({ length: 450 }, (_, i) => `Gemini Free #${i + 1},AIzaFakeTestKey_${String(i).padStart(4, '0')}_XYZ`).join('\n');
  const bulkRes = await api('/api/ai-keys/bulk', {
    method: 'POST',
    body: JSON.stringify({
      raw_text: bulkLines,
      default_provider: 'gemini',
      default_model: 'gemini-3.5-flash-lite',
      default_is_free_tier: true,
      start_priority: 2,
      label_prefix: 'Gemini',
    }),
  });
  assert.equal(bulkRes.status, 201);
  assert.equal(bulkRes.data.imported, 450);
  assert.equal(bulkRes.data.skipped, 0);

  // 3. Query paginated snapshot & verify provider breakdown + summary
  const listRes = await api('/api/ai-keys?page=1&pageSize=25');
  assert.equal(listRes.status, 200);
  assert.equal(listRes.data.summary.total_keys, 451);
  assert.equal(listRes.data.summary.active_keys, 451);
  assert.equal(listRes.data.summary.free_keys, 450);
  assert.equal(listRes.data.summary.paid_keys, 1);
  assert.equal(listRes.data.summary.total_credit_limit_usd, 10);
  assert.equal(listRes.data.summary.total_credit_remaining_usd, 10);
  assert.equal(listRes.data.keys.length, 25);
  assert.equal(listRes.data.pagination.totalPages, 19);
  assert.ok(!JSON.stringify(listRes.data).includes('AIzaFakeTestKey_0001_XYZ'), 'Bulk keys must stay masked');

  const geminiBreakdown = listRes.data.providerBreakdown.find((p: { provider: string }) => p.provider === 'gemini');
  const openaiBreakdown = listRes.data.providerBreakdown.find((p: { provider: string }) => p.provider === 'openai');
  assert.equal(geminiBreakdown.total_keys, 450);
  assert.equal(geminiBreakdown.has_unlimited_free, true);
  assert.equal(openaiBreakdown.total_keys, 1);
  assert.equal(openaiBreakdown.credit_remaining_usd, 10);

  // 4. Update Fast Mode, Auto-Failover, default fast model, and BDT exchange rate
  const settingsRes = await api('/api/ai-keys/pool-settings', {
    method: 'PUT',
    body: JSON.stringify({
      fast_mode: true,
      auto_failover: true,
      usd_to_bdt_rate: 122,
      model: 'gemini-3.5-flash-lite',
    }),
  });
  assert.equal(settingsRes.status, 200);

  const afterSettings = await api('/api/ai-keys?page=1&pageSize=10');
  assert.equal(afterSettings.data.summary.fast_mode, true);
  assert.equal(afterSettings.data.summary.auto_failover, true);
  assert.equal(afterSettings.data.summary.usd_to_bdt_rate, 122);
  assert.equal(afterSettings.data.summary.default_model, 'gemini-3.5-flash-lite');

  // 5. Reject unsafe SSRF custom endpoint URL
  const badUrl = await api('/api/ai-keys', {
    method: 'POST',
    body: JSON.stringify({
      label: 'Unsafe Local',
      provider: 'custom',
      base_url: 'http://127.0.0.1:8080/v1/chat/completions',
      api_key: 'sk-local-test-123456',
    }),
  });
  assert.equal(badUrl.status, 400);

  // 6. Test single key deletion and bulk disable/enable
  const delOne = await api(`/api/ai-keys/${addPaid.data.key.id}`, { method: 'DELETE' });
  assert.equal(delOne.status, 200);
  const afterDel = await api('/api/ai-keys?page=1&pageSize=10');
  assert.equal(afterDel.data.summary.total_keys, 450);

  const disableAll = await api('/api/ai-keys/bulk-action', {
    method: 'POST',
    body: JSON.stringify({ action: 'disable_all' }),
  });
  assert.equal(disableAll.status, 200);
  assert.equal(disableAll.data.affected, 450);

  const enableAll = await api('/api/ai-keys/bulk-action', {
    method: 'POST',
    body: JSON.stringify({ action: 'enable_all' }),
  });
  assert.equal(enableAll.status, 200);
  assert.equal(enableAll.data.affected, 450);

  // 7. Test per-provider group ON/OFF switches
  const disableGemini = await api('/api/ai-keys/bulk-action', {
    method: 'POST',
    body: JSON.stringify({ action: 'disable_provider', provider: 'gemini' }),
  });
  assert.equal(disableGemini.status, 200);
  assert.equal(disableGemini.data.affected, 450);
  const afterDisGem = await api('/api/ai-keys?page=1&pageSize=10');
  const gemAfterOff = afterDisGem.data.providerBreakdown.find((p: { provider: string }) => p.provider === 'gemini');
  assert.equal(gemAfterOff.disabled_keys, 450);
  assert.equal(gemAfterOff.active_keys, 0);

  const enableGemini = await api('/api/ai-keys/bulk-action', {
    method: 'POST',
    body: JSON.stringify({ action: 'enable_provider', provider: 'gemini' }),
  });
  assert.equal(enableGemini.status, 200);
  assert.equal(enableGemini.data.affected, 450);

  // 8. Test built-in server GEMINI_API_KEY ON/OFF switch persistence
  const envOff = await api('/api/ai-keys/pool-settings', {
    method: 'PUT',
    body: JSON.stringify({ server_env_key_enabled: false }),
  });
  assert.equal(envOff.status, 200);
  const poolAfterEnvOff = await api('/api/ai-keys?page=1&pageSize=10');
  assert.equal(poolAfterEnvOff.data.summary.server_env_key_enabled, false);
  const settingsAfterEnvOff = await api('/api/settings/ai');
  assert.equal(settingsAfterEnvOff.data.settings.server_env_key_enabled, false);

  const envOn = await api('/api/settings/ai', {
    method: 'PUT',
    body: JSON.stringify({ enabled: true, model: 'gemini-3.5-flash-lite', server_env_key_enabled: true }),
  });
  assert.equal(envOn.status, 200);
  const poolAfterEnvOn = await api('/api/ai-keys?page=1&pageSize=10');
  assert.equal(poolAfterEnvOn.data.summary.server_env_key_enabled, true);
});





