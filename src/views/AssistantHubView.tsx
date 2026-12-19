import React, { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Brain,
  CheckCircle2,
  Mic,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { FloatingAssistant } from '../components/FloatingAssistant';
import { apiRequest } from '../lib/api';
import { startBrowserSpeechRecognition, type VoiceLang } from '../lib/voiceUtils';

interface AssistantMemory {
  id: string;
  trigger_phrase: string;
  instruction_text: string;
  linked_workflow_id: string | null;
  source: string;
  usage_count: number;
  created_at: string;
  updated_at: string;
}

interface AiSettings {
  enabled: boolean;
  provider: string;
  model: string;
  training_only_isolation?: boolean;
  usage_requests: number;
  usage_tokens: number;
  last_test_status: string | null;
  last_test_at: string | null;
  server_env_key_enabled?: boolean;
  rawEnvKeyPresent?: boolean;
  poolKeysTotal?: number;
  poolKeysActive?: number;
  serverKeyConfigured: boolean;
}

export const AssistantHubView: React.FC<{ onNavigate: (section: string) => void }> = ({ onNavigate }) => {
  const [memories, setMemories] = useState<AssistantMemory[]>([]);
  const [workflowsCount, setWorkflowsCount] = useState(0);
  const [ai, setAi] = useState<AiSettings | null>(null);
  const [triggerPhrase, setTriggerPhrase] = useState('');
  const [instructionText, setInstructionText] = useState('');
  const [voiceLang, setVoiceLang] = useState<VoiceLang>('bn-BD');
  const [listening, setListening] = useState(false);
  const [savingMemory, setSavingMemory] = useState(false);
  const [testingAi, setTestingAi] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [memRes, aiRes] = await Promise.all([
        apiRequest<{ memories: AssistantMemory[]; workflowsCount: number }>('/api/assistant/memories'),
        apiRequest<{ settings: AiSettings }>('/api/settings/ai'),
      ]);
      setMemories(memRes.memories);
      setWorkflowsCount(memRes.workflowsCount);
      setAi(aiRes.settings);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to load assistant hub');
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleTeachRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!triggerPhrase.trim() || !instructionText.trim()) return;
    setSavingMemory(true);
    setNotice(null);
    try {
      await apiRequest('/api/assistant/memories', {
        method: 'POST',
        body: JSON.stringify({
          trigger_phrase: triggerPhrase.trim(),
          instruction_text: instructionText.trim(),
          source: 'manual',
        }),
      });
      setTriggerPhrase('');
      setInstructionText('');
      await loadAll();
      setNotice('Saved rule to Assistant Mind memory (works offline/without AI API key).');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not save rule');
    } finally {
      setSavingMemory(false);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    setNotice(null);
    try {
      await apiRequest(`/api/assistant/memories/${id}`, { method: 'DELETE' });
      await loadAll();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not delete rule');
    }
  };

  const handleVoiceDictateRule = () => {
    setListening(true);
    const stopFn = startBrowserSpeechRecognition(voiceLang, {
      onResult: (transcript) => {
        setInstructionText((prev) => (prev ? `${prev} ${transcript}` : transcript));
        if (!triggerPhrase.trim()) {
          setTriggerPhrase(transcript.split(/\s+/).slice(0, 4).join(' '));
        }
      },
      onError: (msg) => {
        setListening(false);
        setNotice(msg);
      },
      onEnd: () => setListening(false),
    });
    if (!stopFn) setListening(false);
  };

  const handleSaveAi = async (enabled: boolean, model: string, serverEnvKeyEnabled?: boolean) => {
    setNotice(null);
    try {
      const body: Record<string, unknown> = { enabled, model };
      if (serverEnvKeyEnabled !== undefined) {
        body.server_env_key_enabled = serverEnvKeyEnabled;
      }
      await apiRequest('/api/settings/ai', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      await loadAll();
      if (serverEnvKeyEnabled !== undefined) {
        setNotice(
          serverEnvKeyEnabled
            ? 'Built-in Server GEMINI_API_KEY turned ON.'
            : 'Built-in Server GEMINI_API_KEY turned OFF — it will not be called.'
        );
      } else {
        setNotice(enabled ? 'Server Gemini AI mode enabled.' : 'Switched to Zero-Key Local Assistant Mind mode.');
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to update AI settings');
    }
  };

  const handleTestAi = async () => {
    setTestingAi(true);
    setNotice(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>('/api/settings/ai/test', { method: 'POST' });
      setNotice(res.message);
      await loadAll();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'AI connection test failed');
    } finally {
      setTestingAi(false);
    }
  };

  return (
    <div className="space-y-5 min-w-0">
      {/* Header Banner */}
      <div className="rounded-2xl bg-[#121317] text-white px-4 py-4 sm:px-5 border border-white/10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start sm:items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-white/10 flex items-center justify-center shrink-0">
            <Bot className="w-5 h-5 text-white" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-semibold">AI Assistant &amp; Mind Hub</h1>
            <p className="text-xs text-zinc-400">
              Voice chat &amp; persistent Mind Memory work 100% without AI API Keys · Optional Server Gemini AI when you need open-ended reasoning
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs font-mono shrink-0">
          <span className="px-3 py-1.5 rounded-xl bg-white/10 text-zinc-200">
            {memories.length} Memories · {workflowsCount} Workflows
          </span>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl bg-[#14161B] border border-white/15 px-4 py-2.5 text-xs text-zinc-200 flex items-center justify-between gap-3">
          <span className="min-w-0 break-words">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-zinc-400 hover:text-white shrink-0">
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Live Bengali / English Voice & Chat Panel */}
        <div className="lg:col-span-5 min-w-0">
          <FloatingAssistant onNavigate={onNavigate} embeddedMode onMemorySaved={loadAll} />
        </div>

        {/* Right: Persistent Assistant Mind + Server AI Engine Control */}
        <div className="lg:col-span-7 space-y-5 min-w-0">
          {/* Assistant Mind (Zero API Key Persistent Memory) */}
          <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-[#111215] text-white flex items-center justify-center shrink-0">
                  <Brain className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-bold">Assistant Mind (Zero-API-Key Memory)</h2>
                  <p className="text-xs text-zinc-500">
                    Voice training sessions and spoken rules are saved here permanently for instant recall.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1 bg-zinc-100 p-1 rounded-full text-[11px] font-semibold shrink-0">
                <button
                  type="button"
                  onClick={() => setVoiceLang('bn-BD')}
                  className={`px-2.5 py-1 rounded-full ${voiceLang === 'bn-BD' ? 'bg-[#111215] text-white' : 'text-zinc-600'}`}
                >
                  বাংলা
                </button>
                <button
                  type="button"
                  onClick={() => setVoiceLang('en-US')}
                  className={`px-2.5 py-1 rounded-full ${voiceLang === 'en-US' ? 'bg-[#111215] text-white' : 'text-zinc-600'}`}
                >
                  English
                </button>
              </div>
            </div>

            <form onSubmit={handleTeachRule} className="space-y-2.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  required
                  value={triggerPhrase}
                  onChange={(e) => setTriggerPhrase(e.target.value)}
                  placeholder="Trigger (e.g. YouTube follow)"
                  className="h-10 px-3 rounded-xl border border-zinc-200 bg-zinc-50 min-w-0"
                />
                <div className="sm:col-span-2 flex gap-2 min-w-0">
                  <input
                    type="text"
                    required
                    value={instructionText}
                    onChange={(e) => setInstructionText(e.target.value)}
                    placeholder="What assistant should remember & do (English or Bengali)"
                    className="flex-1 min-w-0 h-10 px-3 rounded-xl border border-zinc-200 bg-zinc-50"
                  />
                  <button
                    type="button"
                    onClick={handleVoiceDictateRule}
                    title="Dictate rule by voice"
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                      listening
                        ? 'bg-red-600 text-white border-red-600'
                        : 'bg-zinc-100 text-[#111215] border-zinc-200 hover:bg-zinc-200'
                    }`}
                  >
                    <Mic className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <button
                type="submit"
                disabled={savingMemory}
                className="h-9 px-4 rounded-xl bg-[#111215] text-white font-semibold inline-flex items-center gap-1.5 hover:bg-zinc-800 disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{savingMemory ? 'Saving...' : 'Save Rule to Assistant Mind'}</span>
              </button>
            </form>

            <div className="divide-y divide-zinc-100 border border-zinc-200 rounded-2xl max-h-60 overflow-y-auto text-xs">
              {memories.map((m) => (
                <div key={m.id} className="px-4 py-3 flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-[#111215] break-words">{m.trigger_phrase}</span>
                      <span className="px-2 py-0.5 rounded bg-zinc-100 text-zinc-600 text-[10px] font-mono">
                        {m.source} · used {m.usage_count}x
                      </span>
                    </div>
                    <p className="text-zinc-600 break-words">{m.instruction_text}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteMemory(m.id)}
                    aria-label={`Delete memory ${m.trigger_phrase}`}
                    className="p-1.5 rounded-lg text-zinc-400 hover:text-red-600 hover:bg-red-50 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {memories.length === 0 && (
                <div className="p-6 text-center text-zinc-500">
                  No rules in Assistant Mind yet. Teach a rule above, say "মনে রাখো: ..." in chat, or compile a Live Voice Training session.
                </div>
              )}
            </div>
          </div>

          {/* Server AI Engine Section (No raw API key input in browser UI per security policy) */}
          <div className="rounded-3xl bg-white text-[#111215] border border-zinc-200 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-[#111215] text-white flex items-center justify-center shrink-0">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-bold">Optional Training-Only Gemini AI Engine</h2>
                  <p className="text-xs text-zinc-500">
                    Used ONLY inside Live Training &amp; Manual Voice Q&amp;A. Zero access to automation, providers, or tasks — can never block your workflows.
                  </p>
                </div>
              </div>
              {ai && (
                <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold shrink-0">
                  <input
                    type="checkbox"
                    checked={ai.enabled}
                    onChange={(e) => handleSaveAi(e.target.checked, ai.model)}
                    className="w-4 h-4 accent-[#111215]"
                  />
                  <span>{ai.enabled ? 'Training AI Active' : 'Local Mind Only'}</span>
                </label>
              )}
            </div>

            {ai && (
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-zinc-50 border border-zinc-200">
                  <p className="text-zinc-500 mb-1">Gemini Model</p>
                  <select
                    value={ai.model}
                    onChange={(e) => handleSaveAi(ai.enabled, e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg bg-white border border-zinc-200 font-semibold"
                  >
                    <option value="gemini-3.5-flash-lite">Gemini 3.5 Flash-Lite (Fastest)</option>
                    <option value="gemini-helium">Gemini Helium (Fast Flash)</option>
                    <option value="gemini-4-hydrogen">Gemini 4 Hydrogen (Deeper)</option>
                  </select>
                </div>

                <div className="p-3 rounded-xl bg-zinc-50 border border-zinc-200 flex flex-col justify-between gap-2">
                  <div>
                    <p className="text-zinc-500">Built-in Gemini Key</p>
                    <p
                      className={`font-semibold mt-1 inline-flex items-center gap-1 ${
                        ai.rawEnvKeyPresent && ai.server_env_key_enabled !== false
                          ? 'text-emerald-700'
                          : ai.server_env_key_enabled === false
                            ? 'text-zinc-500'
                            : 'text-amber-700'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {ai.server_env_key_enabled === false
                          ? 'Turned OFF'
                          : ai.rawEnvKeyPresent
                            ? 'ON (Active)'
                            : (ai.poolKeysActive || 0) > 0
                              ? `${ai.poolKeysActive} Pool Active`
                              : 'Not Set'}
                      </span>
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={ai.server_env_key_enabled !== false}
                    aria-label="Toggle built-in server Gemini API key"
                    onClick={() => handleSaveAi(ai.enabled, ai.model, ai.server_env_key_enabled === false)}
                    className="inline-flex items-center gap-1.5 w-fit"
                  >
                    <span
                      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                        ai.server_env_key_enabled !== false ? 'bg-emerald-600' : 'bg-zinc-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                          ai.server_env_key_enabled !== false ? 'translate-x-[18px]' : 'translate-x-0.5'
                        }`}
                      />
                    </span>
                    <span className="text-[10px] font-bold uppercase text-zinc-600">
                      {ai.server_env_key_enabled !== false ? 'ON' : 'OFF'}
                    </span>
                  </button>
                </div>

                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                  <p className="text-emerald-800">Automation Isolation</p>
                  <p className="font-semibold text-emerald-700 mt-1.5">
                    {ai.training_only_isolation !== false ? 'Training-Only (Zero Automation Access)' : 'Isolated'}
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-zinc-50 border border-zinc-200">
                  <p className="text-zinc-500">AI Requests</p>
                  <p className="font-mono font-semibold mt-1.5 tabular-nums">
                    {ai.usage_requests} requests · {ai.usage_tokens} tokens
                  </p>
                </div>
              </div>
            )}

            <div className="rounded-2xl bg-zinc-50 border border-zinc-200 p-3.5 text-xs text-zinc-700 flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <div className="min-w-0 space-y-1">
                <p className="font-semibold text-[#111215]">Strict Isolation Guarantee &amp; Key Location:</p>
                <p>
                  This AI engine is strictly sandboxed to Training &amp; Q&amp;A — even if disabled or offline, your automated tasks, Task Providers, and Account Workspaces run uninterrupted. Attach{' '}
                  <span className="font-mono font-semibold">GEMINI_API_KEY</span> in{' '}
                  <strong>AI Studio Settings &gt; Secrets</strong> or <strong>Render Environment Variables</strong>, then tap Test Connection below.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleTestAi}
                disabled={testingAi}
                className="h-9 px-4 rounded-xl bg-[#111215] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${testingAi ? 'animate-spin' : ''}`} />
                <span>{testingAi ? 'Testing...' : 'Test Server AI Connection'}</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('ai-keys')}
                className="h-9 px-4 rounded-xl border border-zinc-200 text-[#111215] text-xs font-semibold hover:bg-zinc-50"
              >
                Manage AI Keys &amp; Credits (500+)
              </button>
              <button
                type="button"
                onClick={() => onNavigate('training')}
                className="h-9 px-4 rounded-xl border border-zinc-200 text-[#111215] text-xs font-semibold hover:bg-zinc-50"
              >
                Open Live Voice &amp; Screen Training
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
