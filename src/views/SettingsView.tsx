import React, { useEffect, useState } from 'react';
import { Bot, Download, FileArchive, KeyRound, RefreshCw, Smartphone, Webhook } from 'lucide-react';
import { apiRequest, getAuthToken } from '../lib/api';

interface AiSettings {
  enabled: boolean;
  provider: string;
  model: string;
  training_only_isolation?: boolean;
  usage_requests: number;
  usage_tokens: number;
  last_test_status: string | null;
  last_test_at: string | null;
  serverKeyConfigured: boolean;
}

interface Device {
  id: string;
  device_name: string;
  device_model: string;
  android_version: string;
  app_version: string;
  status: string;
  last_seen_at: string | null;
}

export const SettingsView: React.FC = () => {
  const [ai, setAi] = useState<AiSettings | null>(null);
  const [aiTestMsg, setAiTestMsg] = useState<string | null>(null);
  const [integrations, setIntegrations] = useState<Array<{ id: string; provider_name: string; api_key_prefix: string }>>([]);
  const [rotatedCreds, setRotatedCreds] = useState<{ apiKey: string; webhookSecret: string } | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [deviceName, setDeviceName] = useState('Pixel Companion');
  const [deviceModel, setDeviceModel] = useState('Android 14');
  const [newDeviceInfo, setNewDeviceInfo] = useState<{ deviceId: string; deviceToken: string; wsEndpoint: string } | null>(null);
  const [downloadingZip, setDownloadingZip] = useState(false);
  const [zipMsg, setZipMsg] = useState<string | null>(null);

  const loadAll = async () => {
    const [aiRes, intRes, devRes] = await Promise.all([
      apiRequest<{ settings: AiSettings }>('/api/settings/ai'),
      apiRequest<{ integrations: typeof integrations }>('/api/integrations'),
      apiRequest<{ devices: Device[] }>('/api/devices'),
    ]);
    setAi(aiRes.settings);
    setIntegrations(intRes.integrations);
    setDevices(devRes.devices);
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleSaveAi = async (enabled: boolean, model: string) => {
    await apiRequest('/api/settings/ai', {
      method: 'PUT',
      body: JSON.stringify({ enabled, model }),
    });
    await loadAll();
  };

  const handleTestAi = async () => {
    setAiTestMsg('Testing server-side AI provider connection...');
    const res = await apiRequest<{ ok: boolean; message: string }>('/api/settings/ai/test', { method: 'POST' });
    setAiTestMsg(res.message);
    await loadAll();
  };

  const handleRotateWebhookCreds = async () => {
    const res = await apiRequest<{ apiKey: string; webhookSecret: string }>('/api/integrations/rotate-secret', {
      method: 'POST',
    });
    setRotatedCreds(res);
    await loadAll();
  };

  const handleRegisterDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiRequest<{ deviceId: string; deviceToken: string; wsEndpoint: string }>('/api/devices/register', {
      method: 'POST',
      body: JSON.stringify({
        device_name: deviceName,
        device_model: deviceModel,
        android_version: '14',
        app_version: '1.0.0',
        permissions_granted: { overlay: true, accessibility: true, microphone: true },
      }),
    });
    setNewDeviceInfo(res);
    await loadAll();
  };

  const handleDownloadSourceZip = async () => {
    setDownloadingZip(true);
    setZipMsg(null);
    try {
      const token = getAuthToken();
      const res = await fetch('/api/export-source.zip', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.error || `Unable to generate ZIP archive (HTTP ${res.status}).`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'ai-automation-platform-source.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      setZipMsg(`Full project source ZIP downloaded (${Math.round(blob.size / 1024)} KB).`);
    } catch (err) {
      setZipMsg(err instanceof Error ? err.message : 'ZIP download failed.');
    } finally {
      setDownloadingZip(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-2xl bg-[#121317] text-white px-5 py-4 border border-white/10">
        <h1 className="text-lg font-semibold">Platform Settings</h1>
        <p className="text-xs text-zinc-400">
          Optional AI provider, external webhook credentials, and Android companion pairing
        </p>
      </div>

      {/* Optional AI Provider Configuration (Key managed securely via server environment secrets) */}
      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-[#111215] text-white flex items-center justify-center">
              <Bot className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold">Optional AI Provider (Training-Only Isolated)</h2>
              <p className="text-xs text-zinc-500">
                Strictly sandboxed to Training &amp; Manual Voice Q&amp;A. Has zero access to and never blocks automated tasks, providers, or accounts.
              </p>
            </div>
          </div>

          {ai && (
            <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold">
              <input
                type="checkbox"
                checked={ai.enabled}
                onChange={(e) => handleSaveAi(e.target.checked, ai.model)}
                className="w-4 h-4 accent-[#111215]"
              />
              <span>{ai.enabled ? 'AI Provider Enabled' : 'AI Provider Disabled'}</span>
            </label>
          )}
        </div>

        {ai && (
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
            <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
              <p className="text-zinc-500 mb-1">Model Selection</p>
              <select
                value={ai.model}
                onChange={(e) => handleSaveAi(ai.enabled, e.target.value)}
                className="w-full h-9 px-2.5 rounded-lg bg-white border border-zinc-200 font-semibold"
              >
                <option value="gemini-4-hydrogen">Gemini Flash (Balanced)</option>
                <option value="gemini-3.5-flash-lite">Gemini Flash Lite (Fast)</option>
              </select>
            </div>

            <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
              <p className="text-zinc-500">Server Secret Status</p>
              <p className="font-semibold mt-1.5">
                {ai.serverKeyConfigured ? 'Configured in Server Secrets' : 'Not Configured (Local Mode Active)'}
              </p>
            </div>

            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
              <p className="text-emerald-800">Isolation Scope</p>
              <p className="font-semibold text-emerald-700 mt-1.5">
                {ai.training_only_isolation !== false ? 'Training-Only (Cannot Block Automation)' : 'Training-Only'}
              </p>
            </div>

            <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
              <p className="text-zinc-500">Usage Telemetry</p>
              <p className="font-mono font-semibold mt-1.5 tabular-nums">
                {ai.usage_requests} requests · {ai.usage_tokens} tokens
              </p>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleTestAi}
            className="h-9 px-4 rounded-xl bg-[#111215] text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Test Connection
          </button>
          {aiTestMsg && <span className="text-xs text-zinc-600">{aiTestMsg}</span>}
        </div>
      </div>

      {/* External Task Tool Webhook Integration */}
      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-[#111215] text-white flex items-center justify-center">
              <Webhook className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold">External Task Integration Webhook</h2>
              <p className="text-xs text-zinc-500">
                Endpoint: <span className="font-mono">POST /api/webhooks/tasks</span> · HMAC-SHA256 & idempotency protected
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleRotateWebhookCreds}
            className="h-9 px-4 rounded-xl border border-zinc-200 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-zinc-50"
          >
            <KeyRound className="w-3.5 h-3.5" />
            Generate / Rotate Integration Keys
          </button>
        </div>

        {integrations.map((i) => (
          <div key={i.id} className="text-xs text-zinc-600 font-mono bg-zinc-50 rounded-xl p-3 border border-zinc-200">
            Provider: {i.provider_name} · Key Prefix: {i.api_key_prefix}...
          </div>
        ))}

        {rotatedCreds && (
          <div className="rounded-xl bg-zinc-900 text-zinc-100 p-4 text-xs font-mono space-y-1 break-all">
            <p className="text-amber-300 font-sans font-semibold mb-1">
              Copy these credentials now (stored hashed/encrypted on server):
            </p>
            <div>X-API-Key: {rotatedCreds.apiKey}</div>
            <div>HMAC Secret: {rotatedCreds.webhookSecret}</div>
          </div>
        )}
      </div>

      {/* Android Companion APK Device Pairing */}
      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-[#111215] text-white flex items-center justify-center">
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-bold">Android Companion APK Devices</h2>
            <p className="text-xs text-zinc-500">
              Pair native Kotlin companion devices to stream Live Training events and floating assistant actions.
            </p>
          </div>
        </div>

        <form onSubmit={handleRegisterDevice} className="flex flex-col sm:flex-row flex-wrap gap-2">
          <input
            type="text"
            value={deviceName}
            onChange={(e) => setDeviceName(e.target.value)}
            placeholder="Device name"
            className="w-full sm:flex-1 min-w-0 h-9 px-3 rounded-xl border border-zinc-200 text-xs"
          />
          <input
            type="text"
            value={deviceModel}
            onChange={(e) => setDeviceModel(e.target.value)}
            placeholder="Model"
            className="w-full sm:flex-1 min-w-0 h-9 px-3 rounded-xl border border-zinc-200 text-xs"
          />
          <button type="submit" className="h-9 px-4 rounded-xl bg-[#111215] text-white text-xs font-semibold shrink-0">
            Register Android Device
          </button>
        </form>

        {newDeviceInfo && (
          <div className="rounded-xl bg-zinc-900 text-zinc-100 p-4 text-xs font-mono space-y-1 break-all">
            <p className="text-emerald-300 font-sans font-semibold mb-1">
              Paste these 3 values inside the SwiftTask Companion APK:
            </p>
            <div>Website URL: {window.location.origin}</div>
            <div>Device ID: {newDeviceInfo.deviceId}</div>
            <div>Bearer Token: {newDeviceInfo.deviceToken}</div>
            <div className="text-zinc-400">WS Path: {newDeviceInfo.wsEndpoint}</div>
          </div>
        )}

        <div className="divide-y divide-zinc-100 text-xs">
          {devices.map((d) => (
            <div key={d.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="font-semibold">{d.device_name}</span> · {d.device_model} (Android {d.android_version})
              </div>
              <span className={`font-semibold capitalize ${d.status === 'online' ? 'text-emerald-600' : 'text-zinc-500'}`}>
                {d.status}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Full Source Code ZIP Download */}
      <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-[#111215] text-white flex items-center justify-center shrink-0">
              <FileArchive className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold">Export Full Website &amp; Companion Source (.zip)</h2>
              <p className="text-xs text-zinc-500">
                Download the complete latest frontend, Express backend, database schema, deployment config, and Android Kotlin source in one ZIP archive.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDownloadSourceZip}
            disabled={downloadingZip}
            className="w-full sm:w-auto justify-center h-10 px-5 rounded-xl bg-[#111215] text-white text-xs font-semibold inline-flex items-center gap-2 hover:bg-zinc-800 disabled:opacity-60 shrink-0"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>{downloadingZip ? 'Packaging ZIP...' : 'Download Full Source (.zip)'}</span>
          </button>
        </div>
        {zipMsg && <p className="text-xs text-zinc-600">{zipMsg}</p>}
      </div>
    </div>
  );
};
