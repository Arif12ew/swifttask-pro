export type AccountLoginStatus = 'logged_in' | 'logged_out' | 'attention_required';
export type AccountSessionStatus = 'active' | 'idle' | 'disconnected' | 'expired';

export type TaskStatus =
  | 'new'
  | 'pending_approval'
  | 'approved'
  | 'ready'
  | 'in_progress'
  | 'completed'
  | 'rejected'
  | 'skipped'
  | 'failed'
  | 'cancelled'
  | 'waiting_for_next_task';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected';

export type DeliveryMode =
  | 'immediately'
  | '1_day'
  | '2_days'
  | '3_days'
  | 'custom'
  | 'external_controlled'
  | 'paused';

export type PermissionRule = 'allow' | 'confirm' | 'block';

export type PermissionScope = 'global' | 'account' | 'workflow';

export interface AccountRecord {
  id: string;
  account_number: number;
  platform: string;
  username: string;
  display_name: string;
  profile_image: string | null;
  login_status: AccountLoginStatus;
  session_status: AccountSessionStatus;
  isolation_partition?: string;
  last_activity_at: string | null;
  delivery_mode: DeliveryMode;
  custom_delay_minutes: number;
  is_paused: boolean;
  next_expected_at: string | null;
  stats: {
    total: number;
    completed: number;
    rejected: number;
    skipped?: number;
    failed: number;
    pending: number;
    total_earnings?: number;
    completion_rate: number;
    rejection_rate: number;
    last_task_received: string | null;
    last_task_completed: string | null;
  };
}

export interface TaskRecord {
  id: string;
  external_task_id: string | null;
  provider_id?: string | null;
  provider_name?: string | null;
  account_id: string;
  account_number?: number;
  username?: string;
  isolation_partition?: string;
  platform: string;
  title: string;
  description: string;
  target_url: string;
  task_type: string;
  status: TaskStatus;
  approval_status: ApprovalStatus;
  reward_amount?: number;
  currency?: string;
  scheduled_for: string | null;
  received_at: string;
  completed_at: string | null;
  failure_reason: string | null;
  metadata_json: string;
}

export interface TaskProviderConfig {
  id: string;
  name: string;
  api_base_url: string;
  account_sync_url?: string | null;
  api_key_masked: string;
  auth_header_name: 'X-API-Key' | 'Authorization';
  currency: string;
  default_reward: number;
  auto_fetch_next: boolean;
  enabled: boolean;
  last_sync_at: string | null;
  last_sync_status: string | null;
  last_error: string | null;
  created_at: string;
}

export interface ProviderAccountLink {
  id: string;
  provider_id: string;
  provider_name: string;
  account_id: string;
  account_number: number;
  username: string;
  display_name: string;
  platform: string;
  login_status: AccountLoginStatus;
  isolation_partition: string;
  approval_status: 'pending' | 'approved' | 'rejected';
  provider_sync_status: 'unlinked' | 'synced' | 'failed';
  external_account_ref: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  approved_at: string | null;
}

export interface TaskProviderAnalytics {
  summary: {
    total_received: number;
    approved_count: number;
    completed_count: number;
    rejected_count: number;
    skipped_count: number;
    failed_count: number;
    pending_count: number;
    total_earnings: number;
    pending_earnings: number;
    currency: string;
  };
  perProvider: Array<{
    provider_id: string;
    provider_name: string;
    currency: string;
    total_received: number;
    approved_count: number;
    completed_count: number;
    rejected_count: number;
    skipped_count: number;
    total_earnings: number;
  }>;
  perAccount: Array<{
    account_id: string;
    account_number: number;
    username: string;
    display_name: string;
    platform: string;
    login_status: AccountLoginStatus;
    received: number;
    approved: number;
    completed: number;
    rejected: number;
    skipped: number;
    earnings: number;
  }>;
  recentTasks: TaskRecord[];
}

export interface WorkflowStep {
  step_order: number;
  universal_action: string;
  target_selector: string;
  parameters: Record<string, unknown>;
  wait_condition: {
    type: string;
    timeoutMs: number;
  };
  error_policy: 'stop_and_notify' | 'retry' | 'skip';
}

