import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Globe,
  History,
  Lock,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  BarChart3,
  Layers,
  AlertCircle,
} from 'lucide-react';
import type { AccountRecord, BrowserContextSnapshot } from '../../packages/shared-types/index.ts';
import { apiRequest } from '../lib/api';

interface AccountCenterViewProps {
  accounts: AccountRecord[];
  selectedAccountId: string | null;
  onSelectAccount: (id: string) => void;
  onRefresh: () => void;
  onWorkspaceFocus?: (focused: boolean) => void;
}

interface IsolationAudit {
  accountId: string;
  isolationPartition: string;
  strictlyIsolatedFromCount: number;
  partitionCollisionDetected: boolean;
  sessionEncrypted: boolean;
}

export const AccountCenterView: React.FC<AccountCenterViewProps> = ({
  accounts,
  selectedAccountId,
  onSelectAccount,
  onRefresh,
  onWorkspaceFocus,
}) => {
  const activeId = selectedAccountId || accounts[0]?.id || null;
  const activeAccount = accounts.find((a) => a.id === activeId) || null;

  const [snapshot, setSnapshot] = useState<BrowserContextSnapshot | null>(null);
  const [isolation, setIsolation] = useState<IsolationAudit | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [workspaceTab, setWorkspaceTab] = useState<'workspace' | 'analytics' | 'history'>('workspace');
  const [historyEvents, setHistoryEvents] = useState<Array<{ id: string; event_type: string; detail: string; created_at: string }>>([]);
  const [navLoading, setNavLoading] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [newPlatform, setNewPlatform] = useState('instagram');
  const [newUsername, setNewUsername] = useState('');
  const [newDisplay, setNewDisplay] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [mobileShowWorkspace, setMobileShowWorkspace] = useState(false);

  const loadWorkspace = async (accountId: string) => {
    try {
      const [browserRes, isoRes, histRes] = await Promise.all([
        apiRequest<{ snapshot: BrowserContextSnapshot }>(`/api/browser/${accountId}`),
        apiRequest<IsolationAudit>(`/api/browser/${accountId}/isolation-check`),
        apiRequest<{ events: Array<{ id: string; event_type: string; detail: string; created_at: string }> }>(
          `/api/accounts/${accountId}/history`
        ),
      ]);
      setSnapshot(browserRes.snapshot);
      setUrlInput(browserRes.snapshot?.current_url || '');
      setIsolation(isoRes);
      setHistoryEvents(histRes.events);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to load isolated browser workspace');
    }
  };

  useEffect(() => {
    if (activeId) {
      loadWorkspace(activeId);
    }
  }, [activeId]);

  const handleNavigate = async (e?: React.FormEvent, overrideUrl?: string) => {
    if (e) e.preventDefault();
    if (!activeId) return;
    const target = overrideUrl || urlInput;
    if (!target) return;
    setNavLoading(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ snapshot: BrowserContextSnapshot }>(`/api/browser/${activeId}/navigate`, {
        method: 'POST',
        body: JSON.stringify({ url: target }),
      });
      setSnapshot(res.snapshot);
      setUrlInput(res.snapshot.current_url);
      onRefresh();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Navigation failed');
    } finally {
      setNavLoading(false);
    }
  };

  const handleSessionAction = async (action: 'login' | 'logout' | 'reconnect') => {
    if (!activeId) return;
    setFeedback(null);
    try {
      await apiRequest(`/api/accounts/${activeId}/session`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      await loadWorkspace(activeId);
      onRefresh();
      setFeedback(`Account session updated (${action}).`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Session action failed');
    }
  };

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      const res = await apiRequest<{ account: AccountRecord }>('/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          platform: newPlatform,
          username: newUsername,
          display_name: newDisplay || undefined,
        }),
      });
      setShowAddModal(false);
      setNewUsername('');
      setNewDisplay('');
      onRefresh();
      if (res.account) {
        onSelectAccount(res.account.id);
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not add account');
    }
  };

  const handleRemoveAccount = async (id: string) => {
    try {
      await apiRequest(`/api/accounts/${id}`, { method: 'DELETE' });
      onRefresh();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not remove account');
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#121317] text-white px-5 py-4 border border-white/10">
        <div>
          <h1 className="text-lg font-semibold">Account Center</h1>
          <p className="text-xs text-zinc-400">
            Manage isolated social accounts · Separate cookie & storage partitions per account
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAddModal(true)}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white text-black text-xs font-semibold hover:bg-zinc-200 transition-colors min-h-[40px]"
        >
          <Plus className="w-4 h-4" />
          <span>Add Account</span>
        </button>
      </div>

      {feedback && (
        <div className="rounded-xl bg-[#14161B] border border-white/15 px-4 py-2.5 text-xs text-zinc-200 flex items-center justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback(null)} className="text-zinc-400 hover:text-white">
            Dismiss
          </button>
        </div>
      )}

      {/* Split Workspace Container (White card aesthetic matching Reference Image 1 & 2) */}
      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 overflow-hidden shadow-sm">
        <div className="grid grid-cols-1 lg:grid-cols-12 min-h-[580px]">
          {/* Left Account List */}
          <div
            className={`lg:col-span-4 border-b lg:border-b-0 lg:border-r border-zinc-200 divide-y divide-zinc-100 ${
              mobileShowWorkspace ? 'hidden lg:block' : 'block'
            }`}
          >
            {accounts.map((acc) => {
              const isSelected = acc.id === activeId;
              return (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => {
                    onSelectAccount(acc.id);
                    setMobileShowWorkspace(true);
                    onWorkspaceFocus?.(true);
                  }}
                  className={`w-full px-5 py-4 flex items-center justify-between text-left transition-colors ${
                    isSelected ? 'bg-zinc-100/90' : 'hover:bg-zinc-50'
                  }`}
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-full bg-[#111215] text-white flex items-center justify-center text-xs font-mono shrink-0">
                      0{acc.account_number}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#111215] truncate">{acc.display_name}</p>
                      <p className="text-xs text-zinc-500 truncate">
                        {acc.username} · {acc.platform}
                      </p>
                      <p className="text-[11px] text-zinc-500 tabular-nums mt-0.5">
                        {acc.stats.total} Tasks · {acc.stats.completed} done · {acc.stats.rejected} rejected
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0 ml-2">
                    <span
                      className={`text-xs font-semibold ${
                        acc.session_status === 'active' ? 'text-emerald-600' : 'text-zinc-500'
                      }`}
                    >
                      {acc.session_status === 'active' ? 'Active' : 'Idle'}
                    </span>
                  </div>
                </button>
              );
            })}
            <div className="p-4 text-center text-[11px] text-zinc-400">
              All accounts are isolated inside dedicated platform browser partitions.
            </div>
          </div>

          {/* Right Embedded Account Browser Workspace */}
          <div
            className={`lg:col-span-8 flex flex-col min-w-0 bg-[#FAFAFB] ${
              mobileShowWorkspace ? 'flex' : 'hidden lg:flex'
            }`}
          >
            {activeAccount ? (
              <>
                {/* Embedded Browser Address & Session Bar (Responsive, zero overlap/clipping) */}
                <div className="p-3 sm:p-4 bg-white border-b border-zinc-200 space-y-2.5 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => {
                          setMobileShowWorkspace(false);
                          onWorkspaceFocus?.(false);
                        }}
                        className="lg:hidden inline-flex items-center gap-1 text-xs font-semibold text-zinc-700 px-2.5 py-1.5 rounded-lg bg-zinc-100 shrink-0"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        Accounts
                      </button>

                      <span
                        className={`text-xs font-semibold whitespace-nowrap ${
                          activeAccount.login_status === 'logged_in' ? 'text-emerald-600' : 'text-amber-600'
                        }`}
                      >
                        {activeAccount.login_status === 'logged_in' ? 'Session Active' : 'Logged Out'}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {activeAccount.login_status === 'logged_in' ? (
                        <button
                          type="button"
                          onClick={() => handleSessionAction('logout')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#111215] text-white text-xs font-semibold hover:bg-zinc-800 whitespace-nowrap"
                        >
                          <LogOut className="w-3 h-3 shrink-0" />
                          Logout
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleSessionAction('login')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#111215] text-white text-xs font-semibold hover:bg-zinc-800 whitespace-nowrap"
                        >
                          <LogIn className="w-3 h-3 shrink-0" />
                          Connect Session
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Partition Indicator Pill — isolated row so Lock icon never collides */}
                  <div className="flex items-center gap-2 text-[11px] text-zinc-600 bg-zinc-50 border border-zinc-200/80 rounded-xl px-3 py-1.5 min-w-0">
                    <Lock className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span className="font-mono truncate min-w-0">
                      Partition: {isolation?.isolationPartition || `persist:${activeAccount.id}`}
                    </span>
                  </div>

                  <form onSubmit={(e) => handleNavigate(e)} className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() =>
                        handleNavigate(
                          undefined,
                          `https://workspace.internal/${activeAccount.platform}/${activeAccount.username.replace('@', '')}`
                        )
                      }
                      className="p-2 rounded-xl border border-zinc-200 bg-white hover:bg-zinc-50 text-zinc-600 shrink-0"
                      title="Workspace Home"
                    >
                      <Globe className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNavigate()}
                      className="p-2 rounded-xl border border-zinc-200 bg-white hover:bg-zinc-50 text-zinc-600 shrink-0"
                      title="Reload Isolated Worker"
                    >
                      <RefreshCw className={`w-4 h-4 ${navLoading ? 'animate-spin' : ''}`} />
                    </button>
                    <input
                      type="text"
                      value={urlInput}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="https://example.com or workspace URL"
                      className="min-w-0 flex-1 w-full h-9 px-3 rounded-xl border border-zinc-200 bg-zinc-50 text-xs font-mono text-[#111215] focus:outline-none focus:border-zinc-400"
                    />
                    <button
                      type="submit"
                      disabled={navLoading}
                      className="h-9 px-3.5 sm:px-4 rounded-xl bg-[#111215] text-white text-xs font-semibold hover:bg-zinc-800 disabled:opacity-50 shrink-0"
                    >
                      Go
                    </button>
                  </form>
                </div>

                {/* Sub-Tab Content */}
                <div className="flex-1 p-4 sm:p-5 overflow-y-auto">
                  {workspaceTab === 'workspace' && (
                    <div className="space-y-4">
                      {/* Browser Viewport */}
                      <div className="rounded-2xl border border-zinc-200 bg-white overflow-hidden">
                        {snapshot?.embed_mode === 'remote_worker_required' && snapshot.limitation_notice ? (
                          <div className="p-6 space-y-4">
                            <div className="flex items-start gap-3">
                              <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                              <div>
                                <h3 className="text-sm font-bold text-[#111215]">
                                  Third-Party Embedding Restriction Detected
                                </h3>
                                <p className="text-xs text-zinc-600 mt-1 leading-relaxed">
                                  {snapshot.limitation_notice}
                                </p>
                              </div>
                            </div>
                            <div className="rounded-xl bg-zinc-50 border border-zinc-200 p-4 text-xs text-zinc-700 space-y-1.5 font-mono">
                              <div>Target URL: {snapshot.current_url}</div>
                              <div>Worker Status: {snapshot.worker_status}</div>
                              <div>Isolation Partition: {snapshot.isolation_partition}</div>
                              <div>HTTP Status: {snapshot.http_status ?? 'Blocked / Sandbox Restricted'}</div>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={() => handleNavigate(undefined, `https://workspace.internal/${activeAccount.platform}/${activeAccount.username.replace('@', '')}`)}
                                className="px-4 py-2 rounded-xl bg-[#111215] text-white text-xs font-semibold"
                              >
                                Return to Account Workspace Sandbox
                              </button>
                              <button
                                type="button"
                                onClick={() => handleNavigate(undefined, 'https://example.com')}
                                className="px-4 py-2 rounded-xl border border-zinc-200 text-xs font-semibold text-[#111215] hover:bg-zinc-50"
                              >
                                Test Embeddable URL (example.com)
                              </button>
                            </div>
                          </div>
                        ) : snapshot?.embed_mode === 'proxied_html' && snapshot.preview_html ? (
                          <div className="p-5 space-y-3">
                            <div className="flex items-center justify-between border-b border-zinc-100 pb-2 text-xs text-zinc-500">
                              <span className="font-semibold text-[#111215]">{snapshot.page_title}</span>
                              <span className="font-mono">HTTP {snapshot.http_status}</span>
                            </div>
                            <iframe
                              title={`Isolated preview for ${activeAccount.username}`}
                              sandbox=""
                              srcDoc={snapshot.preview_html}
                              className="w-full h-72 rounded-xl border border-zinc-200 bg-white"
                            />
                          </div>
                        ) : (
                          <div>
                            <div className="relative h-48 sm:h-56 overflow-hidden bg-zinc-900">
                              <img
                                src="/src/assets/images/workspace_mountain_preview_1797427783675.jpg"
                                alt={`${activeAccount.display_name} isolated workspace preview`}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover"
                              />
                              <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent flex flex-col justify-end p-5 text-white">
                                <p className="text-xs text-zinc-300 font-mono">
                                  {activeAccount.platform.toUpperCase()} · {activeAccount.username}
                                </p>
                                <h3 className="text-lg font-semibold mt-0.5">
                                  {activeAccount.display_name} Isolated Browser Context
                                </h3>
                              </div>
                            </div>
                            <div className="p-5 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                              <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-100">
                                <p className="text-zinc-500">Session Isolation</p>
                                <p className="font-semibold text-[#111215] mt-1 flex items-center gap-1.5">
                                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                                  {isolation && !isolation.partitionCollisionDetected ? 'Verified Unique' : 'Isolated'}
                                </p>
                              </div>
                              <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-100">
                                <p className="text-zinc-500">Login State</p>
                                <p className="font-semibold text-[#111215] mt-1 capitalize">
                                  {activeAccount.login_status.replace('_', ' ')}
                                </p>
                              </div>
                              <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-100">
                                <p className="text-zinc-500">Delivery Policy</p>
                                <p className="font-semibold text-[#111215] mt-1 capitalize">
                                  {activeAccount.delivery_mode.replace('_', ' ')}
                                </p>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500">
                        <span>
                          Quick test URLs:{' '}
                          <button
                            type="button"
                            onClick={() => handleNavigate(undefined, 'https://example.com')}
                            className="underline text-[#111215] font-medium"
                          >
                            https://example.com
                          </button>{' '}
                          ·{' '}
                          <button
                            type="button"
                            onClick={() => handleNavigate(undefined, 'https://instagram.com')}
                            className="underline text-[#111215] font-medium"
                          >
                            https://instagram.com
                          </button>
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleSessionAction('reconnect')}
                            className="px-3 py-1.5 rounded-lg border border-zinc-200 bg-white text-[#111215] font-medium hover:bg-zinc-50"
                          >
                            Reconnect Worker
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveAccount(activeAccount.id)}
                            className="px-3 py-1.5 rounded-lg border border-red-200 text-red-600 font-medium hover:bg-red-50 inline-flex items-center gap-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Remove
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {workspaceTab === 'analytics' && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                      <div className="p-4 rounded-2xl bg-white border border-zinc-200">
                        <p className="text-xs text-zinc-500">Assigned Tasks</p>
                        <p className="text-2xl font-bold tabular-nums mt-1">{activeAccount.stats.total}</p>
                      </div>
                      <div className="p-4 rounded-2xl bg-white border border-zinc-200">
                        <p className="text-xs text-zinc-500">Completed</p>
                        <p className="text-2xl font-bold text-emerald-600 tabular-nums mt-1">
                          {activeAccount.stats.completed}
                        </p>
                      </div>
                      <div className="p-4 rounded-2xl bg-white border border-zinc-200">
                        <p className="text-xs text-zinc-500">Rejected</p>
                        <p className="text-2xl font-bold text-red-600 tabular-nums mt-1">
                          {activeAccount.stats.rejected}
                        </p>
                      </div>
                      <div className="p-4 rounded-2xl bg-white border border-zinc-200">
                        <p className="text-xs text-zinc-500">Failed</p>
                        <p className="text-2xl font-bold text-amber-600 tabular-nums mt-1">
                          {activeAccount.stats.failed}
                        </p>
                      </div>
                      <div className="p-4 rounded-2xl bg-white border border-zinc-200">
                        <p className="text-xs text-zinc-500">Completion Rate</p>
                        <p className="text-2xl font-bold tabular-nums mt-1">
                          {activeAccount.stats.completion_rate}%
                        </p>
                      </div>
                      <div className="p-4 rounded-2xl bg-white border border-zinc-200">
                        <p className="text-xs text-zinc-500">Rejection Rate</p>
                        <p className="text-2xl font-bold tabular-nums mt-1">
                          {activeAccount.stats.rejection_rate}%
                        </p>
                      </div>
                    </div>
                  )}

                  {workspaceTab === 'history' && (
                    <div className="space-y-3">
                      <h3 className="text-xs font-bold text-zinc-500 uppercase tracking-wider">
                        Navigation & Task Activity History
                      </h3>
                      <div className="rounded-2xl bg-white border border-zinc-200 divide-y divide-zinc-100">
                        {historyEvents.map((ev) => (
                          <div key={ev.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-4 text-xs">
                            <div className="min-w-0">
                              <span className="font-semibold text-[#111215] capitalize">
                                {ev.event_type.replace('_', ' ')}
                              </span>
                              <p className="text-zinc-500 mt-0.5 break-words">{ev.detail}</p>
                            </div>
                            <span className="font-mono text-zinc-400 shrink-0">
                              {new Date(ev.created_at).toLocaleString()}
                            </span>
                          </div>
                        ))}
                        {historyEvents.length === 0 && (
                          <div className="p-6 text-center text-xs text-zinc-400">
                            No activity logged for this account yet.
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Bottom Workspace Tabs (Matching Reference Image 2) */}
                <div className="bg-white border-t border-zinc-200 px-2 sm:px-4 py-2.5 flex items-center justify-around gap-1">
                  <button
                    type="button"
                    onClick={() => setWorkspaceTab('workspace')}
                    className={`inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-xl text-xs font-semibold transition-colors ${
                      workspaceTab === 'workspace' ? 'bg-[#111215] text-white' : 'text-zinc-600 hover:bg-zinc-100'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    Workspace
                  </button>
                  <button
                    type="button"
                    onClick={() => setWorkspaceTab('analytics')}
                    className={`inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-xl text-xs font-semibold transition-colors ${
                      workspaceTab === 'analytics' ? 'bg-[#111215] text-white' : 'text-zinc-600 hover:bg-zinc-100'
                    }`}
                  >
                    <BarChart3 className="w-3.5 h-3.5" />
                    Analytics
                  </button>
                  <button
                    type="button"
                    onClick={() => setWorkspaceTab('history')}
                    className={`inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-xl text-xs font-semibold transition-colors ${
                      workspaceTab === 'history' ? 'bg-[#111215] text-white' : 'text-zinc-600 hover:bg-zinc-100'
                    }`}
                  >
                    <History className="w-3.5 h-3.5" />
                    History
                  </button>
                </div>
              </>
            ) : (
              <div className="p-10 text-center text-sm text-zinc-500">
                Select or add an account to open its isolated browser workspace.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Add Account Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-3xl bg-[#121317] border border-white/15 p-6 text-white space-y-4">
            <h2 className="text-lg font-semibold">Add Isolated Account</h2>
            <form onSubmit={handleAddAccount} className="space-y-3.5">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Platform</label>
                <select
                  value={newPlatform}
                  onChange={(e) => setNewPlatform(e.target.value)}
                  className="w-full h-11 px-3 rounded-xl bg-[#0A0A0C] border border-white/10 text-sm text-white"
                >
                  <option value="instagram">Instagram</option>
                  <option value="youtube">YouTube</option>
                  <option value="web">Web Portal</option>
                  <option value="tiktok">TikTok</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Username</label>
                <input
                  type="text"
                  required
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder="@user_six"
                  className="w-full h-11 px-3 rounded-xl bg-[#0A0A0C] border border-white/10 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Display Label (optional)</label>
                <input
                  type="text"
                  value={newDisplay}
                  onChange={(e) => setNewDisplay(e.target.value)}
                  placeholder="Account 06"
                  className="w-full h-11 px-3 rounded-xl bg-[#0A0A0C] border border-white/10 text-sm text-white"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2.5 rounded-xl border border-white/15 text-xs font-semibold text-zinc-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2.5 rounded-xl bg-white text-black text-xs font-semibold"
                >
                  Create Workspace
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
