import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Coins,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  SkipForward,
  Sparkles,
  Trash2,
  UserCheck,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AccountRecord,
  ProviderAccountLink,
  TaskProviderAnalytics,
  TaskProviderConfig,
} from '../../packages/shared-types/index.ts';
import { apiRequest } from '../lib/api';

interface TaskProvidersViewProps {
  accounts: AccountRecord[];
  onRefreshDashboard: () => void;
  onOpenAccountWorkspace: (accountId: string) => void;
}

export const TaskProvidersView: React.FC<TaskProvidersViewProps> = ({
  accounts,
  onRefreshDashboard,
  onOpenAccountWorkspace,
}) => {
  const [providers, setProviders] = useState<TaskProviderConfig[]>([]);
  const [analytics, setAnalytics] = useState<TaskProviderAnalytics | null>(null);
  const [selectedProviderId, setSelectedProviderId] = useState<string>('all');
  const [bindingProviderId, setBindingProviderId] = useState<string>('');
  const [providerAccounts, setProviderAccounts] = useState<ProviderAccountLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);

  // Add / Edit Provider form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [apiBaseUrl, setApiBaseUrl] = useState('');
  const [accountSyncUrl, setAccountSyncUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [authHeader, setAuthHeader] = useState<'X-API-Key' | 'Authorization'>('X-API-Key');
  const [currency, setCurrency] = useState('BDT');
  const [defaultReward, setDefaultReward] = useState('15');
  const [autoFetchNext, setAutoFetchNext] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  // Quick sync/add logged-in account form (simulates APK embedded WebView login sync)
  const [showSyncAccount, setShowSyncAccount] = useState(false);
  const [syncPlatform, setSyncPlatform] = useState('instagram');
  const [syncUsername, setSyncUsername] = useState('');
  const [syncDisplayName, setSyncDisplayName] = useState('');

  const loadProviderAccounts = useCallback(async (provId: string) => {
    if (!provId) {
      setProviderAccounts([]);
      return;
    }
    try {
      const res = await apiRequest<{ accounts: ProviderAccountLink[] }>(`/api/providers/${provId}/accounts`);
      setProviderAccounts(res.accounts);
    } catch {
      setProviderAccounts([]);
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const qs = selectedProviderId !== 'all' ? `?providerId=${encodeURIComponent(selectedProviderId)}` : '';
      const [provRes, anaRes] = await Promise.all([
        apiRequest<{ providers: TaskProviderConfig[] }>('/api/providers'),
        apiRequest<TaskProviderAnalytics>(`/api/providers/analytics${qs}`),
      ]);
      setProviders(provRes.providers);
      setAnalytics(anaRes);

      const targetBindingId =
        selectedProviderId !== 'all'
          ? selectedProviderId
          : bindingProviderId && provRes.providers.some((p) => p.id === bindingProviderId)
          ? bindingProviderId
          : provRes.providers[0]?.id || '';

      setBindingProviderId(targetBindingId);
      if (targetBindingId) {
        await loadProviderAccounts(targetBindingId);
      } else {
        setProviderAccounts([]);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to load task provider data');
    } finally {
      setLoading(false);
    }
  }, [selectedProviderId, bindingProviderId, loadProviderAccounts]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (bindingProviderId) {
      loadProviderAccounts(bindingProviderId);
    }
  }, [bindingProviderId, loadProviderAccounts]);

  const resetProviderForm = () => {
    setEditingProviderId(null);
    setName('');
    setApiBaseUrl('');
    setAccountSyncUrl('');
    setApiKey('');
    setAuthHeader('X-API-Key');
    setCurrency('BDT');
    setDefaultReward('15');
    setAutoFetchNext(true);
  };

  const openEditProvider = (prov: TaskProviderConfig) => {
    setEditingProviderId(prov.id);
    setName(prov.name);
    setApiBaseUrl(prov.api_base_url);
    setAccountSyncUrl(prov.account_sync_url || '');
    setApiKey('');
    setAuthHeader(prov.auth_header_name);
    setCurrency(prov.currency);
    setDefaultReward(String(prov.default_reward));
    setAutoFetchNext(prov.auto_fetch_next);
    setShowAddForm(true);
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setNotice(null);
    try {
      const rewardNum = Number(defaultReward);
      const safeReward = Number.isFinite(rewardNum) && rewardNum >= 0 ? rewardNum : 0;

      if (editingProviderId) {
        const body: Record<string, unknown> = {
          name: name.trim(),
          api_base_url: apiBaseUrl.trim(),
          account_sync_url: accountSyncUrl.trim() || null,
          auth_header_name: authHeader,
          currency,
          default_reward: safeReward,
          auto_fetch_next: autoFetchNext,
        };
        if (apiKey.trim()) {
          body.api_key = apiKey.trim();
        }
        const res = await apiRequest<{
          ok: boolean;
          connection?: { connected: boolean; reason: string | null } | null;
        }>(`/api/providers/${editingProviderId}`, {
          method: 'PUT',
          body: JSON.stringify(body),
        });
        if (res.connection && !res.connection.connected) {
          setNotice(`Provider updated — Disconnected: ${res.connection.reason || 'Connection verification failed'}`);
        } else {
          setNotice('Provider configuration updated and verified.');
        }
      } else {
        const res = await apiRequest<{
          provider: TaskProviderConfig;
          connection?: { connected: boolean; reason: string | null };
        }>('/api/providers', {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim(),
            api_base_url: apiBaseUrl.trim(),
            account_sync_url: accountSyncUrl.trim() || null,
            api_key: apiKey.trim(),
            auth_header_name: authHeader,
            currency,
            default_reward: safeReward,
            auto_fetch_next: autoFetchNext,
          }),
        });
        if (res.connection?.connected) {
          setNotice('Provider API Key connected and verified. Approve logged-in accounts below to start receiving tasks.');
        } else {
          setNotice(
            `Provider saved, but status is Disconnected: ${res.connection?.reason || 'Could not reach provider endpoint.'}`
          );
        }
      }

      resetProviderForm();
      setShowAddForm(false);
      await loadAll();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to save provider');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckConnection = async (providerId: string, providerName: string) => {
    setCheckingId(providerId);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        connected: boolean;
        status: 'connected' | 'disconnected';
        httpStatus: number | null;
        reason: string | null;
      }>(`/api/providers/${providerId}/test-connection`, { method: 'POST' });
      await loadAll();
      if (res.connected) {
        setNotice(`Connected to ${providerName}${res.httpStatus ? ` (HTTP ${res.httpStatus})` : ''}. API key verified.`);
      } else {
        setNotice(`${providerName} is Disconnected: ${res.reason || 'Unable to verify API connection'}`);
      }
    } catch (err) {
      await loadAll();
      setNotice(err instanceof Error ? err.message : 'Connection verification failed');
    } finally {
      setCheckingId(null);
    }
  };

  const handlePullTasks = async (providerId: string, simulate: boolean) => {
    setBusyId(providerId);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        pulled: number;
        skippedAccounts: number;
        message: string;
      }>(`/api/providers/${providerId}/pull`, {
        method: 'POST',
        body: JSON.stringify({ simulate }),
      });
      await loadAll();
      onRefreshDashboard();
      setNotice(res.message);
    } catch (err) {
      await loadAll();
      setNotice(err instanceof Error ? err.message : 'Pull failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleProvider = async (prov: TaskProviderConfig) => {
    setBusyId(prov.id);
    try {
      await apiRequest(`/api/providers/${prov.id}`, {
        method: 'PUT',
        body: JSON.stringify({ enabled: !prov.enabled }),
      });
      await loadAll();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteProvider = async (providerId: string) => {
    setBusyId(providerId);
    try {
      await apiRequest(`/api/providers/${providerId}`, { method: 'DELETE' });
      if (selectedProviderId === providerId) setSelectedProviderId('all');
      if (bindingProviderId === providerId) setBindingProviderId('');
      await loadAll();
      setNotice('Provider connection removed.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleApproveAccountForProvider = async (accountId: string, manualConfirm: boolean) => {
    if (!bindingProviderId) return;
    setBusyId(`pa_${accountId}`);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        syncedRemotely: boolean;
        provider_sync_status: string;
        external_account_ref: string | null;
        error: string | null;
      }>(`/api/providers/${bindingProviderId}/accounts/${accountId}/approve`, {
        method: 'POST',
        body: JSON.stringify({ manual_confirm: manualConfirm }),
      });
      await loadProviderAccounts(bindingProviderId);
      if (res.ok) {
        setNotice(
          res.syncedRemotely
            ? `Account approved & automatically confirmed on provider (${res.external_account_ref || 'synced'}).`
            : 'Account approved and marked confirmed for this provider.'
        );
      } else {
        setNotice(`Approved locally, but remote provider sync failed: ${res.error || 'Unknown error'}`);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Account approval failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleRejectAccountForProvider = async (accountId: string) => {
    if (!bindingProviderId) return;
    setBusyId(`pa_${accountId}`);
    setNotice(null);
    try {
      await apiRequest(`/api/providers/${bindingProviderId}/accounts/${accountId}/reject`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await loadProviderAccounts(bindingProviderId);
      setNotice('Account held/rejected for this provider. It will not receive tasks.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Reject failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleTaskQuickAction = async (
    taskId: string,
    action: 'approve' | 'complete' | 'skip' | 'reject'
  ) => {
    setBusyId(taskId);
    setNotice(null);
    try {
      if (action === 'complete') {
        const res = await apiRequest<{ autoFetchedTasks?: number }>(`/api/tasks/${taskId}/complete`, {
          method: 'POST',
          body: JSON.stringify({ confirmed: true, verification_note: 'Completed via Task Providers hub' }),
        });
        setNotice(
          res.autoFetchedTasks
            ? `Task completed and ${res.autoFetchedTasks} next task auto-fetched for that account.`
            : 'Task marked as completed and income credited.'
        );
      } else if (action === 'skip') {
        const res = await apiRequest<{ autoFetchedTasks?: number }>(`/api/tasks/${taskId}/skip`, {
          method: 'POST',
          body: JSON.stringify({ reason: 'Skipped by operator from provider queue' }),
        });
        setNotice(
          res.autoFetchedTasks
            ? `Task skipped and ${res.autoFetchedTasks} replacement task auto-fetched from provider.`
            : 'Task marked as skipped.'
        );
      } else if (action === 'reject') {
        await apiRequest(`/api/tasks/${taskId}/reject`, {
          method: 'POST',
          body: JSON.stringify({ reason: 'Rejected during provider queue review' }),
        });
        setNotice('Task marked as rejected.');
      } else {
        await apiRequest(`/api/tasks/${taskId}/approve`, {
          method: 'POST',
          body: JSON.stringify({ note: 'Approved for execution' }),
        });
        setNotice('Task approved and relayed to APK WebView container.');
      }
      await loadAll();
      onRefreshDashboard();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Task update failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!syncUsername.trim()) return;
    setNotice(null);
    try {
      await apiRequest('/api/devices/accounts/sync', {
        method: 'POST',
        body: JSON.stringify({
          accounts: [
            {
              platform: syncPlatform,
              username: syncUsername.trim(),
              display_name: syncDisplayName.trim() || undefined,
              login_status: 'logged_in',
            },
          ],
        }),
      });
      setSyncUsername('');
      setSyncDisplayName('');
      setShowSyncAccount(false);
      onRefreshDashboard();
      await loadAll();
      setNotice('Account synced in Pending Approval state. Approve it below to confirm on provider.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to sync account');
    }
  };

  const summary = analytics?.summary || {
    total_received: 0,
    approved_count: 0,
    completed_count: 0,
    rejected_count: 0,
    skipped_count: 0,
    failed_count: 0,
    pending_count: 0,
    total_earnings: 0,
    pending_earnings: 0,
    currency: 'BDT',
  };

  const loggedInCount = accounts.filter((a) => a.login_status === 'logged_in').length;
  const approvedReadyCount = providerAccounts.filter(
    (pa) => pa.login_status === 'logged_in' && pa.approval_status === 'approved' && pa.provider_sync_status === 'synced'
  ).length;
  const activeBindingProvider = providers.find((p) => p.id === bindingProviderId) || null;

  return (
    <div className="space-y-5 min-w-0">
      {/* Header Banner (responsive on narrow phones, zero horizontal overflow) */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-2xl bg-[#121317] text-white px-4 py-4 sm:px-5 border border-white/10 overflow-hidden">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-white/10 flex items-center justify-center shrink-0">
            <KeyRound className="w-5 h-5 text-white" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-semibold leading-snug break-words">
              External Task Providers &amp; API Keys
            </h1>
            <p className="text-xs text-zinc-400 mt-0.5 leading-relaxed">
              Connect external API keys, approve APK WebView accounts, and monitor live Connected / Disconnected status
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            if (showAddForm) {
              setShowAddForm(false);
              resetProviderForm();
            } else {
              resetProviderForm();
              setShowAddForm(true);
            }
          }}
          className="w-full sm:w-auto justify-center inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white text-black text-xs font-semibold hover:bg-zinc-200 transition-colors min-h-[40px] shrink-0"
        >
          <Plus className="w-3.5 h-3.5 shrink-0" />
          <span>{showAddForm ? 'Close Form' : 'Connect Provider API Key'}</span>
        </button>
      </div>

      {notice && (
        <div className="rounded-xl bg-[#14161B] border border-white/15 px-4 py-2.5 text-xs text-zinc-200 flex items-center justify-between gap-3">
          <span className="min-w-0 break-words">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-zinc-400 hover:text-white shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* Add / Edit External Provider API Key Form */}
      {showAddForm && (
        <form
          onSubmit={handleSaveProvider}
          className="rounded-3xl bg-white text-[#111215] border border-zinc-200 p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold">
                {editingProviderId ? 'Edit External Provider Connection' : 'Connect External Provider Website'}
              </h2>
              <p className="text-xs text-zinc-500">
                Enter the task API link, optional Account Approve/Sync URL, and API key from your external task website.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowAddForm(false);
                resetProviderForm();
              }}
              className="p-1.5 text-zinc-400 hover:text-black"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 text-xs">
            <div>
              <label className="block font-semibold text-zinc-600 mb-1">Provider Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. TaskVendor Live"
                className="w-full h-10 px-3 rounded-xl border border-zinc-200 bg-zinc-50"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block font-semibold text-zinc-600 mb-1">Task Pull API Endpoint Link</label>
              <input
                type="url"
                required
                value={apiBaseUrl}
                onChange={(e) => setApiBaseUrl(e.target.value)}
                placeholder="https://provider-site.com/api/tasks/next"
                className="w-full h-10 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block font-semibold text-zinc-600 mb-1">
                Account Approve & Auto-Sync URL <span className="text-zinc-400 font-normal">(Optional — auto-confirms usernames on provider when you click Approve)</span>
              </label>
              <input
                type="url"
                value={accountSyncUrl}
                onChange={(e) => setAccountSyncUrl(e.target.value)}
                placeholder="https://provider-site.com/api/accounts/approve"
                className="w-full h-10 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block font-semibold text-zinc-600 mb-1">
                Provider API Key {editingProviderId && <span className="text-zinc-400 font-normal">(leave blank to keep existing key)</span>}
              </label>
              <div className="relative">
                <input
                  type={showKey ? 'text' : 'password'}
                  required={!editingProviderId}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={editingProviderId ? '•••••••••••• (unchanged)' : 'Paste API key from external website'}
                  className="w-full h-10 pl-3 pr-10 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-black"
                  aria-label="Toggle API key visibility"
                >
                  {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label className="block font-semibold text-zinc-600 mb-1">Auth Header Format</label>
              <select
                value={authHeader}
                onChange={(e) => setAuthHeader(e.target.value as 'X-API-Key' | 'Authorization')}
                className="w-full h-10 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-medium"
              >
                <option value="X-API-Key">X-API-Key Header</option>
                <option value="Authorization">Authorization: Bearer</option>
              </select>
            </div>

            <div>
              <label className="block font-semibold text-zinc-600 mb-1">Currency</label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-medium"
              >
                <option value="BDT">BDT</option>
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
                <option value="INR">INR</option>
              </select>
            </div>

            <div>
              <label className="block font-semibold text-zinc-600 mb-1">Default Reward / Task</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={defaultReward}
                onChange={(e) => setDefaultReward(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono"
              />
            </div>

            <label className="flex items-center gap-2.5 p-3 rounded-xl border border-zinc-200 bg-zinc-50 cursor-pointer">
              <input
                type="checkbox"
                checked={autoFetchNext}
                onChange={(e) => setAutoFetchNext(e.target.checked)}
                className="w-4 h-4 accent-[#111215]"
              />
              <span className="font-semibold text-[#111215]">Auto-fetch next task after Complete or Skip</span>
            </label>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowAddForm(false);
                resetProviderForm();
              }}
              className="h-10 px-4 rounded-full border border-zinc-300 text-xs font-semibold text-zinc-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="h-10 px-5 rounded-full bg-[#111215] text-white text-xs font-semibold hover:bg-zinc-800 disabled:opacity-50"
            >
              {submitting ? 'Saving...' : editingProviderId ? 'Update Provider' : 'Save & Connect Provider'}
            </button>
          </div>
        </form>
      )}

      {/* Live Connection Status & Provider Links FIRST so Connected/Disconnected state is visible immediately */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Connected Providers */}
        <div className="lg:col-span-6 rounded-3xl bg-white text-[#111215] border border-zinc-200 p-4 sm:p-6 space-y-4 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm font-bold">Provider Connection Status &amp; API Keys</h2>
              <p className="text-xs text-zinc-500">
                {loggedInCount} logged-in APK account(s) · Live status shows Connected or exact Disconnected reason
              </p>
            </div>
          </div>

          {providers.length === 0 ? (
            <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-zinc-200/80 text-zinc-700 text-xs font-semibold">
                  <WifiOff className="w-3.5 h-3.5 text-zinc-600" />
                  <span>Not Connected</span>
                </div>
                <span className="text-[11px] text-zinc-500">0 provider API keys configured</span>
              </div>
              <div className="space-y-1">
                <p className="text-xs font-semibold text-[#111215]">
                  Connect your external task site&apos;s API Link &amp; Key to activate live status
                </p>
                <p className="text-xs text-zinc-500 leading-relaxed">
                  Once saved, a live <strong className="text-emerald-700">Connected</strong> or{' '}
                  <strong className="text-red-600">Disconnected</strong> status button appears right here with exact failure diagnostics, account approval controls, and task pulling.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddForm(true)}
                className="w-full sm:w-auto h-10 px-4 rounded-xl bg-[#111215] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:bg-zinc-800"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Connect First Provider</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {providers.map((prov) => {
                const stats = analytics?.perProvider.find((p) => p.provider_id === prov.id);
                const isBusy = busyId === prov.id;
                const isChecking = checkingId === prov.id;
                const isSelected = bindingProviderId === prov.id;
                const isConnected =
                  prov.enabled && (prov.last_sync_status === 'connected' || prov.last_sync_status === 'ok');
                const isDisconnected =
                  !prov.enabled ||
                  prov.last_sync_status === 'disconnected' ||
                  prov.last_sync_status === 'error';
                const disconnectReason =
                  prov.last_error ||
                  (!prov.enabled ? 'Provider connection is paused by owner' : 'Unable to reach provider endpoint');

                return (
                  <div
                    key={prov.id}
                    onClick={() => setBindingProviderId(prov.id)}
                    className={`rounded-2xl border p-4 space-y-3 cursor-pointer transition-colors min-w-0 ${
                      isSelected ? 'border-[#111215] bg-zinc-50' : 'border-zinc-200 bg-zinc-50/50 hover:border-zinc-300'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-[#111215] break-words">{prov.name}</span>

                          {/* Dedicated Live Connection Status Button */}
                          <button
                            type="button"
                            disabled={isChecking}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCheckConnection(prov.id, prov.name);
                            }}
                            title="Click to verify live API Key & endpoint connection"
                            className={`h-8 px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 ${
                              isConnected
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                : isDisconnected
                                ? 'border-red-300 bg-red-50 text-red-700 hover:bg-red-100'
                                : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100'
                            }`}
                          >
                            {isChecking ? (
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            ) : isConnected ? (
                              <Wifi className="w-3.5 h-3.5 text-emerald-600" />
                            ) : isDisconnected ? (
                              <WifiOff className="w-3.5 h-3.5 text-red-600" />
                            ) : (
                              <Wifi className="w-3.5 h-3.5 text-zinc-500" />
                            )}
                            <span>
                              {isChecking
                                ? 'Checking...'
                                : isConnected
                                ? 'Connected · Test Live'
                                : isDisconnected
                                ? 'Disconnected · Reconnect'
                                : 'Check Connection'}
                            </span>
                          </button>

                          {prov.auto_fetch_next && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-sky-100 text-sky-800">
                              Auto-Next On
                            </span>
                          )}
                        </div>

                        <p className="text-[11px] font-mono text-zinc-500 break-all">Tasks: {prov.api_base_url}</p>
                        {prov.account_sync_url && (
                          <p className="text-[11px] font-mono text-emerald-700 break-all">
                            Auto-Approve URL: {prov.account_sync_url}
                          </p>
                        )}
                        <p className="text-[11px] font-mono text-zinc-600 break-words">
                          Key: {prov.api_key_masked} · {prov.auth_header_name} · Reward: {prov.currency}{' '}
                          {prov.default_reward}
                        </p>
                      </div>

                      <div className="flex sm:block items-center justify-between sm:text-right shrink-0 text-xs pt-1 sm:pt-0 border-t sm:border-t-0 border-zinc-200/70">
                        <p className="font-bold text-emerald-700 tabular-nums">
                          {prov.currency} {(stats?.total_earnings || 0).toFixed(2)}
                        </p>
                        <p className="text-[11px] text-zinc-500 tabular-nums">
                          {stats?.total_received || 0} received · {stats?.completed_count || 0} done
                        </p>
                        {prov.last_sync_at && (
                          <p className="text-[10px] text-zinc-400 tabular-nums mt-0.5">
                            Checked: {new Date(prov.last_sync_at).toLocaleTimeString()}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Clear Connected vs Disconnected Detail Banner */}
                    {isConnected && (
                      <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-[11px] text-emerald-900 flex items-start gap-2">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                        <div className="min-w-0 break-words">
                          <span className="font-bold">Connected: </span>
                          <span>
                            API key &amp; endpoint verified. Ready to approve accounts and pull 1 task per account.
                          </span>
                        </div>
                      </div>
                    )}

                    {isDisconnected && (
                      <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-[11px] text-red-800 flex items-start gap-2">
                        <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0 mt-0.5" />
                        <div className="min-w-0 break-words">
                          <span className="font-bold">Disconnected Reason: </span>
                          <span>{disconnectReason}</span>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        disabled={isBusy || !prov.enabled}
                        onClick={() => handlePullTasks(prov.id, false)}
                        className="h-9 px-3.5 rounded-xl bg-[#111215] text-white text-xs font-semibold hover:bg-zinc-800 inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                        <span>Pull Tasks Now</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy || !prov.enabled}
                        onClick={() => handlePullTasks(prov.id, true)}
                        className="h-9 px-3.5 rounded-xl border border-zinc-300 bg-white text-[#111215] text-xs font-semibold hover:bg-zinc-100 inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Distribute 1 Per Approved</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openEditProvider(prov)}
                        className="h-9 px-3 rounded-xl border border-zinc-300 bg-white text-zinc-700 text-xs font-semibold hover:bg-zinc-100 inline-flex items-center gap-1"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Edit</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleToggleProvider(prov)}
                        className="h-9 px-3 rounded-xl border border-zinc-300 bg-white text-zinc-700 text-xs font-semibold hover:bg-zinc-100 inline-flex items-center gap-1"
                      >
                        {prov.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                        <span>{prov.enabled ? 'Pause' : 'Resume'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleDeleteProvider(prov.id)}
                        className="h-9 px-3 rounded-xl border border-red-200 bg-white text-red-600 text-xs font-semibold hover:bg-red-50 inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* APK Synced Accounts: Owner Approval & Provider Binding */}
        <div className="lg:col-span-6 rounded-3xl bg-white text-[#111215] border border-zinc-200 p-4 sm:p-6 space-y-4 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                <h2 className="text-sm font-bold">APK Accounts · Approval &amp; Provider Binding</h2>
              </div>
              <p className="text-xs text-zinc-500">
                Approve logged-in accounts to auto-confirm them on the selected provider ({approvedReadyCount} ready)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {providers.length > 0 && (
                <select
                  value={bindingProviderId}
                  onChange={(e) => setBindingProviderId(e.target.value)}
                  className="h-8 px-2.5 rounded-xl border border-zinc-200 bg-zinc-50 text-xs font-semibold max-w-full"
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={() => setShowSyncAccount((v) => !v)}
                className="h-8 px-3 rounded-xl border border-zinc-300 text-xs font-semibold hover:bg-zinc-50 inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Sync Account</span>
              </button>
            </div>
          </div>

          {showSyncAccount && (
            <form onSubmit={handleSyncAccount} className="rounded-2xl bg-zinc-50 border border-zinc-200 p-3.5 space-y-2.5 text-xs">
              <p className="text-[11px] text-zinc-600">
                Simulates an account logged in via the APK&apos;s embedded WebView (Instagram/YouTube/Web). It starts in Pending Approval until you approve it below.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={syncPlatform}
                  onChange={(e) => setSyncPlatform(e.target.value)}
                  className="h-9 px-2.5 rounded-xl border border-zinc-200 bg-white"
                >
                  <option value="instagram">Instagram (In-App WebView)</option>
                  <option value="youtube">YouTube (In-App WebView)</option>
                  <option value="tiktok">TikTok (In-App WebView)</option>
                  <option value="web">Web Browser</option>
                </select>
                <input
                  type="text"
                  required
                  value={syncUsername}
                  onChange={(e) => setSyncUsername(e.target.value)}
                  placeholder="@username"
                  className="h-9 px-2.5 rounded-xl border border-zinc-200 bg-white"
                />
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={syncDisplayName}
                  onChange={(e) => setSyncDisplayName(e.target.value)}
                  placeholder="Display Name (optional)"
                  className="flex-1 min-w-0 h-9 px-2.5 rounded-xl border border-zinc-200 bg-white"
                />
                <button type="submit" className="h-9 px-4 rounded-xl bg-[#111215] text-white font-semibold shrink-0">
                  Sync as Logged In
                </button>
              </div>
            </form>
          )}

          {!activeBindingProvider ? (
            <div className="rounded-2xl border border-dashed border-zinc-300 p-6 text-center text-xs text-zinc-500">
              Connect a Task Provider on the left to approve &amp; sync your APK accounts to it.
            </div>
          ) : (
            <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-2xl overflow-hidden text-xs">
              {providerAccounts.map((pa) => {
                const isLoggedIn = pa.login_status === 'logged_in';
                const isApproved = pa.approval_status === 'approved' && pa.provider_sync_status === 'synced';
                const isRowBusy = busyId === `pa_${pa.account_id}`;

                return (
                  <div key={pa.id} className="px-3.5 py-3 space-y-2 hover:bg-zinc-50/80 transition-colors">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-7 h-7 rounded-xl bg-[#121317] text-white font-mono text-[11px] font-bold flex items-center justify-center shrink-0">
                          {String(pa.account_number).padStart(2, '0')}
                        </span>
                        <div className="min-w-0">
                          <p className="font-semibold text-[#111215] truncate">
                            {pa.display_name} <span className="text-zinc-500 font-normal">· {pa.username}</span>
                          </p>
                          <p className="text-[11px] text-zinc-500 truncate">
                            <span className="capitalize">{pa.platform}</span> ·{' '}
                            <span className={isLoggedIn ? 'text-emerald-700 font-semibold' : 'text-amber-700'}>
                              {isLoggedIn ? 'APK WebView Logged In' : 'Logged Out'}
                            </span>{' '}
                            · <span className="font-mono text-[10px]">{pa.isolation_partition}</span>
                          </p>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span
                          className={`inline-block text-[10px] font-semibold px-2 py-0.5 rounded-md ${
                            isApproved
                              ? 'bg-emerald-100 text-emerald-800'
                              : pa.provider_sync_status === 'failed'
                              ? 'bg-red-100 text-red-700'
                              : pa.approval_status === 'rejected'
                              ? 'bg-zinc-200 text-zinc-700'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {isApproved
                            ? 'Approved & Confirmed'
                            : pa.provider_sync_status === 'failed'
                            ? 'Provider Sync Failed'
                            : pa.approval_status === 'rejected'
                            ? 'Held / Rejected'
                            : 'Pending Approval'}
                        </span>
                      </div>
                    </div>

                    {pa.last_error && (
                      <p className="text-[11px] text-red-600 bg-red-50 rounded-lg px-2.5 py-1.5 break-words">
                        {pa.last_error}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {!isApproved && (
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => handleApproveAccountForProvider(pa.account_id, false)}
                          className="h-7 px-3 rounded-lg bg-[#111215] text-white text-[11px] font-semibold hover:bg-zinc-800 inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          <span>
                            {activeBindingProvider.account_sync_url ? 'Approve & Auto-Confirm' : 'Approve & Confirm'}
                          </span>
                        </button>
                      )}

                      {activeBindingProvider.account_sync_url && !isApproved && (
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => handleApproveAccountForProvider(pa.account_id, true)}
                          className="h-7 px-2.5 rounded-lg border border-zinc-300 bg-white text-zinc-700 text-[11px] font-semibold hover:bg-zinc-100"
                        >
                          Mark Confirmed Manually
                        </button>
                      )}

                      {pa.approval_status !== 'rejected' && (
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => handleRejectAccountForProvider(pa.account_id)}
                          className="h-7 px-2.5 rounded-lg border border-zinc-300 bg-white text-zinc-600 text-[11px] font-semibold hover:bg-zinc-100 inline-flex items-center gap-1"
                        >
                          <XCircle className="w-3 h-3" />
                          <span>Hold</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onOpenAccountWorkspace(pa.account_id)}
                        className="h-7 px-2.5 rounded-lg text-[11px] text-zinc-500 hover:text-black underline ml-auto"
                      >
                        Open WebView
                      </button>
                    </div>
                  </div>
                );
              })}

              {providerAccounts.length === 0 && (
                <div className="p-6 text-center text-zinc-500">
                  <UserCheck className="w-5 h-5 mx-auto mb-1 text-zinc-400" />
                  No accounts found. Add accounts or sync from your Execution APK.
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Dedicated API Key Analytics Strip */}
      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold">API Key Task &amp; Income Analytics</h2>
            <p className="text-xs text-zinc-500">
              Live metrics for tasks received via connected Provider API Keys
            </p>
          </div>
          <select
            value={selectedProviderId}
            onChange={(e) => setSelectedProviderId(e.target.value)}
            className="w-full sm:w-auto h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 text-xs font-semibold"
          >
            <option value="all">All Connected API Keys ({providers.length})</option>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.api_key_masked})
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div className="rounded-2xl bg-zinc-50 border border-zinc-200/80 p-3.5">
            <p className="text-[11px] font-medium text-zinc-500">Tasks Received</p>
            <p className="text-2xl font-bold tabular-nums mt-1">{loading && !analytics ? '—' : summary.total_received}</p>
          </div>
          <div className="rounded-2xl bg-zinc-50 border border-zinc-200/80 p-3.5">
            <p className="text-[11px] font-medium text-zinc-500">Approved</p>
            <p className="text-2xl font-bold tabular-nums text-sky-700 mt-1">
              {loading && !analytics ? '—' : summary.approved_count}
            </p>
          </div>
          <div className="rounded-2xl bg-zinc-50 border border-zinc-200/80 p-3.5">
            <p className="text-[11px] font-medium text-zinc-500">Completed</p>
            <p className="text-2xl font-bold tabular-nums text-emerald-700 mt-1">
              {loading && !analytics ? '—' : summary.completed_count}
            </p>
          </div>
          <div className="rounded-2xl bg-zinc-50 border border-zinc-200/80 p-3.5">
            <p className="text-[11px] font-medium text-zinc-500">Rejected</p>
            <p className="text-2xl font-bold tabular-nums text-red-600 mt-1">
              {loading && !analytics ? '—' : summary.rejected_count}
            </p>
          </div>
          <div className="rounded-2xl bg-zinc-50 border border-zinc-200/80 p-3.5">
            <p className="text-[11px] font-medium text-zinc-500">Skipped</p>
            <p className="text-2xl font-bold tabular-nums text-amber-700 mt-1">
              {loading && !analytics ? '—' : summary.skipped_count}
            </p>
          </div>
          <div className="rounded-2xl bg-[#121317] text-white p-3.5">
            <div className="flex items-center justify-between gap-1 text-[11px] text-zinc-400">
              <span>Total Earned</span>
              <Coins className="w-3.5 h-3.5 text-emerald-400" />
            </div>
            <p className="text-xl font-bold tabular-nums mt-1 text-emerald-400">
              {summary.currency} {summary.total_earnings.toFixed(2)}
            </p>
            <p className="text-[10px] text-zinc-400 tabular-nums mt-0.5">
              Pending: {summary.currency} {summary.pending_earnings.toFixed(2)}
            </p>
          </div>
        </div>
      </div>

      {/* Live Provider Task Queue */}
      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold">Recent Provider Tasks &amp; In-App WebView Queue</h2>
            <p className="text-xs text-zinc-500">
              Each task routes exclusively to its assigned account WebView container · Complete or Skip auto-fetches next
            </p>
          </div>
          <span className="text-xs text-zinc-500 tabular-nums">
            Showing latest {analytics?.recentTasks.length || 0} provider tasks
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-zinc-50 border-b border-zinc-200 text-zinc-500">
              <tr>
                <th className="py-3 px-4 font-semibold">Account</th>
                <th className="py-3 px-4 font-semibold">Provider &amp; Task</th>
                <th className="py-3 px-4 font-semibold">Reward</th>
                <th className="py-3 px-4 font-semibold">Status</th>
                <th className="py-3 px-4 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {(analytics?.recentTasks || []).map((t) => {
                const isFinished = t.status === 'completed' || t.status === 'rejected' || t.status === 'skipped';
                const rowBusy = busyId === t.id;
                return (
                  <tr key={t.id} className="hover:bg-zinc-50">
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className="font-semibold text-[#111215]">
                        #{String(t.account_number || 0).padStart(2, '0')}
                      </span>{' '}
                      <span className="text-zinc-500">{t.username}</span>
                    </td>
                    <td className="py-3 px-4 min-w-[200px]">
                      <p className="font-semibold text-[#111215]">{t.title}</p>
                      <p className="text-[11px] text-zinc-500">
                        {t.provider_name || 'External Provider'} · {t.platform}
                      </p>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums whitespace-nowrap">
                      {t.currency || 'BDT'} {Number(t.reward_amount || 0).toFixed(2)}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`font-semibold capitalize ${
                          t.status === 'completed'
                            ? 'text-emerald-700'
                            : t.status === 'skipped'
                            ? 'text-amber-700'
                            : t.status === 'rejected' || t.status === 'failed'
                            ? 'text-red-600'
                            : 'text-sky-700'
                        }`}
                      >
                        {t.status.replace(/_/g, ' ')}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      {!isFinished ? (
                        <div className="inline-flex items-center gap-1.5">
                          {t.approval_status === 'pending' && (
                            <button
                              type="button"
                              disabled={rowBusy}
                              onClick={() => handleTaskQuickAction(t.id, 'approve')}
                              className="px-2.5 py-1 rounded-lg border border-zinc-300 bg-white text-[11px] font-semibold hover:bg-zinc-100 inline-flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              Approve
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => handleTaskQuickAction(t.id, 'complete')}
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-700 inline-flex items-center gap-1"
                          >
                            <Check className="w-3 h-3" />
                            Complete
                          </button>
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => handleTaskQuickAction(t.id, 'skip')}
                            className="px-2.5 py-1 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 text-[11px] font-semibold hover:bg-amber-100 inline-flex items-center gap-1"
                          >
                            <SkipForward className="w-3 h-3" />
                            Skip
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-zinc-400 font-mono">
                          {t.completed_at ? new Date(t.completed_at).toLocaleTimeString() : 'Closed'}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {(!analytics || analytics.recentTasks.length === 0) && (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-zinc-500">
                    No provider tasks fetched yet. Approve accounts above and click &ldquo;Pull Tasks Now&rdquo;.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