export interface TrainingWorkflowRecord {
  id: string;
  name: string;
  target_app: string;
  target_platform: string;
  adapter_id: string | null;
  status: 'draft' | 'approved' | 'active' | 'disabled' | 'archived';
  current_version: number;
  action_count: number;
  required_permissions: string[];
  created_at: string;
  updated_at: string;
  steps?: WorkflowStep[];
}

export interface NotificationRecord {
  id: string;
  type: string;
  title: string;
  message: string;
  related_entity_type: string | null;
  related_entity_id: string | null;
  is_read: boolean;
  created_at: string;
}

export interface BrowserContextSnapshot {
  account_id: string;
  isolation_partition: string;
  worker_status: 'idle' | 'ready' | 'loading' | 'blocked_by_target' | 'error';
  current_url: string;
  page_title: string;
  navigation_history: Array<{ url: string; title: string; timestamp: string }>;
  embed_mode: 'sandbox' | 'proxied_html' | 'remote_worker_required';
  limitation_notice: string | null;
  http_status: number | null;
  response_headers_summary: Record<string, string>;
  preview_html: string | null;
  last_heartbeat_at: string | null;
}

export interface DashboardSummary {
  totals: {
    totalAccounts: number;
    activeAccounts: number;
    totalTasks: number;
    completedTasks: number;
    pendingTasks: number;
    rejectedTasks: number;
    failedTasks: number;
    awaitingApproval: number;
  };
  timeline: Array<{
    date: string;
    label: string;
    completed: number;
    rejected: number;
    failed: number;
  }>;
  accounts: AccountRecord[];
  androidConnected: boolean;
}

export type AiKeyProvider =
  | 'gemini'
  | 'groq'
  | 'openrouter'
  | 'openai'
  | 'deepseek'
  | 'mistral'
  | 'anthropic'
  | 'custom';

export type AiKeyStatus = 'active' | 'cooldown' | 'exhausted' | 'error' | 'disabled';

export interface AiKeyRecord {
  id: string;
  label: string;
  provider: AiKeyProvider;
  model: string;
  base_url: string | null;
  api_key_masked: string;
  is_free_tier: boolean;
  credit_limit_usd: number;
  credit_used_usd: number;
  credit_remaining_usd: number | null;
  credit_limit_tokens: number;
  tokens_input_used: number;
  tokens_output_used: number;
  tokens_total_used: number;
  tokens_remaining: number | null;
  requests_total: number;
  requests_failed: number;
  input_price_per_1m: number;
  output_price_per_1m: number;
  priority: number;
  enabled: boolean;
  status: AiKeyStatus;
  cooldown_until: string | null;
  last_error: string | null;
  last_latency_ms: number | null;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiKeyUsageLog {
  id: string;
  key_id: string | null;
  key_label: string;
  provider: string;
  model: string;
  purpose: string;
  status: 'success' | 'failover' | 'error';
  tokens_input: number;
  tokens_output: number;
  tokens_total: number;
  cost_usd: number;
  is_free_tier: boolean;
  latency_ms: number;
  error_message: string | null;
  created_at: string;
}

export interface AiKeyProviderBreakdown {
  provider: string;
  total_keys: number;
  active_keys: number;
  exhausted_keys: number;
  cooldown_keys: number;
  error_keys: number;
  disabled_keys: number;
  free_keys: number;
  paid_keys: number;
  tokens_total_used: number;
  requests_total: number;
  credit_limit_usd: number;
  credit_used_usd: number;
  credit_remaining_usd: number;
  has_unlimited_free: boolean;
}

export interface AiKeyPoolResponse {
  keys: AiKeyRecord[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  summary: {
    total_keys: number;
    active_keys: number;
    cooldown_keys: number;
    exhausted_keys: number;
    error_keys: number;
    disabled_keys: number;
    free_keys: number;
    paid_keys: number;
    total_tokens_input: number;
    total_tokens_output: number;
    total_tokens_used: number;
    total_requests: number;
    total_failed_requests: number;
    total_credit_limit_usd: number;
    total_credit_used_usd: number;
    total_credit_remaining_usd: number;
    avg_latency_ms: number;
    server_env_key_configured: boolean;
    server_env_key_enabled: boolean;
    fast_mode: boolean;
    auto_failover: boolean;
    usd_to_bdt_rate: number;
    default_model: string;
  };
  providerBreakdown: AiKeyProviderBreakdown[];
  recentLogs: AiKeyUsageLog[];
}

