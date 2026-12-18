import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Cable,
  CheckCircle2,
  Cpu,
  Download,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Webhook,
} from 'lucide-react';
import { apiRequest, getAuthToken } from '../lib/api';

interface ConnectorResponse {
  config: {
    auto_relay_to_apk: boolean;
    sync_approved_workflows: boolean;
    enforce_permission_gate: boolean;
    downstream_apk_endpoint: string;
    last_relay_at: string | null;
  };
  integrations: Array<{ id: string; provider_name: string; api_key_prefix: string; enabled: number }>;
  devices: Array<{
    id: string;
    device_name: string;
    device_model: string;
    android_version: string;
    status: string;
    last_seen_at: string | null;
  }>;
  approvedWorkflows: Array<{
    id: string;
    name: string;
    target_app: string;
    status: string;
    current_version: number;
  }>;
  androidOnline: boolean;
}

export const ConnectorView: React.FC = () => {
  const [data, setData] = useState<ConnectorResponse | null>(null);
  const [autoRelay, setAutoRelay] = useState(true);
  const [syncWorkflows, setSyncWorkflows] = useState(true);
  const [permissionGate, setPermissionGate] = useState(true);
  const [endpoint, setEndpoint] = useState('wss://companion-apk/ws');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadConnector = async () => {
    try {
      const res = await apiRequest<ConnectorResponse>('/api/connector');
      setData(res);
      setAutoRelay(res.config.auto_relay_to_apk);
      setSyncWorkflows(res.config.sync_approved_workflows);
      setPermissionGate(res.config.enforce_permission_gate);
      setEndpoint(res.config.downstream_apk_endpoint);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to load connector state');
    }
  };

  useEffect(() => {
    loadConnector();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      await apiRequest('/api/connector', {
        method: 'PUT',
        body: JSON.stringify({
          auto_relay_to_apk: autoRelay,
          sync_approved_workflows: syncWorkflows,
          enforce_permission_gate: permissionGate,
          downstream_apk_endpoint: endpoint.trim() || 'wss://companion-apk/ws',
        }),
      });
      await loadConnector();
      setNotice('Connector bridge settings saved and active.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not save connector config');
    } finally {
      setSaving(false);
    }
  };

  const handleRelayTest = async () => {
    setTesting(true);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; relayedAt: string; workflowsSynced: number; androidOnline: boolean }>(
        '/api/connector/relay-test',
        { method: 'POST' }
      );
      await loadConnector();
      setNotice(
        `Relay test dispatched (${res.workflowsSynced} approved workflows bundled · APK socket ${
          res.androidOnline ? 'Online' : 'Standby'
        }).`
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Relay test failed');
    } finally {
      setTesting(false);
    }
  };

  const handleDownloadSourceZip = async () => {
    setDownloadingZip(true);
    setNotice(null);
    try {
      const token = getAuthToken();
      const res = await fetch('/api/export-source.zip', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Failed to export source ZIP');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'ai-automation-platform-source.zip';
      a.click();
      URL.revokeObjectURL(url);
      setNotice('Full source code archive (ai-automation-platform-source.zip) downloaded.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'ZIP download failed');
    } finally {
      setDownloadingZip(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#121317] text-white px-5 py-4 border border-white/10">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-white/10 flex items-center justify-center shrink-0">
            <Cable className="w-5 h-5 text-white" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold truncate">Automation Connector Hub</h1>
            <p className="text-xs text-zinc-400">
              Admin Bridge connecting Upstream Task Providers, Trained Workflows, and the Automated Execution APK
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleDownloadSourceZip}
          disabled={downloadingZip}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white text-black text-xs font-semibold hover:bg-zinc-200 transition-colors min-h-[40px] shrink-0 disabled:opacity-60"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{downloadingZip ? 'Preparing ZIP...' : 'Download Full Code (.zip)'}</span>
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

      {/* 3-Stage Architecture Pipeline */}
      <div className="rounded-3xl bg-[#121317] text-white border border-white/10 p-5 sm:p-6 space-y-4">
        <h2 className="text-sm font-semibold text-zinc-200">End-to-End Automated Bridge Pipeline</h2>
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-center">
          <div className="rounded-2xl bg-[#0A0A0C] border border-white/10 p-4 space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <Webhook className="w-4 h-4 text-zinc-300 shrink-0" />
              <span>1. Task Provider</span>
            </div>
            <p className="text-[11px] text-zinc-400">
              External Website / Webhook sends tasks to <span className="font-mono text-zinc-300">/api/webhooks/tasks</span>
            </p>
            <p className="text-[11px] font-mono text-emerald-400">
              {data?.integrations.length || 0} active connector key(s)
            </p>
          </div>

          <div className="hidden md:flex justify-center text-zinc-500">
            <ArrowRight className="w-5 h-5" />
          </div>

          <div className="rounded-2xl bg-gradient-to-br from-[#232630] to-[#111318] border border-white/20 p-4 space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <Cpu className="w-4 h-4 text-sky-400 shrink-0" />
              <span>2. Admin Hub (Here)</span>
            </div>
            <p className="text-[11px] text-zinc-300">
              Validates permissions, attaches approved voice & screen workflows, and dispatches tasks.
            </p>
            <p className="text-[11px] font-mono text-sky-400">
              {data?.approvedWorkflows.length || 0} approved workflow(s) synced
            </p>
          </div>

          <div className="hidden md:flex justify-center text-zinc-500">
            <ArrowRight className="w-5 h-5" />
          </div>

          <div className="rounded-2xl bg-[#0A0A0C] border border-white/10 p-4 space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <Smartphone className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>3. Execution APK</span>
            </div>
            <p className="text-[11px] text-zinc-400">
              Receives relay via WebSocket, listens to voice commands, and automates approved steps.
            </p>
            <p className={`text-[11px] font-mono ${data?.androidOnline ? 'text-emerald-400' : 'text-amber-400'}`}>
              {data?.androidOnline ? 'APK Socket Online' : `${data?.devices.length || 0} Device(s) Paired`}
            </p>
          </div>
        </div>
      </div>

      {/* Bridge Rules & Live Relay Test */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <form
          onSubmit={handleSave}
          className="lg:col-span-7 rounded-3xl bg-white text-[#111215] border border-zinc-200 p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold">Connector Routing & Automation Policy</h2>
              <p className="text-xs text-zinc-500">
                Controls how approved tasks, voice commands, and trained workflows flow to your Execution APK.
              </p>
            </div>
            <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
          </div>

          <div className="space-y-3 text-xs">
            <label className="flex items-start justify-between gap-3 p-3.5 rounded-2xl bg-zinc-50 border border-zinc-200 cursor-pointer">
              <div className="min-w-0">
                <p className="font-semibold text-[#111215]">Auto-Relay Approved Tasks to Execution APK</p>
                <p className="text-zinc-500 mt-0.5">
                  Automatically broadcast approved tasks over WebSocket (<span className="font-mono">connector:dispatch_task</span>) for hands-free APK execution.
                </p>
              </div>
              <input
                type="checkbox"
                checked={autoRelay}
                onChange={(e) => setAutoRelay(e.target.checked)}
                className="w-4 h-4 mt-1 accent-[#111215] shrink-0"
              />
            </label>

            <label className="flex items-start justify-between gap-3 p-3.5 rounded-2xl bg-zinc-50 border border-zinc-200 cursor-pointer">
              <div className="min-w-0">
                <p className="font-semibold text-[#111215]">Sync Approved Training Workflows & Voice Rules</p>
                <p className="text-zinc-500 mt-0.5">
                  Push all approved workflows from Training Center so the Execution APK runs taught flows via voice or task trigger.
                </p>
              </div>
              <input
                type="checkbox"
                checked={syncWorkflows}
                onChange={(e) => setSyncWorkflows(e.target.checked)}
                className="w-4 h-4 mt-1 accent-[#111215] shrink-0"
              />
            </label>

            <label className="flex items-start justify-between gap-3 p-3.5 rounded-2xl bg-zinc-50 border border-zinc-200 cursor-pointer">
              <div className="min-w-0">
                <p className="font-semibold text-[#111215]">Enforce Permission Center Gate</p>
                <p className="text-zinc-500 mt-0.5">
                  Require Permission Center & Emergency Stop checks before any automated action relays to the Execution APK.
                </p>
              </div>
              <input
                type="checkbox"
                checked={permissionGate}
                onChange={(e) => setPermissionGate(e.target.checked)}
                className="w-4 h-4 mt-1 accent-[#111215] shrink-0"
              />
            </label>

            <div>
              <label className="block font-semibold text-zinc-700 mb-1.5">Downstream Execution APK Channel</label>
              <input
                type="text"
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-zinc-200 bg-zinc-50 font-mono text-xs text-[#111215]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="h-10 px-5 rounded-full bg-[#111215] text-white text-xs font-semibold hover:bg-zinc-800 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Connector Settings'}
            </button>
            <button
              type="button"
              onClick={handleRelayTest}
              disabled={testing}
              className="h-10 px-4 rounded-full border border-zinc-300 text-[#111215] text-xs font-semibold hover:bg-zinc-50 inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {testing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>Test Workflow & Task Relay</span>
            </button>
          </div>
        </form>

        {/* Synced Workflows & Paired APK Summary */}
        <div className="lg:col-span-5 rounded-3xl bg-white text-[#111215] border border-zinc-200 p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold">Ready for Automated APK Execution</h2>
            <span className="text-[11px] font-mono text-zinc-500">
              {data?.config.last_relay_at
                ? `Last relay: ${new Date(data.config.last_relay_at).toLocaleTimeString()}`
                : 'No relay yet'}
            </span>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold text-zinc-500">Approved & Active Training Workflows</p>
            <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-2xl overflow-hidden text-xs">
              {(data?.approvedWorkflows || []).map((wf) => (
                <div key={wf.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-white">
                  <div className="min-w-0">
                    <p className="font-semibold text-[#111215] truncate">{wf.name}</p>
                    <p className="text-[11px] text-zinc-500 truncate">
                      {wf.target_app} · v{wf.current_version}
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold capitalize shrink-0">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {wf.status}
                  </span>
                </div>
              ))}
              {(!data || data.approvedWorkflows.length === 0) && (
                <div className="p-4 text-center text-zinc-500">
                  Approve a trained workflow in Training Center to auto-sync it with the Execution APK.
                </div>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold text-zinc-500">Paired Execution APK Devices</p>
            <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-2xl overflow-hidden text-xs">
              {(data?.devices || []).map((dev) => (
                <div key={dev.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-white">
                  <div className="min-w-0">
                    <p className="font-semibold truncate">{dev.device_name}</p>
                    <p className="text-[11px] text-zinc-500 truncate">
                      {dev.device_model} · Android {dev.android_version}
                    </p>
                  </div>
                  <span className="font-mono text-[11px] capitalize text-zinc-600 shrink-0">{dev.status}</span>
                </div>
              ))}
              {(!data || data.devices.length === 0) && (
                <div className="p-4 text-center text-zinc-500">
                  No Execution APK paired yet. Register your Android device in Settings.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
