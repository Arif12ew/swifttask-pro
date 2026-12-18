import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Code2,
  Download,
  History,
  Layers,
  Mic,
  Play,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  Square,
  Upload,
} from 'lucide-react';
import type { TrainingWorkflowRecord, WorkflowStep } from '../../packages/shared-types/index.ts';
import { apiRequest } from '../lib/api';

interface AppAdapter {
  id: string;
  app_name: string;
  package_name: string;
  platform: string;
  schema_version: string;
  compatibility_status: string;
  capabilities_json: string;
}

interface UniversalRule {
  id: string;
  action_concept: string;
  description: string;
  default_timeout_ms: number;
}

export const TrainingCenterView: React.FC<{ initialTab?: 'live' | 'library' | 'adapters' }> = ({
  initialTab = 'live',
}) => {
  const [activeTab, setActiveTab] = useState<'live' | 'library' | 'edit' | 'upload' | 'adapters'>(initialTab);
  const [workflows, setWorkflows] = useState<
    Array<TrainingWorkflowRecord & { versions?: Array<{ id: string; version_number: number; changelog: string; created_at: string }> }>
  >([]);
  const [adapters, setAdapters] = useState<AppAdapter[]>([]);
  const [rules, setRules] = useState<UniversalRule[]>([]);

  // Live training state
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  const [sessionName, setSessionName] = useState('YouTube Profile Check Workflow');
  const [targetApp, setTargetApp] = useState('YouTube');
  const [targetPlatform, setTargetPlatform] = useState('youtube');
  const [spokenNote, setSpokenNote] = useState('');
  const [screenState, setScreenState] = useState('home_feed');
  const [actionType, setActionType] = useState('navigation');
  const [selector, setSelector] = useState('accessibility:search_bar');
  const [recordedEvents, setRecordedEvents] = useState<Array<{ seq: number; spoken_instruction: string | null; screen_state: string; action_type: string }>>([]);
  const [listening, setListening] = useState(false);

  // Workflow Editor state
  const [editingWf, setEditingWf] = useState<TrainingWorkflowRecord | null>(null);
  const [editName, setEditName] = useState('');
  const [editSteps, setEditSteps] = useState<WorkflowStep[]>([]);
  const [jsonEditorText, setJsonEditorText] = useState('');
  const [showJsonEditor, setShowJsonEditor] = useState(false);
  const [importJsonText, setImportJsonText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [wfRes, adRes, ruRes] = await Promise.all([
        apiRequest<{ workflows: typeof workflows }>('/api/workflows'),
        apiRequest<{ adapters: AppAdapter[] }>('/api/adapters'),
        apiRequest<{ rules: UniversalRule[] }>('/api/universal-rules'),
      ]);
      setWorkflows(wfRes.workflows);
      setAdapters(adRes.adapters);
      setRules(ruRes.rules);
      if (!editingWf && wfRes.workflows[0]) {
        selectForEdit(wfRes.workflows[0]);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to load training workspace');
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const selectForEdit = (wf: TrainingWorkflowRecord) => {
    setEditingWf(wf);
    setEditName(wf.name);
    const steps = wf.steps || [];
    setEditSteps(steps);
    setJsonEditorText(
      JSON.stringify(
        {
          schema_version: '1.0.0',
          name: wf.name,
          target_app: wf.target_app,
          target_platform: wf.target_platform,
          adapter_id: wf.adapter_id,
          required_permissions: wf.required_permissions,
          steps,
        },
        null,
        2
      )
    );
  };

  const handleStartLiveTraining = async () => {
    setNotice(null);
    try {
      const res = await apiRequest<{ session: { id: string } }>('/api/training/sessions', {
        method: 'POST',
        body: JSON.stringify({
          name: sessionName,
          target_app: targetApp,
          target_platform: targetPlatform,
        }),
      });
      setLiveSessionId(res.session.id);
      setRecordedEvents([]);
      setNotice('Live training started. Record voice instructions and screen actions below.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not start training');
    }
  };

  const handleVoiceMic = () => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

    if (!SpeechRec) {
      setNotice('Browser speech recognition is unavailable here; type your voice instruction directly below.');
      return;
    }

    const rec = new (SpeechRec as new () => {
      lang: string;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
    })();
    rec.lang = 'en-US';
    setListening(true);
    rec.onresult = (e) => {
      const transcript = e.results[0]?.[0]?.transcript || '';
      setSpokenNote(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  };

  const handleRecordEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveSessionId) return;
    try {
      const res = await apiRequest<{ event: { seq: number; spoken_instruction: string | null; screen_state: string; action_type: string } }>(
        `/api/training/sessions/${liveSessionId}/events`,
        {
          method: 'POST',
          body: JSON.stringify({
            spoken_instruction: spokenNote || null,
            screen_state: screenState,
            action_type: actionType,
            element_selector: selector,
            resulting_state: `${screenState}_completed`,
          }),
        }
      );
      setRecordedEvents((prev) => [...prev, res.event]);
      setSpokenNote('');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to log training event');
    }
  };

  const handleCompileDraft = async () => {
    if (!liveSessionId) return;
    try {
      const res = await apiRequest<{ workflowId: string; status: string }>(`/api/training/sessions/${liveSessionId}/compile`, {
        method: 'POST',
      });
      setLiveSessionId(null);
      await loadAll();
      setActiveTab('library');
      setNotice(`Compiled Draft Workflow (${res.workflowId}). Review and approve in Training Library before activation.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Compilation failed');
    }
  };

  const handleSaveEdit = async () => {
    if (!editingWf) return;
    setNotice(null);
    try {
      let payload: { name: string; steps: WorkflowStep[] };
      if (showJsonEditor) {
        const parsed = JSON.parse(jsonEditorText);
        payload = { name: parsed.name || editName, steps: parsed.steps };
      } else {
        payload = { name: editName, steps: editSteps };
      }
      await apiRequest(`/api/workflows/${editingWf.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...payload,
          changelog: 'Updated from Training Editor',
        }),
      });
      await loadAll();
      setNotice('Saved new workflow version as Draft (pending review).');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Validation failed while saving workflow');
    }
  };

  const handleWorkflowStatus = async (id: string, action: 'approve' | 'activate' | 'disable' | 'archive') => {
    try {
      await apiRequest(`/api/workflows/${id}/status`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      await loadAll();
      setNotice(`Workflow status updated (${action}).`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Status transition blocked');
    }
  };

  const handleTestWorkflow = async (id: string) => {
    try {
      const res = await apiRequest<{ passed: boolean; blockedActions: string[]; adapterCompatibility: { warnings: string[] } }>(
        `/api/workflows/${id}/test`,
        { method: 'POST' }
      );
      if (res.passed) {
        setNotice('Training test passed: Adapter compatible and required permissions allowed/confirmable.');
      } else {
        setNotice(
          `Test warning: ${res.adapterCompatibility.warnings.join('; ')} ${
            res.blockedActions.length ? `Blocked permissions: ${res.blockedActions.join(', ')}` : ''
          }`
        );
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Test failed');
    }
  };

  const handleExportWorkflow = async (id: string, name: string) => {
    try {
      const pkg = await apiRequest<Record<string, unknown>>(`/api/workflows/${id}/export`);
      const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.workflow.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Export failed');
    }
  };

  const handleImportPackage = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const parsed = JSON.parse(importJsonText);
      const res = await apiRequest<{ workflowId: string }>('/api/workflows/import', {
        method: 'POST',
        body: JSON.stringify(parsed),
      });
      setImportJsonText('');
      await loadAll();
      setActiveTab('library');
      setNotice(`Imported workflow package (${res.workflowId}) as Draft.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Import validation failed');
    }
  };

  const handleRestoreVersion = async (wfId: string, versionNumber: number) => {
    try {
      await apiRequest(`/api/workflows/${wfId}/restore`, {
        method: 'POST',
        body: JSON.stringify({ version_number: versionNumber }),
      });
      await loadAll();
      setNotice(`Restored workflow from v${versionNumber}.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Restore failed');
    }
  };

  return (
    <div className="space-y-5">
      {/* Dark Training Header + Section Tabs (Matches Reference Image 1 & 2) */}
      <div className="rounded-3xl bg-[#121317] text-white border border-white/10 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold">Training Center</h1>
            <p className="text-xs text-zinc-400">
              Universal live screen & voice training · Structured workflows · App adapters
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5 bg-[#0A0A0C] p-1 rounded-xl border border-white/10 max-w-full">
            {(
              [
                ['live', 'Live Training'],
                ['library', 'Training Library'],
                ['edit', 'Workflow Editor'],
                ['upload', 'Upload / Download'],
                ['adapters', 'App Adapters'],
              ] as const
            ).map(([tab, label]) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  activeTab === tab ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {notice && (
          <div className="rounded-xl bg-white/[0.06] border border-white/15 px-4 py-2.5 text-xs text-zinc-200 flex items-center justify-between">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} className="text-zinc-400 hover:text-white">
              Dismiss
            </button>
          </div>
        )}

        {/* LIVE TRAINING TAB (Matches Mobile Voice Ring + Desktop Timeline) */}
        {activeTab === 'live' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-2">
            <div className="lg:col-span-5 rounded-2xl bg-[#0A0A0C] border border-white/10 p-6 flex flex-col items-center text-center justify-center space-y-5">
              <button
                type="button"
                onClick={liveSessionId ? handleVoiceMic : handleStartLiveTraining}
                className={`w-28 h-28 rounded-full border-2 flex items-center justify-center transition-all ${
                  listening
                    ? 'border-white bg-white/15 scale-105'
                    : liveSessionId
                    ? 'border-emerald-400/60 bg-white/5 hover:bg-white/10'
                    : 'border-white/25 bg-white/5 hover:bg-white/10'
                }`}
              >
                <Mic className="w-9 h-9 text-white" />
              </button>
              <div>
                <h2 className="text-base font-semibold text-white">
                  {liveSessionId ? (listening ? 'Listening...' : 'Tap Mic to Speak Instruction') : 'Tap to Start Live Training'}
                </h2>
                <p className="text-xs text-zinc-400 mt-1 max-w-xs">
                  Correlates spoken instructions, screen state, user action, and resulting state into a reviewable Draft Workflow.
                </p>
              </div>

              <div className="w-full space-y-2.5 text-left">
                <input
                  type="text"
                  value={sessionName}
                  onChange={(e) => setSessionName(e.target.value)}
                  disabled={Boolean(liveSessionId)}
                  placeholder="Workflow name"
                  className="w-full h-10 px-3 rounded-xl bg-[#14161B] border border-white/10 text-xs text-white"
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <select
                    value={targetApp}
                    disabled={Boolean(liveSessionId)}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTargetApp(val);
                      setTargetPlatform(val.toLowerCase() === 'chrome' ? 'web' : val.toLowerCase());
                    }}
                    className="h-10 px-3 rounded-xl bg-[#14161B] border border-white/10 text-xs text-white min-w-0"
                  >
                    <option value="YouTube">YouTube</option>
                    <option value="Instagram">Instagram</option>
                    <option value="Chrome">Chrome</option>
                    <option value="Test Workspace Web">Test Workspace Web</option>
                  </select>
                  {!liveSessionId ? (
                    <button
                      type="button"
                      onClick={handleStartLiveTraining}
                      className="h-10 rounded-xl bg-white text-black text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Start Session
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleCompileDraft}
                      className="h-10 rounded-xl bg-emerald-500 text-black text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                    >
                      <Square className="w-3.5 h-3.5" />
                      Finish & Compile
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="lg:col-span-7 rounded-2xl bg-[#0A0A0C] border border-white/10 p-5 space-y-4">
              <h3 className="text-sm font-semibold text-white">Structured Event Capture</h3>
              <form onSubmit={handleRecordEvent} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={spokenNote}
                  onChange={(e) => setSpokenNote(e.target.value)}
                  placeholder="Spoken instruction (e.g. Search for channel)"
                  className="sm:col-span-2 h-10 px-3 rounded-xl bg-[#14161B] border border-white/10 text-xs text-white"
                />
                <select
                  value={actionType}
                  onChange={(e) => setActionType(e.target.value)}
                  className="h-10 px-3 rounded-xl bg-[#14161B] border border-white/10 text-xs text-white"
                >
                  <option value="navigation">Navigation</option>
                  <option value="search">Search</option>
                  <option value="scroll">Scroll</option>
                  <option value="text_entry">Text Entry</option>
                  <option value="element_recognition">Element Recognition</option>
                  <option value="completion_verification">Completion Verification</option>
                </select>
                <input
                  type="text"
                  value={screenState}
                  onChange={(e) => setScreenState(e.target.value)}
                  placeholder="Current screen state"
                  className="h-10 px-3 rounded-xl bg-[#14161B] border border-white/10 text-xs text-white"
                />
                <input
                  type="text"
                  value={selector}
                  onChange={(e) => setSelector(e.target.value)}
                  placeholder="Accessibility node or CSS selector"
                  className="sm:col-span-2 h-10 px-3 rounded-xl bg-[#14161B] border border-white/10 text-xs font-mono text-white"
                />
                <button
                  type="submit"
                  disabled={!liveSessionId}
                  className="sm:col-span-2 h-10 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Append Observed Step to Timeline
                </button>
              </form>

              <div className="space-y-2 max-h-56 overflow-y-auto">
                {recordedEvents.map((ev) => (
                  <div
                    key={ev.seq}
                    className="rounded-xl bg-[#14161B] border border-white/10 px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0 break-words">
                      <span className="font-mono text-zinc-400">#{ev.seq}</span> ·{' '}
                      <span className="font-semibold text-white">{ev.action_type}</span>{' '}
                      {ev.spoken_instruction && <span className="text-zinc-300">— "{ev.spoken_instruction}"</span>}
                    </div>
                    <span className="font-mono text-[11px] text-zinc-400 shrink-0">{ev.screen_state}</span>
                  </div>
                ))}
                {recordedEvents.length === 0 && (
                  <p className="text-xs text-zinc-500 text-center py-6">
                    Start a Live Training session and append voice/screen steps to build a structured timeline.
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TRAINING LIBRARY TAB */}
        {activeTab === 'library' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
            {workflows.map((wf) => (
              <div key={wf.id} className="rounded-2xl bg-[#0A0A0C] border border-white/10 p-5 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-white">{wf.name}</h3>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      {wf.target_app} · v{wf.current_version} · {wf.action_count} steps
                    </p>
                  </div>
                  <span
                    className={`text-xs font-semibold capitalize ${
                      wf.status === 'active' || wf.status === 'approved'
                        ? 'text-emerald-400'
                        : wf.status === 'draft'
                        ? 'text-amber-400'
                        : 'text-zinc-400'
                    }`}
                  >
                    {wf.status}
                  </span>
                </div>

                <div className="text-[11px] text-zinc-400">
                  Required permissions: {wf.required_permissions.join(', ') || 'none'}
                </div>

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      selectForEdit(wf);
                      setActiveTab('edit');
                    }}
                    className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTestWorkflow(wf.id)}
                    className="px-3 py-1.5 rounded-lg border border-white/15 text-xs font-semibold text-zinc-200 hover:bg-white/10"
                  >
                    Test
                  </button>
                  {wf.status === 'draft' && (
                    <button
                      type="button"
                      onClick={() => handleWorkflowStatus(wf.id, 'approve')}
                      className="px-3 py-1.5 rounded-lg bg-white text-black text-xs font-semibold"
                    >
                      Approve
                    </button>
                  )}
                  {wf.status === 'approved' && (
                    <button
                      type="button"
                      onClick={() => handleWorkflowStatus(wf.id, 'activate')}
                      className="px-3 py-1.5 rounded-lg bg-emerald-500 text-black text-xs font-semibold"
                    >
                      Activate
                    </button>
                  )}
                  {wf.status === 'active' && (
                    <button
                      type="button"
                      onClick={() => handleWorkflowStatus(wf.id, 'disable')}
                      className="px-3 py-1.5 rounded-lg border border-amber-400/40 text-amber-300 text-xs font-semibold"
                    >
                      Disable
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleExportWorkflow(wf.id, wf.name)}
                    className="px-3 py-1.5 rounded-lg border border-white/15 text-xs font-semibold text-zinc-300 inline-flex items-center gap-1"
                  >
                    <Download className="w-3 h-3" />
                    Export
                  </button>
                </div>

                {wf.versions && wf.versions.length > 1 && (
                  <div className="pt-2 border-t border-white/10 space-y-1">
                    <p className="text-[11px] font-semibold text-zinc-400 flex items-center gap-1">
                      <History className="w-3 h-3" /> Version History
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {wf.versions.slice(0, 4).map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => handleRestoreVersion(wf.id, v.version_number)}
                          className="text-[11px] px-2 py-0.5 rounded bg-white/5 hover:bg-white/15 text-zinc-300 inline-flex items-center gap-1"
                        >
                          <RotateCcw className="w-2.5 h-2.5" /> v{v.version_number}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* VISUAL & JSON WORKFLOW EDITOR TAB */}
        {activeTab === 'edit' && (
          <div className="space-y-4 pt-2">
            {editingWf ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 min-w-0 w-full sm:w-auto">
                    <select
                      value={editingWf.id}
                      onChange={(e) => {
                        const found = workflows.find((w) => w.id === e.target.value);
                        if (found) selectForEdit(found);
                      }}
                      className="h-9 px-3 rounded-xl bg-[#0A0A0C] border border-white/15 text-xs text-white max-w-full min-w-0 flex-1 sm:flex-none"
                    >
                      {workflows.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name} (v{w.current_version})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setShowJsonEditor((v) => !v)}
                      className="h-9 px-3 rounded-xl border border-white/15 text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5 shrink-0"
                    >
                      <Code2 className="w-3.5 h-3.5" />
                      {showJsonEditor ? 'Visual Editor' : 'Advanced JSON Editor'}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={handleSaveEdit}
                    className="h-9 px-4 rounded-xl bg-white text-black text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Save New Version
                  </button>
                </div>

                {showJsonEditor ? (
                  <textarea
                    value={jsonEditorText}
                    onChange={(e) => setJsonEditorText(e.target.value)}
                    rows={14}
                    className="w-full p-4 rounded-2xl bg-[#0A0A0C] border border-white/15 font-mono text-xs text-zinc-200 focus:outline-none"
                  />
                ) : (
                  <div className="space-y-3">
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="w-full h-10 px-3 rounded-xl bg-[#0A0A0C] border border-white/15 text-xs text-white"
                    />
                    <div className="space-y-2.5">
                      {editSteps.map((step, idx) => (
                        <div
                          key={idx}
                          className="rounded-xl bg-[#0A0A0C] border border-white/10 p-3.5 grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs"
                        >
                          <div className="font-mono text-zinc-400 flex items-center">Step #{step.step_order}</div>
                          <select
                            value={step.universal_action}
                            onChange={(e) => {
                              const next = [...editSteps];
                              next[idx] = { ...step, universal_action: e.target.value };
                              setEditSteps(next);
                            }}
                            className="h-9 px-2.5 rounded-lg bg-[#14161B] border border-white/10 text-white"
                          >
                            {rules.map((r) => (
                              <option key={r.id} value={r.action_concept}>
                                {r.action_concept}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            value={step.target_selector}
                            onChange={(e) => {
                              const next = [...editSteps];
                              next[idx] = { ...step, target_selector: e.target.value };
                              setEditSteps(next);
                            }}
                            className="h-9 px-2.5 rounded-lg bg-[#14161B] border border-white/10 font-mono text-white"
                          />
                          <select
                            value={step.error_policy}
                            onChange={(e) => {
                              const next = [...editSteps];
                              next[idx] = {
                                ...step,
                                error_policy: e.target.value as WorkflowStep['error_policy'],
                              };
                              setEditSteps(next);
                            }}
                            className="h-9 px-2.5 rounded-lg bg-[#14161B] border border-white/10 text-white"
                          >
                            <option value="stop_and_notify">Stop & Notify</option>
                            <option value="retry">Retry</option>
                            <option value="skip">Skip</option>
                          </select>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <p className="text-xs text-zinc-400 py-8 text-center">Select a workflow from Training Library to edit.</p>
            )}
          </div>
        )}

        {/* UPLOAD / DOWNLOAD WORKFLOW PACKAGE TAB */}
        {activeTab === 'upload' && (
          <form onSubmit={handleImportPackage} className="space-y-4 pt-2">
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <ShieldAlert className="w-4 h-4 text-amber-400" />
              <span>
                Imports are validated against Workflow Package Schema v1.0.0 and adapter compatibility. Arbitrary JS is rejected.
              </span>
            </div>
            <textarea
              value={importJsonText}
              onChange={(e) => setImportJsonText(e.target.value)}
              rows={10}
              placeholder='Paste exported workflow JSON package ({"schema_version": "1.0.0", ...})'
              className="w-full p-4 rounded-2xl bg-[#0A0A0C] border border-white/15 font-mono text-xs text-zinc-200"
            />
            <button
              type="submit"
              className="h-10 px-5 rounded-xl bg-white text-black text-xs font-semibold inline-flex items-center gap-2"
            >
              <Upload className="w-4 h-4" />
              Validate & Import as Draft
            </button>
          </form>
        )}

        {/* APP ADAPTERS & UNIVERSAL RULES TAB */}
        {activeTab === 'adapters' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2">
            <div className="space-y-2.5">
              <h3 className="text-xs font-bold text-zinc-400 uppercase tracking-wider">Registered App Adapters</h3>
              {adapters.map((a) => (
                <div key={a.id} className="rounded-xl bg-[#0A0A0C] border border-white/10 p-4 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-white">{a.app_name}</span>
                    <span className="text-emerald-400 font-semibold capitalize inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> {a.compatibility_status}
                    </span>
                  </div>
                  <p className="font-mono text-zinc-400">
                    {a.package_name} · v{a.schema_version}
                  </p>
                </div>
              ))}
            </div>
            <div className="space-y-2.5">
              <h3 className="text-xs font-bold text-zinc-400 uppercase tracking-wider flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5" /> Universal Action Concepts
              </h3>
              <div className="rounded-xl bg-[#0A0A0C] border border-white/10 divide-y divide-white/10">
                {rules.map((r) => (
                  <div key={r.id} className="px-4 py-2.5 text-xs">
                    <span className="font-mono font-semibold text-white">{r.action_concept}</span>
                    <p className="text-zinc-400 mt-0.5">{r.description}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
