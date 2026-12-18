import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Pause,
  Play,
  Send,
  ShieldCheck,
  SkipForward,
  X,
} from 'lucide-react';
import type { AccountRecord, DeliveryMode, TaskRecord } from '../../packages/shared-types/index.ts';
import { apiRequest } from '../lib/api';
import { VirtualList } from '../components/VirtualList';

interface TaskCenterViewProps {
  accounts: AccountRecord[];
  initialSearch?: string;
  onOpenAccountWorkspace: (accountId: string) => void;
  onRefreshDashboard: () => void;
}

export const TaskCenterView: React.FC<TaskCenterViewProps> = ({
  accounts,
  initialSearch = '',
  onOpenAccountWorkspace,
  onRefreshDashboard,
}) => {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [statusFilter, setStatusFilter] = useState('all');
  const [accountFilter, setAccountFilter] = useState('all');
  const [search, setSearch] = useState(initialSearch);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setSearch(initialSearch);
    setPage(1);
  }, [initialSearch]);

  const [selectedTask, setSelectedTask] = useState<TaskRecord | null>(null);
  const [taskEvents, setTaskEvents] = useState<Array<{ id: string; event_type: string; actor: string; detail: string; created_at: string }>>([]);
  const [confirmCompleteModal, setConfirmCompleteModal] = useState(false);
  const [completionNote, setCompletionNote] = useState('Verified content inside isolated account workspace');
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Delivery schedule editor state
  const [deliveryAccountId, setDeliveryAccountId] = useState(accounts[0]?.id || '');
  const selectedDeliveryAccount = accounts.find((a) => a.id === deliveryAccountId) || accounts[0] || null;
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>(selectedDeliveryAccount?.delivery_mode || 'immediately');
  const [customMinutes, setCustomMinutes] = useState(selectedDeliveryAccount?.custom_delay_minutes || 60);

  useEffect(() => {
    if (selectedDeliveryAccount) {
      setDeliveryMode(selectedDeliveryAccount.delivery_mode);
      setCustomMinutes(selectedDeliveryAccount.custom_delay_minutes || 60);
    }
  }, [selectedDeliveryAccount?.id]);

  const fetchTasks = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        page: String(page),
        limit: '40',
        status: statusFilter,
        accountId: accountFilter,
        search,
      });
      const res = await apiRequest<{
        tasks: TaskRecord[];
        pagination: { page: number; totalPages: number; total: number };
      }>(`/api/tasks?${qs.toString()}`);
      setTasks(res.tasks);
      setTotalPages(res.pagination.totalPages);
      setTotalCount(res.pagination.total);
    } catch (err) {
      setActionNotice(err instanceof Error ? err.message : 'Could not fetch tasks');
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, accountFilter, search]);

  useEffect(() => {
    fetchTasks();
  }, [fetchTasks]);

  const openTaskDetails = async (task: TaskRecord) => {
    setSelectedTask(task);
    try {
      const res = await apiRequest<{
        task: TaskRecord;
        events: Array<{ id: string; event_type: string; actor: string; detail: string; created_at: string }>;
      }>(`/api/tasks/${task.id}`);
      setSelectedTask(res.task);
      setTaskEvents(res.events);
    } catch {
      // Keep local task view
    }
  };

  const handleTaskAction = async (
    taskId: string,
    action: 'approve' | 'reject' | 'start' | 'complete' | 'skip' | 'fail'
  ) => {
    setActionNotice(null);
    try {
      let noticeText = `Task updated (${action}).`;
      if (action === 'complete') {
        const res = await apiRequest<{ autoFetchedTasks?: number }>(`/api/tasks/${taskId}/complete`, {
          method: 'POST',
          body: JSON.stringify({ confirmed: true, verification_note: completionNote }),
        });
        setConfirmCompleteModal(false);
        if (res.autoFetchedTasks) {
          noticeText = `Task completed and ${res.autoFetchedTasks} next task auto-fetched from provider.`;
        }
      } else if (action === 'skip') {
        const res = await apiRequest<{ autoFetchedTasks?: number }>(`/api/tasks/${taskId}/skip`, {
          method: 'POST',
          body: JSON.stringify({ reason: 'Skipped by operator' }),
        });
        if (res.autoFetchedTasks) {
          noticeText = `Task skipped and ${res.autoFetchedTasks} replacement task auto-fetched from provider.`;
        } else {
          noticeText = 'Task skipped.';
        }
      } else if (action === 'reject') {
        await apiRequest(`/api/tasks/${taskId}/reject`, {
          method: 'POST',
          body: JSON.stringify({ reason: 'Rejected by owner during review' }),
        });
      } else if (action === 'fail') {
        await apiRequest(`/api/tasks/${taskId}/fail`, {
          method: 'POST',
          body: JSON.stringify({ reason: 'Reported unexpected state or session issue' }),
        });
      } else {
        await apiRequest(`/api/tasks/${taskId}/${action}`, { method: 'POST', body: JSON.stringify({}) });
      }
      await fetchTasks();
      onRefreshDashboard();
      if (selectedTask?.id === taskId) {
        await openTaskDetails(selectedTask);
      }
      setActionNotice(noticeText);
    } catch (err) {
      setActionNotice(err instanceof Error ? err.message : 'Action failed');
    }
  };

  const handleSaveDelivery = async (modeOverride?: DeliveryMode, pauseOverride?: boolean) => {
    if (!selectedDeliveryAccount) return;
    const mode = modeOverride || deliveryMode;
    try {
      await apiRequest(`/api/accounts/${selectedDeliveryAccount.id}/delivery`, {
        method: 'PUT',
        body: JSON.stringify({
          mode,
          custom_delay_minutes: customMinutes,
          is_paused: pauseOverride ?? mode === 'paused',
        }),
      });
      onRefreshDashboard();
      setActionNotice(`Saved next-task delivery schedule (${mode.replace('_', ' ')}) for ${selectedDeliveryAccount.display_name}.`);
    } catch (err) {
      setActionNotice(err instanceof Error ? err.message : 'Failed to update delivery policy');
    }
  };

  // Simultaneous multi-account webhook test dispatch
  const handleSimulateSimultaneousBatch = async () => {
    if (accounts.length === 0) return;
    setActionNotice(null);
    try {
      const batch = accounts.slice(0, 5).map((acc, idx) => ({
        external_task_id: `ext_batch_${Date.now()}_${idx + 1}`,
        platform: acc.platform,
        account_id: acc.id,
        url: `https://example.com/assigned/${acc.id}`,
        title: `Concurrent review for ${acc.display_name}`,
        description: `Simultaneously assigned external task routed exclusively to ${acc.username}.`,
        task_type: 'manual_review',
      }));
      const res = await apiRequest<{ results: unknown[] }>('/api/webhooks/tasks/batch', {
        method: 'POST',
        body: JSON.stringify({ tasks: batch }),
      });
      await fetchTasks();
      onRefreshDashboard();
      setActionNotice(`Ingested ${res.results.length} simultaneous tasks across independent account queues.`);
    } catch (err) {
      setActionNotice(err instanceof Error ? err.message : 'Batch intake failed');
    }
  };

  const statusColor = (status: string) => {
    if (status === 'completed' || status === 'approved') return 'text-emerald-700';
    if (status === 'rejected' || status === 'failed') return 'text-red-600';
    if (status === 'in_progress') return 'text-blue-600';
    return 'text-amber-700';
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#121317] text-white px-5 py-4 border border-white/10">
        <div>
          <h1 className="text-lg font-semibold">Task Center</h1>
          <p className="text-xs text-zinc-400 tabular-nums">
            Multi-account concurrent task queues · {totalCount} total records
          </p>
        </div>
        <button
          type="button"
          onClick={handleSimulateSimultaneousBatch}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white text-black text-xs font-semibold hover:bg-zinc-200 transition-colors min-h-[40px]"
        >
          <Send className="w-3.5 h-3.5" />
          <span>Test Simultaneous Multi-Account Intake</span>
        </button>
      </div>

      {actionNotice && (
        <div className="rounded-xl bg-[#14161B] border border-white/15 px-4 py-2.5 text-xs text-zinc-200 flex items-center justify-between gap-3">
          <span className="min-w-0 break-words">{actionNotice}</span>
          <button type="button" onClick={() => setActionNotice(null)} className="text-zinc-400 hover:text-white shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* Main Grid: Task Table (left 8 cols) + Next Task Delivery Panel (right 4 cols) matching Reference Image 2 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-8 rounded-3xl bg-white text-[#111215] border border-zinc-200 overflow-hidden">
          {selectedTask ? (
            /* TASK DETAILS & APPROVAL VIEW (Matches Mobile Reference Image 1) */
            <div className="p-5 sm:p-6 space-y-5">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setSelectedTask(null)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-700 hover:text-black min-h-[36px]"
                >
                  <ArrowLeft className="w-4 h-4" />
                  Back to Tasks
                </button>
                <span className={`text-xs font-semibold capitalize ${statusColor(selectedTask.status)}`}>
                  {selectedTask.status.replace(/_/g, ' ')}
                </span>
              </div>

              <div className="rounded-2xl bg-zinc-50 border border-zinc-200/80 p-5 space-y-4">
                <div>
                  <p className="text-xs font-mono text-zinc-500">
                    {selectedTask.id} · External: {selectedTask.external_task_id || 'manual'}
                  </p>
                  <h2 className="text-xl font-bold text-[#111215] mt-1">{selectedTask.title}</h2>
                  <p className="text-sm text-zinc-600 mt-1">{selectedTask.description}</p>
                </div>

                <div className="divide-y divide-zinc-200/70 text-xs">
                  <div className="py-2.5 flex justify-between gap-3">
                    <span className="text-zinc-500 shrink-0">Platform</span>
                    <span className="font-semibold capitalize text-right">{selectedTask.platform}</span>
                  </div>
                  <div className="py-2.5 flex justify-between gap-3">
                    <span className="text-zinc-500 shrink-0">Assigned Account</span>
                    <span className="font-semibold text-right min-w-0 truncate">
                      Account 0{selectedTask.account_number || '?'} · {selectedTask.username}
                    </span>
                  </div>
                  <div className="py-2.5 flex justify-between gap-3">
                    <span className="text-zinc-500 shrink-0">Target Link</span>
                    <span className="font-mono text-zinc-800 truncate min-w-0">{selectedTask.target_url}</span>
                  </div>
                  <div className="py-2.5 flex justify-between gap-3">
                    <span className="text-zinc-500 shrink-0">Received</span>
                    <span className="font-mono text-right">{new Date(selectedTask.received_at).toLocaleString()}</span>
                  </div>
                  {(selectedTask.provider_name || (selectedTask.reward_amount ?? 0) > 0) && (
                    <div className="py-2.5 flex justify-between gap-3">
                      <span className="text-zinc-500 shrink-0">Provider & Reward</span>
                      <span className="font-mono font-semibold text-emerald-700 text-right">
                        {selectedTask.provider_name || 'External Provider'} · {selectedTask.currency || 'BDT'}{' '}
                        {Number(selectedTask.reward_amount || 0).toFixed(2)}
                      </span>
                    </div>
                  )}
                  {selectedTask.failure_reason && (
                    <div className="py-2.5 flex justify-between gap-4 text-red-600">
                      <span className="shrink-0">Note / Failure Reason</span>
                      <span className="font-medium text-right min-w-0 break-words">{selectedTask.failure_reason}</span>
                    </div>
                  )}
                </div>

                <div>
                  <h3 className="text-xs font-bold text-[#111215] mb-2">Permissions Required</h3>
                  <div className="space-y-1.5 text-xs text-zinc-700">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      <span>Open Link inside isolated Account 0{selectedTask.account_number} workspace</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      <span>View Content & Verify Target State</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      <span>Take Action Manually / Confirm Completion</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Action Controls */}
              <div className="space-y-2.5">
                {selectedTask.approval_status === 'pending' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={async () => {
                        await handleTaskAction(selectedTask.id, 'approve');
                        await handleTaskAction(selectedTask.id, 'start');
                      }}
                      className="h-12 rounded-full bg-[#111215] text-white text-sm font-semibold hover:bg-zinc-800 transition-colors"
                    >
                      Approve & Start
                    </button>
                    <button
                      type="button"
                      onClick={() => handleTaskAction(selectedTask.id, 'reject')}
                      className="h-12 rounded-full bg-zinc-100 text-[#111215] text-sm font-semibold hover:bg-zinc-200 transition-colors"
                    >
                      Reject
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenAccountWorkspace(selectedTask.account_id)}
                    className="px-4 py-2.5 rounded-xl border border-zinc-200 text-xs font-semibold text-[#111215] hover:bg-zinc-50 inline-flex items-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open in Account Workspace
                  </button>

                  {selectedTask.status !== 'completed' && selectedTask.status !== 'rejected' && selectedTask.status !== 'skipped' && (
                    <button
                      type="button"
                      onClick={() => setConfirmCompleteModal(true)}
                      className="px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 inline-flex items-center gap-1.5"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Mark as Completed
                    </button>
                  )}

                  {selectedTask.status !== 'completed' && selectedTask.status !== 'skipped' && (
                    <button
                      type="button"
                      onClick={() => handleTaskAction(selectedTask.id, 'skip')}
                      className="px-4 py-2.5 rounded-xl border border-amber-300 bg-amber-50 text-amber-800 text-xs font-semibold hover:bg-amber-100 inline-flex items-center gap-1.5"
                    >
                      <SkipForward className="w-3.5 h-3.5" />
                      Skip Task
                    </button>
                  )}

                  {selectedTask.status !== 'failed' && selectedTask.status !== 'completed' && (
                    <button
                      type="button"
                      onClick={() => handleTaskAction(selectedTask.id, 'fail')}
                      className="px-4 py-2.5 rounded-xl border border-red-200 text-red-600 text-xs font-semibold hover:bg-red-50 inline-flex items-center gap-1.5"
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      Report Problem
                    </button>
                  )}
                </div>
              </div>

              {/* Auditable Event Timeline */}
              <div>
                <h3 className="text-xs font-bold text-zinc-500 uppercase tracking-wider mb-2">Audit Trail</h3>
                <div className="rounded-xl border border-zinc-200 divide-y divide-zinc-100 text-xs">
                  {taskEvents.map((ev) => (
                    <div key={ev.id} className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-3">
                      <div className="min-w-0">
                        <span className="font-semibold capitalize">{ev.event_type}</span> ·{' '}
                        <span className="text-zinc-600 break-words">{ev.detail}</span>
                      </div>
                      <span className="font-mono text-zinc-400 shrink-0">
                        {new Date(ev.created_at).toLocaleTimeString()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            /* TASK TABLE LIST */
            <div>
              {/* Filters */}
              <div className="p-4 border-b border-zinc-200 flex flex-wrap items-center gap-2.5">
                <input
                  type="text"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search task title, ID, or @username..."
                  className="w-full sm:w-auto sm:flex-1 min-w-0 h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 text-xs text-[#111215]"
                />
                <select
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                  className="flex-1 sm:flex-none min-w-0 h-9 px-3 rounded-xl border border-zinc-200 bg-white text-xs font-medium"
                >
                  <option value="all">All Tasks</option>
                  <option value="pending">Pending</option>
                  <option value="approved">Approved</option>
                  <option value="in_progress">In Progress</option>
                  <option value="completed">Completed</option>
                  <option value="skipped">Skipped</option>
                  <option value="rejected">Rejected</option>
                  <option value="failed">Failed</option>
                </select>
                <select
                  value={accountFilter}
                  onChange={(e) => {
                    setAccountFilter(e.target.value);
                    setPage(1);
                  }}
                  className="flex-1 sm:flex-none min-w-0 h-9 px-3 rounded-xl border border-zinc-200 bg-white text-xs font-medium"
                >
                  <option value="all">All Accounts</option>
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.display_name} ({acc.username})
                    </option>
                  ))}
                </select>
              </div>

              {/* Column Header */}
              <div className="hidden sm:grid grid-cols-12 px-5 py-2.5 bg-zinc-50 border-b border-zinc-200 text-[11px] font-bold text-zinc-500">
                <div className="col-span-3">Account</div>
                <div className="col-span-5">Task Title</div>
                <div className="col-span-2">Status</div>
                <div className="col-span-2 text-right">Action</div>
              </div>

              {loading && tasks.length === 0 ? (
                <div className="p-6 space-y-3 animate-pulse">
                  {[1, 2, 3, 4].map((i) => (
                    <div key={i} className="h-12 rounded-xl bg-zinc-100" />
                  ))}
                </div>
              ) : (
                <VirtualList
                  items={tasks}
                  itemHeight={64}
                  containerHeight={420}
                  getKey={(t) => t.id}
                  emptyState={
                    <div className="p-10 text-center text-xs text-zinc-500">
                      No tasks match the current filter. External tasks arrive automatically via webhook.
                    </div>
                  }
                  renderItem={(t) => (
                    <div className="h-16 px-3.5 sm:px-5 border-b border-zinc-100 grid grid-cols-12 items-center gap-2 hover:bg-zinc-50 transition-colors text-xs">
                      <div className="col-span-4 sm:col-span-3 min-w-0">
                        <p className="font-semibold text-[#111215] truncate">
                          Account 0{t.account_number || '?'}
                        </p>
                        <p className="text-[11px] text-zinc-500 truncate">{t.username}</p>
                      </div>
                      <div className="col-span-5 min-w-0">
                        <p className="font-medium text-[#111215] truncate">{t.title}</p>
                        <p className="text-[11px] text-zinc-400 font-mono truncate">
                          {new Date(t.received_at).toLocaleDateString()} · {t.platform}
                          {(t.reward_amount ?? 0) > 0 ? ` · ${t.currency || 'BDT'} ${Number(t.reward_amount).toFixed(2)}` : ''}
                        </p>
                      </div>
                      <div className="hidden sm:block col-span-2">
                        <span className={`font-semibold capitalize ${statusColor(t.status)}`}>
                          {t.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <div className="col-span-3 sm:col-span-2 text-right">
                        <button
                          type="button"
                          onClick={() => openTaskDetails(t)}
                          className="px-3 sm:px-3.5 py-1.5 rounded-full bg-[#111215] text-white text-[11px] font-semibold hover:bg-zinc-800 whitespace-nowrap"
                        >
                          {t.status === 'pending_approval' ? 'Open' : 'View'}
                        </button>
                      </div>
                    </div>
                  )}
                />
              )}

              {/* Server-Side Pagination Controls */}
              <div className="px-5 py-3 bg-zinc-50 border-t border-zinc-200 flex items-center justify-between text-xs text-zinc-600">
                <span className="tabular-nums">
                  Page {page} of {totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1 rounded-lg border border-zinc-200 bg-white disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => p + 1)}
                    className="px-3 py-1 rounded-lg border border-zinc-200 bg-white disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* NEXT TASK DELIVERY SCHEDULE PANEL (Matches Reference Image 2) */}
        <div className="lg:col-span-4 rounded-3xl bg-white text-[#111215] border border-zinc-200 overflow-hidden flex flex-col">
          <div className="bg-[#121317] text-white px-5 py-4 flex items-center gap-3">
            <Clock className="w-5 h-5 text-zinc-300" />
            <div>
              <h2 className="text-sm font-semibold">Next Task Delivery</h2>
              <p className="text-[11px] text-zinc-400">Auto-receive schedule per account</p>
            </div>
          </div>

          <div className="p-5 space-y-4 flex-1">
            <div>
              <label className="block text-xs font-semibold text-zinc-600 mb-1.5">Target Account</label>
              <select
                value={deliveryAccountId}
                onChange={(e) => setDeliveryAccountId(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-zinc-200 bg-zinc-50 text-xs font-semibold"
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.display_name} ({acc.username})
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              {(
                [
                  ['immediately', 'Immediately'],
                  ['1_day', '1 Day'],
                  ['2_days', '2 Days'],
                  ['3_days', '3 Days'],
                  ['custom', 'Custom Delay'],
                  ['external_controlled', 'External Tool Controlled'],
                ] as const
              ).map(([val, label]) => (
                <label
                  key={val}
                  className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border cursor-pointer text-xs font-medium transition-colors ${
                    deliveryMode === val
                      ? 'border-[#111215] bg-zinc-50 text-[#111215]'
                      : 'border-zinc-200 text-zinc-600 hover:bg-zinc-50'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <input
                      type="radio"
                      name="deliveryMode"
                      checked={deliveryMode === val}
                      onChange={() => setDeliveryMode(val)}
                      className="accent-[#111215]"
                    />
                    <span>{label}</span>
                  </div>
                </label>
              ))}
            </div>

            {deliveryMode === 'custom' && (
              <div>
                <label className="block text-xs text-zinc-500 mb-1">Custom Delay (Minutes)</label>
                <input
                  type="number"
                  min={1}
                  max={43200}
                  value={customMinutes}
                  onChange={(e) => setCustomMinutes(Number(e.target.value))}
                  className="w-full h-9 px-3 rounded-xl border border-zinc-200 text-xs font-mono"
                />
              </div>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => handleSaveDelivery()}
                className="flex-1 h-10 rounded-xl bg-[#111215] text-white text-xs font-semibold hover:bg-zinc-800"
              >
                Save Schedule
              </button>
              {selectedDeliveryAccount?.is_paused ? (
                <button
                  type="button"
                  onClick={() => handleSaveDelivery('immediately', false)}
                  className="px-3.5 h-10 rounded-xl border border-zinc-200 text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Play className="w-3.5 h-3.5" />
                  Resume
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleSaveDelivery('paused', true)}
                  className="px-3.5 h-10 rounded-xl border border-zinc-200 text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Pause className="w-3.5 h-3.5" />
                  Pause
                </button>
              )}
            </div>

            <div className="rounded-xl bg-zinc-100 px-3.5 py-3 text-xs text-zinc-600">
              {selectedDeliveryAccount?.is_paused
                ? 'Paused: New incoming tasks will wait until resumed.'
                : selectedDeliveryAccount?.next_expected_at
                ? `Next window opens: ${new Date(selectedDeliveryAccount.next_expected_at).toLocaleString()}`
                : 'Waiting for external task provider'}
            </div>
          </div>
        </div>
      </div>

      {/* Explicit Completion Confirmation Modal (Auditable Requirement) */}
      {confirmCompleteModal && selectedTask && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-3xl bg-[#121317] border border-white/15 p-6 text-white space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-400" />
                <h3 className="text-base font-semibold">Confirm Task Completion</h3>
              </div>
              <button type="button" onClick={() => setConfirmCompleteModal(false)}>
                <X className="w-4 h-4 text-zinc-400" />
              </button>
            </div>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Task completion is auditable. Confirm that you personally verified "{selectedTask.title}" inside Account 0
              {selectedTask.account_number}.
            </p>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Verification Note</label>
              <input
                type="text"
                value={completionNote}
                onChange={(e) => setCompletionNote(e.target.value)}
                className="w-full h-10 px-3 rounded-xl bg-[#0A0A0C] border border-white/10 text-xs text-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmCompleteModal(false)}
                className="px-4 py-2 rounded-xl border border-white/15 text-xs font-semibold text-zinc-300"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleTaskAction(selectedTask.id, 'complete')}
                className="px-5 py-2 rounded-xl bg-white text-black text-xs font-semibold"
              >
                Verify & Complete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
