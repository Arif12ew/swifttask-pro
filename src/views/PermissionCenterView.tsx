import React, { useEffect, useState } from 'react';
import { AlertOctagon, CheckCircle2, Code2, History, RotateCcw, Save, Shield } from 'lucide-react';
import type { AccountRecord, PermissionRule, PermissionScope } from '../../packages/shared-types/index.ts';
import { apiRequest } from '../lib/api';

interface PolicyRecord {
  id: string;
  scope_level: PermissionScope;
  scope_target_id: string;
  policy: Record<string, PermissionRule>;
  emergency_stop: boolean;
  version_number: number;
}

interface PolicyVersion {
  id: string;
  version_number: number;
  scope_level: string;
  scope_target_id: string;
  changed_by: string;
  change_reason: string;
  created_at: string;
}

const DEFAULT_ACTIONS: Array<[string, string]> = [
  ['screen_observation', 'Screen Observation'],
  ['voice_recognition', 'Voice Recognition'],
  ['navigation', 'Navigation'],
  ['scrolling', 'Auto Scroll'],
  ['search', 'Search'],
  ['text_entry', 'Text Entry'],
  ['click', 'Click Actions'],
  ['form_submission', 'Form Submission'],
  ['file_upload', 'File Upload'],
  ['file_download', 'File Download'],
  ['account_logout', 'Account Logout'],
  ['delete_content', 'Delete Content'],
  ['sensitive_account_changes', 'Sensitive Account Changes'],
];

