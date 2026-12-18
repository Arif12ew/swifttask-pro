-- Production PostgreSQL Schema for AI Automation Platform
-- Matches runtime SQLite schema for parity between development and cloud deployment.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner',
  avatar_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
  last_activity_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(owner_id, platform, username)
);
CREATE INDEX IF NOT EXISTS idx_accounts_owner_id ON accounts(owner_id);

CREATE TABLE IF NOT EXISTS account_sessions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  isolation_partition TEXT NOT NULL UNIQUE,
  encrypted_storage_vault TEXT NOT NULL,
  session_expires_at TIMESTAMPTZ,
  last_verified_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS browser_contexts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  worker_status TEXT NOT NULL DEFAULT 'idle',
  current_url TEXT NOT NULL DEFAULT 'about:workspace',
  page_title TEXT NOT NULL DEFAULT 'Account Workspace',
  navigation_history_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_error TEXT,
  last_heartbeat_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS external_integrations (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_name TEXT NOT NULL,
  api_key_hash TEXT NOT NULL,
  webhook_secret_encrypted TEXT NOT NULL,
  callback_url TEXT,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS external_webhooks (
  id TEXT PRIMARY KEY,
  integration_id TEXT REFERENCES external_integrations(id) ON DELETE SET NULL,
  external_task_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  signature_valid BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'accepted',
  payload_json JSONB NOT NULL,
  error_message TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_external_webhooks_task_id ON external_webhooks(external_task_id);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  external_task_id TEXT UNIQUE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  target_url TEXT NOT NULL,
  task_type TEXT NOT NULL DEFAULT 'manual_review',
  status TEXT NOT NULL DEFAULT 'pending_approval',
  approval_status TEXT NOT NULL DEFAULT 'pending',
  scheduled_for TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  failure_reason TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tasks_account_status ON tasks(account_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_received_at ON tasks(received_at DESC);

CREATE TABLE IF NOT EXISTS task_assignments (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  queue_position INTEGER NOT NULL DEFAULT 1,
  isolated_context_id TEXT NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_task_assignments_account ON task_assignments(account_id, assigned_at DESC);

CREATE TABLE IF NOT EXISTS task_events (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_task_events_task_id ON task_events(task_id, created_at DESC);

CREATE TABLE IF NOT EXISTS task_approvals (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  decision TEXT NOT NULL,
  reviewer_id TEXT NOT NULL REFERENCES users(id),
  note TEXT,
  permissions_snapshot_json JSONB NOT NULL,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS task_delivery_settings (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  mode TEXT NOT NULL DEFAULT 'immediately',
  custom_delay_minutes INTEGER NOT NULL DEFAULT 60,
  is_paused BOOLEAN NOT NULL DEFAULT FALSE,
  next_expected_at TIMESTAMPTZ,
  external_schedule_note TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  related_entity_type TEXT,
  related_entity_id TEXT,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS app_adapters (
  id TEXT PRIMARY KEY,
  app_name TEXT NOT NULL,
  package_name TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL,
  schema_version TEXT NOT NULL DEFAULT '1.0.0',
  selector_strategy_json JSONB NOT NULL,
  capabilities_json JSONB NOT NULL,
  compatibility_status TEXT NOT NULL DEFAULT 'verified',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS universal_rules (
  id TEXT PRIMARY KEY,
  action_concept TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  default_timeout_ms INTEGER NOT NULL DEFAULT 5000,
  retry_limit INTEGER NOT NULL DEFAULT 2,
  parameters_schema_json JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS training_sessions (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  target_app TEXT NOT NULL,
  target_platform TEXT NOT NULL,
  device_id TEXT,
  status TEXT NOT NULL DEFAULT 'recording',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS training_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES training_sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  timestamp_ms BIGINT NOT NULL,
  spoken_instruction TEXT,
  screen_state TEXT NOT NULL,
  action_type TEXT NOT NULL,
  element_selector TEXT,
  resulting_state TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb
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
  required_permissions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS workflow_versions (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES training_workflows(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  schema_version TEXT NOT NULL DEFAULT '1.0.0',
  steps_json JSONB NOT NULL,
  validation_rules_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_handling_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  changelog TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(workflow_id, version_number)
);

CREATE TABLE IF NOT EXISTS workflow_steps (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES training_workflows(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  step_order INTEGER NOT NULL,
  universal_action TEXT NOT NULL,
  target_selector TEXT,
  parameters_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  wait_condition_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_policy TEXT NOT NULL DEFAULT 'stop_and_notify'
);
CREATE INDEX IF NOT EXISTS idx_workflow_steps_lookup ON workflow_steps(workflow_id, version_number, step_order);

CREATE TABLE IF NOT EXISTS permissions (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope_level TEXT NOT NULL,
  scope_target_id TEXT NOT NULL DEFAULT 'global',
  policy_json JSONB NOT NULL,
  emergency_stop BOOLEAN NOT NULL DEFAULT FALSE,
  version_number INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(owner_id, scope_level, scope_target_id)
);

CREATE TABLE IF NOT EXISTS permission_versions (
  id TEXT PRIMARY KEY,
  permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL,
  policy_json JSONB NOT NULL,
  changed_by TEXT NOT NULL,
  change_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_provider_settings (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  provider TEXT NOT NULL DEFAULT 'gemini',
  model TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
  usage_requests INTEGER NOT NULL DEFAULT 0,
  usage_tokens INTEGER NOT NULL DEFAULT 0,
  last_test_status TEXT,
  last_test_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS device_registrations (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  device_model TEXT NOT NULL,
  android_version TEXT NOT NULL,
  app_version TEXT NOT NULL,
  auth_token_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'offline',
  permissions_granted_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  ip_address TEXT,
  detail_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id TEXT PRIMARY KEY,
  job_type TEXT NOT NULL,
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  payload_json JSONB NOT NULL,
  run_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due ON scheduled_jobs(status, run_at);
