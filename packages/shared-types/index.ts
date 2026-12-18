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