export const PermissionCenterView: React.FC<{ accounts: AccountRecord[] }> = ({ accounts }) => {
  const [scope, setScope] = useState<PermissionScope>('global');
  const [targetId, setTargetId] = useState('global');
  const [policies, setPolicies] = useState<PolicyRecord[]>([]);
  const [versions, setVersions] = useState<PolicyVersion[]>([]);
  const [draftPolicy, setDraftPolicy] = useState<Record<string, PermissionRule>>({});
  const [jsonText, setJsonText] = useState('{}');
  const [showJson, setShowJson] = useState(false);
  const [emergencyStop, setEmergencyStop] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadPermissions = async () => {
    try {
      const res = await apiRequest<{ policies: PolicyRecord[]; versions: PolicyVersion[] }>('/api/permissions');
      setPolicies(res.policies);
      setVersions(res.versions);
      const globalPol = res.policies.find((p) => p.scope_level === 'global');
      setEmergencyStop(Boolean(globalPol?.emergency_stop));
      syncEditor(res.policies, scope, targetId);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to load permissions');
    }
  };

  const syncEditor = (list: PolicyRecord[], sc: PermissionScope, tgt: string) => {
    const match = list.find((p) => p.scope_level === sc && p.scope_target_id === tgt);
    const base =
      match?.policy ||
      Object.fromEntries(DEFAULT_ACTIONS.map(([k]) => [k, k === 'delete_content' || k === 'sensitive_account_changes' ? 'block' : 'confirm']));
    setDraftPolicy(base);
    setJsonText(JSON.stringify(base, null, 2));
  };

  useEffect(() => {
    loadPermissions();
  }, []);

  const handleScopeChange = (newScope: PermissionScope) => {
    setScope(newScope);
    const nextTarget =
      newScope === 'global' ? 'global' : newScope === 'account' ? accounts[0]?.id || 'account_01' : 'wf_youtube_channel_check';
    setTargetId(nextTarget);
    syncEditor(policies, newScope, nextTarget);
  };

  const handleValidateJson = () => {
    try {
      const parsed = JSON.parse(jsonText) as Record<string, string>;
      for (const [k, v] of Object.entries(parsed)) {
        if (!['allow', 'confirm', 'block'].includes(v)) {
          throw new Error(`Invalid rule value "${v}" for "${k}". Must be allow, confirm, or block.`);
        }
      }
      setDraftPolicy(parsed as Record<string, PermissionRule>);
      setStatusMsg('JSON policy validated successfully.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Invalid JSON policy');
    }
  };

  const handleSave = async () => {
    setStatusMsg(null);
    try {
      const policyToSave = showJson ? JSON.parse(jsonText) : draftPolicy;
      await apiRequest('/api/permissions', {
        method: 'PUT',
        body: JSON.stringify({
          scope_level: scope,
          scope_target_id: targetId,
          policy: policyToSave,
          reason: `Updated ${scope} policy from Permission Center`,
        }),
      });
      await loadPermissions();
      setStatusMsg('Permission policy validated, saved, and enforced on backend.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Could not save permission policy');
    }
  };

  const handleEmergencyStop = async () => {
    const next = !emergencyStop;
    try {
      await apiRequest('/api/permissions/emergency-stop', {
        method: 'POST',
        body: JSON.stringify({ active: next }),
      });
      setEmergencyStop(next);
      setStatusMsg(next ? 'EMERGENCY STOP ENGAGED: All automated executions blocked.' : 'Emergency stop cleared.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to toggle emergency stop');
    }
  };

  const handleRestore = async (versionId: string) => {
    try {
      await apiRequest('/api/permissions/restore', {
        method: 'POST',
        body: JSON.stringify({ version_id: versionId }),
      });
      await loadPermissions();
      setStatusMsg('Restored previous permission policy version.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Restore failed');
    }
  };

  return (
    <div className="space-y-5">
      {/* Main Dark Permission Card (Matches Reference Image 1 & 2) */}
      <div className="rounded-3xl bg-[#121317] text-white border border-white/10 p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white/10 flex items-center justify-center">
              <Shield className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-lg font-semibold">Permission Center</h1>
              <p className="text-xs text-zinc-400">
                Control what actions can be automated · Enforced server-side before execution
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleEmergencyStop}
            className={`px-4 py-2.5 rounded-full text-xs font-semibold inline-flex items-center gap-2 transition-colors min-h-[40px] ${
              emergencyStop
                ? 'bg-red-600 text-white hover:bg-red-700'
                : 'bg-red-500/15 text-red-300 border border-red-500/40 hover:bg-red-500/25'
            }`}
          >
            <AlertOctagon className="w-4 h-4" />
            {emergencyStop ? 'Emergency Stop Active (Click to Clear)' : 'Emergency Stop'}
          </button>
        </div>

        {/* Scope Selector Tabs + JSON Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 bg-[#0A0A0C] p-1 rounded-2xl sm:rounded-full border border-white/10 max-w-full">
            {(
              [
                ['global', 'General'],
                ['account', 'Per Account'],
                ['workflow', 'Per Workflow'],
              ] as const
            ).map(([sc, label]) => (
              <button
                key={sc}
                type="button"
                onClick={() => handleScopeChange(sc)}
                className={`px-3 sm:px-4 py-1.5 rounded-full text-xs font-semibold transition-colors whitespace-nowrap ${
                  scope === sc ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 max-w-full">
            {scope === 'account' && (
              <select
                value={targetId}
                onChange={(e) => {
                  setTargetId(e.target.value);
                  syncEditor(policies, 'account', e.target.value);
                }}
                className="h-9 px-3 rounded-xl bg-[#0A0A0C] border border-white/15 text-xs text-white max-w-full min-w-0"
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.display_name} ({a.username})
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => setShowJson((v) => !v)}
              className="h-9 px-4 rounded-full border border-white/15 text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5 shrink-0"
            >
              <Code2 className="w-3.5 h-3.5" />
              {showJson ? 'Visual Editor' : 'JSON Editor'}
            </button>
          </div>
        </div>

        {statusMsg && (
          <div className="rounded-xl bg-white/[0.06] border border-white/15 px-4 py-2.5 text-xs text-zinc-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{statusMsg}</span>
          </div>
        )}

        {/* Split Visual Editor & Live JSON Preview (Matches Reference Image 2) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className={`lg:col-span-7 space-y-2.5 ${showJson ? 'hidden lg:block' : ''}`}>
            {DEFAULT_ACTIONS.map(([key, label]) => {
              const val = draftPolicy[key] || 'confirm';
              return (
                <div
                  key={key}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-[#0A0A0C] border border-white/10"
                >
                  <span className="text-xs font-medium text-zinc-200 min-w-0 truncate">{label}</span>
                  <select
                    value={val}
                    onChange={(e) => {
                      const next = { ...draftPolicy, [key]: e.target.value as PermissionRule };
                      setDraftPolicy(next);
                      setJsonText(JSON.stringify(next, null, 2));
                    }}
                    className={`h-8 px-3 rounded-full text-xs font-semibold border focus:outline-none ${
                      val === 'allow'
                        ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                        : val === 'block'
                        ? 'bg-red-500/15 border-red-500/40 text-red-300'
                        : 'bg-white/10 border-white/20 text-white'
                    }`}
                  >
                    <option value="allow" className="bg-[#121317] text-white">
                      Allow
                    </option>
                    <option value="confirm" className="bg-[#121317] text-white">
                      Confirm
                    </option>
                    <option value="block" className="bg-[#121317] text-white">
                      Block
                    </option>
                  </select>
                </div>
              );
            })}
          </div>

          <div className={`lg:col-span-5 flex flex-col space-y-3 ${!showJson ? 'hidden lg:flex' : ''}`}>
            <textarea
              value={jsonText}
              onChange={(e) => setJsonText(e.target.value)}
              rows={16}
              className="flex-1 w-full p-4 rounded-2xl bg-[#0A0A0C] border border-white/15 font-mono text-xs text-zinc-200 focus:outline-none"
            />
            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={handleValidateJson}
                className="h-10 px-5 rounded-full bg-white text-black text-xs font-semibold hover:bg-zinc-200"
              >
                Validate
              </button>
              <button
                type="button"
                onClick={handleSave}
                className="h-10 px-5 rounded-full bg-white/15 border border-white/20 text-white text-xs font-semibold hover:bg-white/25 inline-flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                Save Policy
              </button>
            </div>
          </div>
        </div>

        {/* Mobile Save CTA */}
        <div className="lg:hidden">
          <button
            type="button"
            onClick={handleSave}
            className="w-full h-12 rounded-full bg-white text-black text-sm font-semibold"
          >
            Save Policy
          </button>
        </div>
      </div>

      {/* Policy Version History */}
      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 p-5 space-y-3">
        <h2 className="text-sm font-bold flex items-center gap-2">
          <History className="w-4 h-4" /> Policy Version History
        </h2>
        <div className="divide-y divide-zinc-100 text-xs">
          {versions.slice(0, 8).map((v) => (
            <div key={v.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-semibold capitalize">{v.scope_level}</span> ({v.scope_target_id}) ·{' '}
                <span className="font-mono">v{v.version_number}</span> · {v.change_reason}
              </div>
              <button
                type="button"
                onClick={() => handleRestore(v.id)}
                className="px-3 py-1 rounded-lg border border-zinc-200 hover:bg-zinc-50 font-semibold inline-flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                Restore
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
