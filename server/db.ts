import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { attachCloudPersistence } from './cloudDb.ts';
import { encryptSecret, generateToken, hashToken } from './crypto.ts';

let dbInstance: DatabaseSync | null = null;

export function resolveDbPath(customPath?: string): string {
  return (
    customPath ||
    process.env.SQLITE_DB_PATH ||
    path.resolve(process.cwd(), 'data', 'platform.db')
  );
}

export function getDb(customPath?: string): DatabaseSync {
  if (dbInstance && !customPath) {
    return dbInstance;
  }

  const dbPath = resolveDbPath(customPath);

  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const rawDb = new DatabaseSync(dbPath);
  rawDb.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL;
  `);

  const db = attachCloudPersistence(rawDb, dbPath);
  initSchema(db);

  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function closeDbForTest() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

function initSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'owner',
      avatar_url TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_number INTEGER NOT NULL,
      platform TEXT NOT NULL,
      username TEXT NOT NULL,
      display_name TEXT,
      profile_image TEXT,
      login_status TEXT NOT NULL DEFAULT 'logged_out',
      session_status TEXT NOT NULL DEFAULT 'disconnected',
      last_activity_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(owner_id, platform, username)
    );
    CREATE INDEX IF NOT EXISTS idx_accounts_owner_id ON accounts(owner_id);

    CREATE TABLE IF NOT EXISTS account_sessions (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
      isolation_partition TEXT NOT NULL UNIQUE,
      encrypted_storage_vault TEXT NOT NULL,
      session_expires_at TEXT,
      last_verified_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS browser_contexts (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
      worker_status TEXT NOT NULL DEFAULT 'idle',
      current_url TEXT NOT NULL DEFAULT 'about:workspace',
      page_title TEXT NOT NULL DEFAULT 'Account Workspace',
      navigation_history_json TEXT NOT NULL DEFAULT '[]',
      last_error TEXT,
      last_heartbeat_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS external_integrations (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider_name TEXT NOT NULL,
      api_key_hash TEXT NOT NULL,
      api_key_prefix TEXT NOT NULL,
      webhook_secret_encrypted TEXT NOT NULL,
      callback_url TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS external_webhooks (
      id TEXT PRIMARY KEY,
      integration_id TEXT REFERENCES external_integrations(id) ON DELETE SET NULL,
      external_task_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      signature_valid INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'accepted',
      payload_json TEXT NOT NULL,
      error_message TEXT,
      received_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_external_webhooks_task_id ON external_webhooks(external_task_id);

    CREATE TABLE IF NOT EXISTS task_providers (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      api_base_url TEXT NOT NULL,
      account_sync_url TEXT,
      api_key_encrypted TEXT NOT NULL,
      api_key_masked TEXT NOT NULL,
      auth_header_name TEXT NOT NULL DEFAULT 'X-API-Key',
      currency TEXT NOT NULL DEFAULT 'BDT',
      default_reward REAL NOT NULL DEFAULT 0,
      auto_fetch_next INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_sync_at TEXT,
      last_sync_status TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_task_providers_owner ON task_providers(owner_id);

    CREATE TABLE IF NOT EXISTS provider_accounts (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      provider_id TEXT NOT NULL REFERENCES task_providers(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      approval_status TEXT NOT NULL DEFAULT 'pending',
      provider_sync_status TEXT NOT NULL DEFAULT 'unlinked',
      external_account_ref TEXT,
      last_synced_at TEXT,
      last_error TEXT,
      approved_by TEXT,
      approved_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(provider_id, account_id)
    );
    CREATE INDEX IF NOT EXISTS idx_provider_accounts_lookup ON provider_accounts(provider_id, approval_status);

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      external_task_id TEXT UNIQUE,
      provider_id TEXT REFERENCES task_providers(id) ON DELETE SET NULL,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      target_url TEXT NOT NULL,
      task_type TEXT NOT NULL DEFAULT 'manual_review',
      status TEXT NOT NULL DEFAULT 'pending_approval',
      approval_status TEXT NOT NULL DEFAULT 'pending',
      reward_amount REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'BDT',
      scheduled_for TEXT,
      received_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      failure_reason TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_account_status ON tasks(account_id, status);
    CREATE INDEX IF NOT EXISTS idx_tasks_received_at ON tasks(received_at DESC);

    CREATE TABLE IF NOT EXISTS task_assignments (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      queue_position INTEGER NOT NULL DEFAULT 1,
      isolated_context_id TEXT NOT NULL,
      assigned_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_task_assignments_account ON task_assignments(account_id, assigned_at DESC);

    CREATE TABLE IF NOT EXISTS task_events (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      actor TEXT NOT NULL,
      detail TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_task_events_task_id ON task_events(task_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS task_approvals (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      decision TEXT NOT NULL,
      reviewer_id TEXT NOT NULL REFERENCES users(id),
      note TEXT,
      permissions_snapshot_json TEXT NOT NULL,
      decided_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS task_delivery_settings (
      account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      mode TEXT NOT NULL DEFAULT 'immediately',
      custom_delay_minutes INTEGER NOT NULL DEFAULT 60,
      is_paused INTEGER NOT NULL DEFAULT 0,
      next_expected_at TEXT,
      external_schedule_note TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      related_entity_type TEXT,
      related_entity_id TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, is_read, created_at DESC);

    CREATE TABLE IF NOT EXISTS app_adapters (
      id TEXT PRIMARY KEY,
      app_name TEXT NOT NULL,
      package_name TEXT NOT NULL UNIQUE,
      platform TEXT NOT NULL,
      schema_version TEXT NOT NULL DEFAULT '1.0.0',
      selector_strategy_json TEXT NOT NULL,
      capabilities_json TEXT NOT NULL,
      compatibility_status TEXT NOT NULL DEFAULT 'verified',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS universal_rules (
      id TEXT PRIMARY KEY,
      action_concept TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL,
      default_timeout_ms INTEGER NOT NULL DEFAULT 5000,
      retry_limit INTEGER NOT NULL DEFAULT 2,
      parameters_schema_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS training_sessions (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      target_app TEXT NOT NULL,
      target_platform TEXT NOT NULL,
      device_id TEXT,
      status TEXT NOT NULL DEFAULT 'recording',
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      ended_at TEXT
    );

    CREATE TABLE IF NOT EXISTS training_events (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES training_sessions(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      timestamp_ms INTEGER NOT NULL,
      spoken_instruction TEXT,
      screen_state TEXT NOT NULL,
      action_type TEXT NOT NULL,
      element_selector TEXT,
      resulting_state TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_training_events_session ON training_events(session_id, seq);

    CREATE TABLE IF NOT EXISTS training_workflows (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      target_app TEXT NOT NULL,
      target_platform TEXT NOT NULL,
      adapter_id TEXT REFERENCES app_adapters(id),
      status TEXT NOT NULL DEFAULT 'draft',
      current_version INTEGER NOT NULL DEFAULT 1,
      action_count INTEGER NOT NULL DEFAULT 0,
      required_permissions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS workflow_versions (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL REFERENCES training_workflows(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      schema_version TEXT NOT NULL DEFAULT '1.0.0',
      steps_json TEXT NOT NULL,
      validation_rules_json TEXT NOT NULL DEFAULT '{}',
      error_handling_json TEXT NOT NULL DEFAULT '{}',
      changelog TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(workflow_id, version_number)
    );

    CREATE TABLE IF NOT EXISTS workflow_steps (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL REFERENCES training_workflows(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      step_order INTEGER NOT NULL,
      universal_action TEXT NOT NULL,
      target_selector TEXT,
      parameters_json TEXT NOT NULL DEFAULT '{}',
      wait_condition_json TEXT NOT NULL DEFAULT '{}',
      error_policy TEXT NOT NULL DEFAULT 'stop_and_notify'
    );
    CREATE INDEX IF NOT EXISTS idx_workflow_steps_lookup ON workflow_steps(workflow_id, version_number, step_order);

    CREATE TABLE IF NOT EXISTS permissions (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scope_level TEXT NOT NULL,
      scope_target_id TEXT NOT NULL DEFAULT 'global',
      policy_json TEXT NOT NULL,
      emergency_stop INTEGER NOT NULL DEFAULT 0,
      version_number INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(owner_id, scope_level, scope_target_id)
    );

    CREATE TABLE IF NOT EXISTS permission_versions (
      id TEXT PRIMARY KEY,
      permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      policy_json TEXT NOT NULL,
      changed_by TEXT NOT NULL,
      change_reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS execution_logs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT REFERENCES training_workflows(id) ON DELETE SET NULL,
      task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
      account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
      step_order INTEGER NOT NULL DEFAULT 0,
      action TEXT NOT NULL,
      permission_result TEXT NOT NULL,
      status TEXT NOT NULL,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      detail TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ai_provider_settings (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 0,
      provider TEXT NOT NULL DEFAULT 'gemini',
      model TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
      training_only_isolation INTEGER NOT NULL DEFAULT 1,
      fast_mode INTEGER NOT NULL DEFAULT 1,
      auto_failover INTEGER NOT NULL DEFAULT 1,
      server_env_key_enabled INTEGER NOT NULL DEFAULT 1,
      usd_to_bdt_rate REAL NOT NULL DEFAULT 120,
      usage_requests INTEGER NOT NULL DEFAULT 0,
      usage_tokens INTEGER NOT NULL DEFAULT 0,
      last_test_status TEXT,
      last_test_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ai_api_keys (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'gemini',
      model TEXT NOT NULL DEFAULT 'gemini-3.5-flash-lite',
      base_url TEXT,
      api_key_encrypted TEXT NOT NULL,
      api_key_masked TEXT NOT NULL,
      is_free_tier INTEGER NOT NULL DEFAULT 1,
      credit_limit_usd REAL NOT NULL DEFAULT 0,
      credit_used_usd REAL NOT NULL DEFAULT 0,
      credit_limit_tokens INTEGER NOT NULL DEFAULT 0,
      tokens_input_used INTEGER NOT NULL DEFAULT 0,
      tokens_output_used INTEGER NOT NULL DEFAULT 0,
      tokens_total_used INTEGER NOT NULL DEFAULT 0,
      requests_total INTEGER NOT NULL DEFAULT 0,
      requests_failed INTEGER NOT NULL DEFAULT 0,
      input_price_per_1m REAL NOT NULL DEFAULT 0,
      output_price_per_1m REAL NOT NULL DEFAULT 0,
      priority INTEGER NOT NULL DEFAULT 100,
      enabled INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active',
      cooldown_until TEXT,
      last_error TEXT,
      last_latency_ms INTEGER,
      last_used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ai_api_keys_owner_prio ON ai_api_keys(owner_id, enabled, status, priority);
    CREATE INDEX IF NOT EXISTS idx_ai_api_keys_owner_provider ON ai_api_keys(owner_id, provider);

    CREATE TABLE IF NOT EXISTS ai_key_usage_logs (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key_id TEXT REFERENCES ai_api_keys(id) ON DELETE SET NULL,
      key_label TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      purpose TEXT NOT NULL,
      status TEXT NOT NULL,
      tokens_input INTEGER NOT NULL DEFAULT 0,
      tokens_output INTEGER NOT NULL DEFAULT 0,
      tokens_total INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      is_free_tier INTEGER NOT NULL DEFAULT 1,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ai_key_usage_owner ON ai_key_usage_logs(owner_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS device_registrations (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_name TEXT NOT NULL,
      device_model TEXT NOT NULL,
      android_version TEXT NOT NULL,
      app_version TEXT NOT NULL,
      auth_token_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'offline',
      permissions_granted_json TEXT NOT NULL DEFAULT '{}',
      last_seen_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      ip_address TEXT,
      detail_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS scheduled_jobs (
      id TEXT PRIMARY KEY,
      job_type TEXT NOT NULL,
      account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
      payload_json TEXT NOT NULL,
      run_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due ON scheduled_jobs(status, run_at);

    CREATE TABLE IF NOT EXISTS connector_configs (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      auto_relay_to_apk INTEGER NOT NULL DEFAULT 1,
      sync_approved_workflows INTEGER NOT NULL DEFAULT 1,
      enforce_permission_gate INTEGER NOT NULL DEFAULT 1,
      downstream_apk_endpoint TEXT NOT NULL DEFAULT 'ws://localhost:3000/ws?client=android',
      last_relay_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS assistant_memories (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      trigger_phrase TEXT NOT NULL,
      instruction_text TEXT NOT NULL,
      linked_workflow_id TEXT REFERENCES training_workflows(id) ON DELETE SET NULL,
      source TEXT NOT NULL DEFAULT 'chat_taught',
      usage_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_assistant_memories_owner ON assistant_memories(owner_id, updated_at DESC);
  `);

  // Safe idempotent column migrations for pre-existing local/cloud databases
  const taskCols = (db.prepare(`PRAGMA table_info(tasks)`).all() as Array<{ name: string }>).map((c) => c.name);
  if (!taskCols.includes('provider_id')) {
    db.exec(`ALTER TABLE tasks ADD COLUMN provider_id TEXT`);
  }
  if (!taskCols.includes('reward_amount')) {
    db.exec(`ALTER TABLE tasks ADD COLUMN reward_amount REAL NOT NULL DEFAULT 0`);
  }
  if (!taskCols.includes('currency')) {
    db.exec(`ALTER TABLE tasks ADD COLUMN currency TEXT NOT NULL DEFAULT 'BDT'`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_tasks_provider_id ON tasks(provider_id)`);

  const accCols = (db.prepare(`PRAGMA table_info(accounts)`).all() as Array<{ name: string }>).map((c) => c.name);
  if (!accCols.includes('source_device_id')) {
    db.exec(`ALTER TABLE accounts ADD COLUMN source_device_id TEXT`);
  }

  const provCols = (db.prepare(`PRAGMA table_info(task_providers)`).all() as Array<{ name: string }>).map((c) => c.name);
  if (!provCols.includes('account_sync_url')) {
    db.exec(`ALTER TABLE task_providers ADD COLUMN account_sync_url TEXT`);
  }

  const aiCols = (db.prepare(`PRAGMA table_info(ai_provider_settings)`).all() as Array<{ name: string }>).map((c) => c.name);
  if (!aiCols.includes('training_only_isolation')) {
    db.exec(`ALTER TABLE ai_provider_settings ADD COLUMN training_only_isolation INTEGER NOT NULL DEFAULT 1`);
  }
  if (!aiCols.includes('fast_mode')) {
    db.exec(`ALTER TABLE ai_provider_settings ADD COLUMN fast_mode INTEGER NOT NULL DEFAULT 1`);
  }
  if (!aiCols.includes('auto_failover')) {
    db.exec(`ALTER TABLE ai_provider_settings ADD COLUMN auto_failover INTEGER NOT NULL DEFAULT 1`);
  }
  if (!aiCols.includes('usd_to_bdt_rate')) {
    db.exec(`ALTER TABLE ai_provider_settings ADD COLUMN usd_to_bdt_rate REAL NOT NULL DEFAULT 120`);
  }
  if (!aiCols.includes('server_env_key_enabled')) {
    db.exec(`ALTER TABLE ai_provider_settings ADD COLUMN server_env_key_enabled INTEGER NOT NULL DEFAULT 1`);
  }

  seedPlatformDefaults(db);
}

function seedPlatformDefaults(db: DatabaseSync) {
  const existingAdapters = db.prepare('SELECT COUNT(*) as cnt FROM app_adapters').get() as { cnt: number };
  if (existingAdapters.cnt === 0) {
    const adapters = [
      {
        id: 'adapter_instagram',
        app_name: 'Instagram',
        package_name: 'com.instagram.android',
        platform: 'instagram',
        schema_version: '1.0.0',
        selector_strategy_json: JSON.stringify({
          primary: 'accessibility_id',
          fallbacks: ['content_desc', 'text_match'],
          supports_webview: false,
          notes: 'Blocks third-party iframe embedding via X-Frame-Options/CSP; use isolated remote browser worker or Android Accessibility.',
        }),
        capabilities_json: JSON.stringify(['navigation', 'scrolling', 'search', 'page_recognition', 'element_recognition']),
        compatibility_status: 'verified',
      },
      {
        id: 'adapter_youtube',
        app_name: 'YouTube',
        package_name: 'com.google.android.youtube',
        platform: 'youtube',
        schema_version: '1.0.0',
        selector_strategy_json: JSON.stringify({
          primary: 'accessibility_id',
          fallbacks: ['resource_id', 'aria_label'],
          supports_webview: false,
          notes: 'Supports channel search and profile verification via Accessibility nodes.',
        }),
        capabilities_json: JSON.stringify(['navigation', 'scrolling', 'search', 'text_entry', 'page_recognition']),
        compatibility_status: 'verified',
      },
      {
        id: 'adapter_chrome',
        app_name: 'Google Chrome',
        package_name: 'com.android.chrome',
        platform: 'web',
        schema_version: '1.0.0',
        selector_strategy_json: JSON.stringify({
          primary: 'css_selector',
          fallbacks: ['aria_label', 'xpath'],
          supports_webview: true,
          notes: 'Full DOM & URL navigation support inside embedded workspace for compliant websites.',
        }),
        capabilities_json: JSON.stringify(['navigation', 'scrolling', 'search', 'text_entry', 'page_recognition', 'element_recognition', 'completion_verification']),
        compatibility_status: 'verified',
      },
      {
        id: 'adapter_sandbox_web',
        app_name: 'Test Workspace Web',
        package_name: 'app.workspace.sandbox',
        platform: 'web',
        schema_version: '1.0.0',
        selector_strategy_json: JSON.stringify({
          primary: 'data_testid',
          fallbacks: ['css_selector', 'text_match'],
          supports_webview: true,
          notes: 'Built-in isolated workspace sandbox for testing workflows and session isolation.',
        }),
        capabilities_json: JSON.stringify(['navigation', 'scrolling', 'search', 'text_entry', 'page_recognition', 'element_recognition', 'wait_for_loading', 'error_detection', 'completion_verification']),
        compatibility_status: 'verified',
      },
    ];
    const stmt = db.prepare(`
      INSERT INTO app_adapters (id, app_name, package_name, platform, schema_version, selector_strategy_json, capabilities_json, compatibility_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const a of adapters) {
      stmt.run(a.id, a.app_name, a.package_name, a.platform, a.schema_version, a.selector_strategy_json, a.capabilities_json, a.compatibility_status);
    }
  }

  // Ensure Phone Screen / Home Launcher universal adapter always exists for full-phone teaching
  db.prepare(`
    INSERT OR IGNORE INTO app_adapters (id, app_name, package_name, platform, schema_version, selector_strategy_json, capabilities_json, compatibility_status)
    VALUES (?, ?, ?, ?, '1.0.0', ?, ?, 'verified')
  `).run(
    'adapter_phone_home',
    'Phone Screen & All Apps',
    'com.android.launcher',
    'phone_screen',
    JSON.stringify({
      primary: 'accessibility_id',
      fallbacks: ['content_desc', 'text_match', 'package_launch'],
      supports_webview: false,
      notes: 'Full Android phone-wide screen observation starting from Home screen to any installed app (YouTube, Instagram, Chrome, etc.).',
    }),
    JSON.stringify([
      'navigation',
      'scrolling',
      'search',
      'text_entry',
      'page_recognition',
      'element_recognition',
      'screen_state_detection',
      'wait_for_loading',
      'error_detection',
      'completion_verification',
    ])
  );

  const existingRules = db.prepare('SELECT COUNT(*) as cnt FROM universal_rules').get() as { cnt: number };
  if (existingRules.cnt === 0) {
    const concepts = [
      ['navigation', 'Open a target URL or deep link inside the active workspace or app.', 5000, 2, { url: 'string' }],
      ['scroll', 'Scroll vertically or horizontally to reveal target elements.', 2500, 1, { direction: 'up|down', amount: 'number' }],
      ['search', 'Locate a search input, submit a query, and await results.', 6000, 2, { query: 'string' }],
      ['text_entry', 'Enter verified text into an identified editable node.', 3000, 1, { selector: 'string', value: 'string' }],
      ['page_recognition', 'Verify the active page or activity matches expected route/title.', 4000, 2, { expectedTitle: 'string' }],
      ['element_recognition', 'Wait for and verify presence of an interface element.', 5000, 2, { selector: 'string' }],
      ['screen_state_detection', 'Detect screen transitions, login prompts, or CAPTCHA gates.', 3000, 1, { expectedState: 'string' }],
      ['wait_for_loading', 'Pause execution until network or UI spinner settles.', 8000, 1, { timeoutMs: 'number' }],
      ['error_detection', 'Inspect screen for expired session, missing element, or platform block.', 2000, 0, { stopOnMatch: 'boolean' }],
      ['completion_verification', 'Confirm target outcome before requesting task completion.', 4000, 1, { verificationRule: 'string' }],
    ] as const;

    const stmt = db.prepare(`
      INSERT INTO universal_rules (id, action_concept, description, default_timeout_ms, retry_limit, parameters_schema_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const [concept, desc, timeout, retries, schema] of concepts) {
      stmt.run(`rule_${concept}`, concept, desc, timeout, retries, JSON.stringify(schema));
    }
  }
}

export function seedOwnerWorkspace(db: DatabaseSync, ownerId: string) {
  const existingAccounts = db.prepare('SELECT COUNT(*) as cnt FROM accounts WHERE owner_id = ?').get(ownerId) as { cnt: number };
  if (existingAccounts.cnt > 0) return;

  const defaultGlobalPolicy = {
    screen_observation: 'confirm',
    voice_recognition: 'confirm',
    navigation: 'allow',
    scrolling: 'allow',
    search: 'allow',
    text_entry: 'confirm',
    click: 'confirm',
    form_submission: 'confirm',
    file_upload: 'confirm',
    file_download: 'confirm',
    account_logout: 'confirm',
    delete_content: 'block',
    sensitive_account_changes: 'block',
  };

  db.prepare(`
    INSERT INTO permissions (id, owner_id, scope_level, scope_target_id, policy_json, emergency_stop, version_number)
    VALUES (?, ?, 'global', 'global', ?, 0, 1)
  `).run(`perm_global_${ownerId}`, ownerId, JSON.stringify(defaultGlobalPolicy));

  db.prepare(`
    INSERT INTO permission_versions (id, permission_id, version_number, policy_json, changed_by, change_reason)
    VALUES (?, ?, 1, ?, ?, 'Initial owner baseline policy')
  `).run(`pv_${generateToken(8)}`, `perm_global_${ownerId}`, JSON.stringify(defaultGlobalPolicy), ownerId);

  db.prepare(`
    INSERT INTO ai_provider_settings (id, owner_id, enabled, provider, model, fast_mode, auto_failover, usd_to_bdt_rate, usage_requests, usage_tokens)
    VALUES (?, ?, ?, 'gemini', 'gemini-3.5-flash-lite', 1, 1, 120, 0, 0)
  `).run(`ai_${ownerId}`, ownerId, process.env.GEMINI_API_KEY ? 1 : 0);

  const defaultSecret = process.env.EXTERNAL_WEBHOOK_SECRET || generateToken(24);
  const sampleApiKey = `aap_${generateToken(16)}`;
  db.prepare(`
    INSERT INTO external_integrations (id, owner_id, provider_name, api_key_hash, api_key_prefix, webhook_secret_encrypted, callback_url, enabled)
    VALUES (?, ?, 'Primary External Task Manager', ?, ?, ?, '', 1)
  `).run(`int_${ownerId}`, ownerId, hashToken(sampleApiKey), sampleApiKey.slice(0, 10), encryptSecret(defaultSecret));

  const starterAccounts = [
    { num: 1, platform: 'instagram', username: '@user_one', display: 'Account 01', mode: 'immediately', login: 'logged_in', session: 'active' },
    { num: 2, platform: 'instagram', username: '@user_two', display: 'Account 02', mode: '1_day', login: 'logged_in', session: 'active' },
    { num: 3, platform: 'youtube', username: '@user_three', display: 'Account 03', mode: '2_days', login: 'logged_in', session: 'active' },
    { num: 4, platform: 'web', username: '@user_four', display: 'Account 04', mode: '3_days', login: 'logged_in', session: 'active' },
    { num: 5, platform: 'instagram', username: '@user_five', display: 'Account 05', mode: 'external_controlled', login: 'logged_out', session: 'idle' },
  ];

  const nowIso = new Date().toISOString();
  const insertAcc = db.prepare(`
    INSERT INTO accounts (id, owner_id, account_number, platform, username, display_name, login_status, session_status, last_activity_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertSess = db.prepare(`
    INSERT INTO account_sessions (id, account_id, isolation_partition, encrypted_storage_vault, last_verified_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertCtx = db.prepare(`
    INSERT INTO browser_contexts (id, account_id, worker_status, current_url, page_title, navigation_history_json, last_heartbeat_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertDeliv = db.prepare(`
    INSERT INTO task_delivery_settings (account_id, mode, custom_delay_minutes, is_paused, external_schedule_note)
    VALUES (?, ?, 60, 0, ?)
  `);

  const createdAccountIds: string[] = [];
  for (const a of starterAccounts) {
    const accId = `account_0${a.num}`;
    createdAccountIds.push(accId);
    insertAcc.run(accId, ownerId, a.num, a.platform, a.username, a.display, a.login, a.session, nowIso);
    const vault = encryptSecret(JSON.stringify({
      partition: `persist:${accId}`,
      cookies: [],
      localStorage: { workspaceOwner: a.username, isolated: 'true' },
      createdAt: nowIso,
    }));
    insertSess.run(`sess_${accId}`, accId, `persist:${accId}`, vault, nowIso);
    const defaultUrl = a.platform === 'web' ? 'https://example.com' : `https://workspace.internal/${a.platform}/${a.username.replace('@', '')}`;
    insertCtx.run(
      `ctx_${accId}`,
      accId,
      a.session === 'active' ? 'ready' : 'idle',
      defaultUrl,
      `${a.display} (${a.username})`,
      JSON.stringify([{ url: defaultUrl, title: `${a.display} Workspace`, timestamp: nowIso }]),
      nowIso
    );
    insertDeliv.run(
      accId,
      a.mode,
      a.mode === 'external_controlled' ? 'Managed by external task provider schedule' : null
    );
  }

  // Seed initial real tasks distributed across Account 01..05 so DB stats are backed by real rows
  const starterTasks = [
    { id: 'task_1001', ext: 'ext_1001', acc: 'account_01', plat: 'instagram', title: 'Review profile content', desc: 'Open the specified content and review profile metadata before confirming.', url: 'https://instagram.com/p/sample-review-01', status: 'pending_approval', approval: 'pending', daysAgo: 0 },
    { id: 'task_1002', ext: 'ext_1002', acc: 'account_02', plat: 'instagram', title: 'Check new post visibility', desc: 'Verify post layout and caption formatting in Account 02 workspace.', url: 'https://instagram.com/p/sample-check-02', status: 'in_progress', approval: 'approved', daysAgo: 1 },
    { id: 'task_1003', ext: 'ext_1003', acc: 'account_03', plat: 'youtube', title: 'Validate channel link', desc: 'Open target channel profile and verify reference URL.', url: 'https://youtube.com/@user_three', status: 'completed', approval: 'approved', daysAgo: 1 },
    { id: 'task_1004', ext: 'ext_1004', acc: 'account_04', plat: 'web', title: 'Inspect target landing page', desc: 'Verify embedded workspace rendering and page title.', url: 'https://example.com', status: 'rejected', approval: 'rejected', daysAgo: 2 },
    { id: 'task_1005', ext: 'ext_1005', acc: 'account_05', plat: 'instagram', title: 'Open channel settings', desc: 'Review account connection state and confirm active session.', url: 'https://instagram.com/accounts/edit', status: 'completed', approval: 'approved', daysAgo: 3 },
    { id: 'task_1006', ext: 'ext_1006', acc: 'account_01', plat: 'instagram', title: 'Audit bio link formatting', desc: 'Confirm profile link matches latest campaign brief.', url: 'https://instagram.com/user_one', status: 'completed', approval: 'approved', daysAgo: 4 },
    { id: 'task_1007', ext: 'ext_1007', acc: 'account_02', plat: 'instagram', title: 'Verify tagged media queue', desc: 'Inspect pending tagged items for Account 02.', url: 'https://instagram.com/user_two/tagged', status: 'completed', approval: 'approved', daysAgo: 5 },
    { id: 'task_1008', ext: 'ext_1008', acc: 'account_03', plat: 'youtube', title: 'Review playlist order', desc: 'Confirm video sequence inside Account 03 channel workspace.', url: 'https://youtube.com/playlist?list=PL01', status: 'failed', approval: 'approved', daysAgo: 2, fail: 'Session verification timed out; manual re-login requested.' },
  ];

  const insTask = db.prepare(`
    INSERT INTO tasks (id, owner_id, external_task_id, account_id, platform, title, description, target_url, task_type, status, approval_status, received_at, completed_at, failure_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual_review', ?, ?, ?, ?, ?)
  `);
  const insAssign = db.prepare(`
    INSERT INTO task_assignments (id, task_id, account_id, queue_position, isolated_context_id)
    VALUES (?, ?, ?, 1, ?)
  `);
  const insEvt = db.prepare(`
    INSERT INTO task_events (id, task_id, account_id, event_type, actor, detail)
    VALUES (?, ?, ?, ?, 'system', ?)
  `);

  for (const t of starterTasks) {
    const dt = new Date(Date.now() - t.daysAgo * 86400_000).toISOString();
    const comp = t.status === 'completed' ? dt : null;
    insTask.run(t.id, ownerId, t.ext, t.acc, t.plat, t.title, t.desc, t.url, t.status, t.approval, dt, comp, t.fail || null);
    insAssign.run(`assign_${t.id}`, t.id, t.acc, `ctx_${t.acc}`);
    insEvt.run(`evt_${t.id}_1`, t.id, t.acc, 'received', `Assigned to ${t.acc} via external intake`);
  }

  // Seed initial reviewed workflow in Training Library
  const wfId = 'wf_youtube_channel_check';
  const steps = [
    { step_order: 1, universal_action: 'navigation', target_selector: 'app://com.google.android.youtube', parameters: { url: 'https://youtube.com' }, wait_condition: { type: 'wait_for_loading', timeoutMs: 5000 }, error_policy: 'stop_and_notify' },
    { step_order: 2, universal_action: 'search', target_selector: 'accessibility:search_button', parameters: { query: '{{channel_name}}' }, wait_condition: { type: 'element_recognition', timeoutMs: 4000 }, error_policy: 'stop_and_notify' },
    { step_order: 3, universal_action: 'page_recognition', target_selector: 'accessibility:channel_header', parameters: { expectedTitle: 'Channel Profile' }, wait_condition: { type: 'wait_for_loading', timeoutMs: 3000 }, error_policy: 'stop_and_notify' },
    { step_order: 4, universal_action: 'completion_verification', target_selector: 'accessibility:profile_verified', parameters: { verificationRule: 'channel_header_visible' }, wait_condition: { type: 'none', timeoutMs: 1000 }, error_policy: 'stop_and_notify' },
  ];
  db.prepare(`
    INSERT INTO training_workflows (id, owner_id, name, target_app, target_platform, adapter_id, status, current_version, action_count, required_permissions_json)
    VALUES (?, ?, 'YouTube Channel Profile Navigation', 'YouTube', 'youtube', 'adapter_youtube', 'approved', 1, ?, ?)
  `).run(wfId, ownerId, steps.length, JSON.stringify(['navigation', 'search', 'screen_observation']));

  db.prepare(`
    INSERT INTO workflow_versions (id, workflow_id, version_number, schema_version, steps_json, validation_rules_json, error_handling_json, changelog)
    VALUES (?, ?, 1, '1.0.0', ?, ?, ?, 'Reviewed and approved from live voice training session')
  `).run(`wv_${wfId}_1`, wfId, JSON.stringify(steps), JSON.stringify({ requireAdapterMatch: true }), JSON.stringify({ onMissingElement: 'stop_and_notify' }));

  const insStep = db.prepare(`
    INSERT INTO workflow_steps (id, workflow_id, version_number, step_order, universal_action, target_selector, parameters_json, wait_condition_json, error_policy)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?)
  `);
  for (const s of steps) {
    insStep.run(`ws_${wfId}_${s.step_order}`, wfId, s.step_order, s.universal_action, s.target_selector, JSON.stringify(s.parameters), JSON.stringify(s.wait_condition), s.error_policy);
  }

  db.prepare(`
    INSERT INTO notifications (id, user_id, type, title, message, related_entity_type, related_entity_id, is_read)
    VALUES (?, ?, 'approval_required', 'Task awaiting approval', 'Account 01 received "Review profile content" and requires owner review.', 'task', 'task_1001', 0)
  `).run(`notif_${generateToken(6)}`, ownerId);
}
