import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Code2,
  Download,
  Eye,
  HelpCircle,
  History,
  Layers,
  Mic,
  Monitor,
  Play,
  Plus,
  RotateCcw,
  Save,
  ShieldAlert,
  Square,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AccountRecord,
  BrowserContextSnapshot,
  TrainingWorkflowRecord,
  WorkflowStep,
} from '../../packages/shared-types/index.ts';
import { apiRequest } from '../lib/api';
import { usePlatformWebSocket } from '../lib/useWebSocket';
import {
  parseSpokenInstructionToStep,
  primeSpeechSynthesis,
  speakText,
  startBrowserSpeechRecognition,
  stopSpeaking,
  type VoiceLang,
} from '../lib/voiceUtils';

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

interface ScreenObservationEvent {
  deviceId?: string;
  packageName?: string;
  screen_state: string;
  action_type: string;
  element_selector?: string;
  timestamp_ms: number;
}

interface TrainingCenterViewProps {
  initialTab?: 'live' | 'library' | 'adapters';
  accounts?: AccountRecord[];
}

export const TrainingCenterView: React.FC<TrainingCenterViewProps> = ({
  initialTab = 'live',
  accounts = [],
}) => {
  const [activeTab, setActiveTab] = useState<'live' | 'library' | 'edit' | 'upload' | 'adapters'>(initialTab);
  const [workflows, setWorkflows] = useState<
    Array<
      TrainingWorkflowRecord & {
        versions?: Array<{ id: string; version_number: number; changelog: string; created_at: string }>;
      }
    >
  >([]);
  const [adapters, setAdapters] = useState<AppAdapter[]>([]);
  const [rules, setRules] = useState<UniversalRule[]>([]);

  // Live voice + zero-API-key screen observer state
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  const [sessionName, setSessionName] = useState('Phone Home to YouTube Workflow');
  const [targetApp, setTargetApp] = useState('Phone Home / All Apps');
  const [targetPlatform, setTargetPlatform] = useState('phone_screen');
  const [voiceLang, setVoiceLang] = useState<VoiceLang>('bn-BD');
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [spokenNote, setSpokenNote] = useState('');
  const [screenState, setScreenState] = useState('phone_home_screen');
  const [actionType, setActionType] = useState('navigation');
  const [selector, setSelector] = useState('accessibility:launcher_home');
  const [recordedEvents, setRecordedEvents] = useState<
    Array<{ seq: number; spoken_instruction: string | null; screen_state: string; action_type: string }>
  >([]);
  const [listening, setListening] = useState(false);

  // Two-Way Tutor Comprehension ("তুমি কি বুঝতে পেরেছ?")
  const [tutorQuestion, setTutorQuestion] = useState('');
  const [checkingUnderstanding, setCheckingUnderstanding] = useState(false);
  const [listeningTutor, setListeningTutor] = useState(false);
  const [voiceFeedback, setVoiceFeedback] = useState<string | null>(null);
  const [tutorVoiceFeedback, setTutorVoiceFeedback] = useState<string | null>(null);
  const stopVoiceRef = useRef<(() => void) | null>(null);
  const stopTutorVoiceRef = useRef<(() => void) | null>(null);
  const [tutorResult, setTutorResult] = useState<{
    understood: boolean;
    reply: string;
    followUpQuestions: string[];
    usedExternalAi: boolean;
    scope: 'training_only';
  } | null>(null);

  // Zero-API-key Live Screen Observer state (Web Account snapshot + Browser DisplayMedia + Android Accessibility stream)
  const [observeAccountId, setObserveAccountId] = useState<string>(accounts[0]?.id || '');
  const [observedSnapshot, setObservedSnapshot] = useState<BrowserContextSnapshot | null>(null);
  const [androidObservations, setAndroidObservations] = useState<ScreenObservationEvent[]>([]);
  const [screenStreamActive, setScreenStreamActive] = useState(false);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);

  // Workflow Editor state
  const [editingWf, setEditingWf] = useState<TrainingWorkflowRecord | null>(null);
  const [editName, setEditName] = useState('');
  const [editSteps, setEditSteps] = useState<WorkflowStep[]>([]);
  const [jsonEditorText, setJsonEditorText] = useState('');
  const [showJsonEditor, setShowJsonEditor] = useState(false);
  const [importJsonText, setImportJsonText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!observeAccountId && accounts[0]?.id) {
      setObserveAccountId(accounts[0].id);
    }
  }, [accounts, observeAccountId]);

  // Listen to live Android Accessibility screen events over WebSocket without any external AI key
  usePlatformWebSocket(true, (msg) => {
    if (msg.event === 'screen:observation' && msg.payload) {
      const obs = msg.payload as ScreenObservationEvent;
      setAndroidObservations((prev) => [obs, ...prev].slice(0, 8));
      setScreenState(obs.screen_state || 'android_screen');
      setActionType(obs.action_type || 'element_recognition');
      if (obs.element_selector) {
        setSelector(obs.element_selector);
      }
    } else if (msg.event === 'training:event' && msg.payload) {
      const data = msg.payload as {
        sessionId?: string;
        event?: { seq: number; spoken_instruction: string | null; screen_state: string; action_type: string };
      };
      if (data.sessionId && data.sessionId === liveSessionId && data.event) {
        setRecordedEvents((prev) =>
          prev.some((e) => e.seq === data.event!.seq) ? prev : [...prev, data.event!]
        );
      }
    }
  });

  useEffect(() => {
    return () => {
      if (screenStreamRef.current) {
        screenStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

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

  const ensureLiveSession = async (): Promise<string | null> => {
    if (liveSessionId) return liveSessionId;
    const res = await apiRequest<{ session: { id: string } }>('/api/training/sessions', {
      method: 'POST',
      body: JSON.stringify({
        name: sessionName || 'Phone Live Training',
        target_app: targetApp,
        target_platform: targetPlatform,
      }),
    });
    setLiveSessionId(res.session.id);
    setRecordedEvents([]);
    return res.session.id;
  };

  const handleStartLiveTraining = async () => {
    setNotice(null);
    setVoiceFeedback(null);
    primeSpeechSynthesis();
    try {
      await ensureLiveSession();
      setTutorResult(null);
      setNotice(
        'Live training started (Phone-Wide Screen + Zero-API-Key mode). Start from Phone Home or any app and speak in Bengali or English.'
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not start training');
    }
  };

  const handleVoiceMic = () => {
    if (listening) {
      stopVoiceRef.current?.();
      stopVoiceRef.current = null;
      setListening(false);
      return;
    }
    setNotice(null);
    primeSpeechSynthesis();
    setVoiceFeedback(voiceLang === 'bn-BD' ? 'শুনছি... এখন কথা বলুন।' : 'Listening... speak your instruction.');
    setListening(true);
    const stopFn = startBrowserSpeechRecognition(voiceLang, {
      onResult: async (transcript) => {
        setSpokenNote(transcript);
        const parsed = parseSpokenInstructionToStep(transcript);
        setActionType(parsed.actionType);
        setSelector(parsed.suggestedSelector);
        setVoiceFeedback(
          voiceLang === 'bn-BD'
            ? `শোনা গেছে: "${transcript}" -> ${parsed.actionType}`
            : `Heard: "${transcript}" -> ${parsed.actionType}`
        );

        // If the user asked a direct question into the main mic (e.g. "তুমি কি আমার কথা শুনতে পাচ্ছ?" / "বুঝতে পেরেছ?"), reply right away!
        const lowerT = transcript.toLowerCase();
        if (
          transcript.includes('?') ||
          transcript.includes('শুনতে পাচ্ছ') ||
          transcript.includes('বুঝতে পেরেছ') ||
          lowerT.includes('hear me') ||
          lowerT.includes('understand')
        ) {
          await handleVerifyUnderstanding(transcript);
        }
      },
      onError: (msg) => {
        setListening(false);
        stopVoiceRef.current = null;
        setVoiceFeedback(msg);
        setNotice(msg);
      },
      onEnd: () => {
        setListening(false);
        stopVoiceRef.current = null;
      },
    });
    stopVoiceRef.current = stopFn;
    if (!stopFn) {
      setListening(false);
    }
  };

  const handleVerifyUnderstanding = async (customQuestion?: string) => {
    primeSpeechSynthesis();
    setCheckingUnderstanding(true);
    setNotice(null);
    setTutorVoiceFeedback(null);
    try {
      const sid = await ensureLiveSession();
      if (!sid) return;
      const q = (customQuestion ?? tutorQuestion).trim();
      const res = await apiRequest<{
        understood: boolean;
        reply: string;
        followUpQuestions: string[];
        usedExternalAi: boolean;
        scope: 'training_only';
      }>(`/api/training/sessions/${sid}/verify-understanding`, {
        method: 'POST',
        body: JSON.stringify({
          question: q || undefined,
          screen_context: `${targetApp} / ${screenState}`,
          preferred_lang: voiceLang,
        }),
      });
      setTutorResult(res);
      if (autoSpeak) {
        speakText(res.reply, voiceLang);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to check assistant understanding';
      setTutorVoiceFeedback(msg);
      setNotice(msg);
    } finally {
      setCheckingUnderstanding(false);
    }
  };

  const handleTutorVoiceAsk = () => {
    if (listeningTutor) {
      stopTutorVoiceRef.current?.();
      stopTutorVoiceRef.current = null;
      setListeningTutor(false);
      return;
    }
    primeSpeechSynthesis();
    setTutorVoiceFeedback(voiceLang === 'bn-BD' ? 'শুনছি... আপনার প্রশ্ন বলুন।' : 'Listening... speak your question.');
    setListeningTutor(true);
    const stopFn = startBrowserSpeechRecognition(voiceLang, {
      onResult: (transcript) => {
        setTutorQuestion(transcript);
        setTutorVoiceFeedback(voiceLang === 'bn-BD' ? `শোনা গেছে: "${transcript}"` : `Heard: "${transcript}"`);
        handleVerifyUnderstanding(transcript);
      },
      onError: (msg) => {
        setListeningTutor(false);
        stopTutorVoiceRef.current = null;
        setTutorVoiceFeedback(msg);
      },
      onEnd: () => {
        setListeningTutor(false);
        stopTutorVoiceRef.current = null;
      },
    });
    stopTutorVoiceRef.current = stopFn;
    if (!stopFn) setListeningTutor(false);
  };

  const handleCaptureAccountScreen = async () => {
    if (!observeAccountId) {
      setNotice('Add or select an account first to observe its isolated workspace screen state.');
      return;
    }
    setNotice(null);
    try {
      const res = await apiRequest<{ snapshot: BrowserContextSnapshot }>(`/api/browser/${observeAccountId}`);
      setObservedSnapshot(res.snapshot);
      const urlSlug = res.snapshot.current_url.replace(/^https?:\/\//, '').slice(0, 60);
      setScreenState(`${res.snapshot.page_title} (${urlSlug})`);
      setSelector(`url:${res.snapshot.current_url}`);
      setNotice(`Observed Account screen: ${res.snapshot.page_title} [${res.snapshot.worker_status}]`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to capture account screen state');
    }
  };

  const handleToggleScreenShare = async () => {
    if (screenStreamActive) {
      screenStreamRef.current?.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
      if (screenVideoRef.current) screenVideoRef.current.srcObject = null;
      setScreenStreamActive(false);
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      setNotice(
        'Browser screen sharing is unavailable on this device. Use Account Screen Capture above or the Android Companion APK Accessibility Service.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      screenStreamRef.current = stream;
      setScreenStreamActive(true);
      setScreenState('live_browser_screen_share');
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        setScreenStreamActive(false);
        screenStreamRef.current = null;
      });
      setTimeout(() => {
        if (screenVideoRef.current) {
          screenVideoRef.current.srcObject = stream;
        }
      }, 60);
      setNotice('Local Live Screen Observer active (runs 100% in browser without any AI API key).');
    } catch {
      setNotice('Screen share permission cancelled.');
    }
  };

  const handleRecordEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveSessionId) return;
    try {
      const res = await apiRequest<{
        event: { seq: number; spoken_instruction: string | null; screen_state: string; action_type: string };
      }>(`/api/training/sessions/${liveSessionId}/events`, {
        method: 'POST',
        body: JSON.stringify({
          spoken_instruction: spokenNote || null,
          screen_state: screenState,
          action_type: actionType,
          element_selector: selector,
          resulting_state: `${screenState}_completed`,
        }),
      });
      setRecordedEvents((prev) => [...prev, res.event]);
      setSpokenNote('');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to log training event');
    }
  };

  const handleCompileDraft = async () => {
    if (!liveSessionId) return;
    try {
      const res = await apiRequest<{ workflowId: string; status: string }>(
        `/api/training/sessions/${liveSessionId}/compile`,
        {
          method: 'POST',
        }
      );
      setLiveSessionId(null);
      await loadAll();
      setActiveTab('library');
      setNotice(
        `Compiled Draft Workflow (${res.workflowId}) & saved spoken instructions into Assistant Mind memory. Review & approve in Training Library.`
      );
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
      const res = await apiRequest<{
        passed: boolean;
        blockedActions: string[];
        adapterCompatibility: { warnings: string[] };
      }>(`/api/workflows/${id}/test`, { method: 'POST' });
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
    <div className="space-y-5 min-w-0">
      {/* Dark Training Header + Section Tabs */}
      <div className="rounded-3xl bg-[#121317] text-white border border-white/10 p-4 sm:p-5 space-y-4 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold">Training Center</h1>
            <p className="text-xs text-zinc-400">
              Zero-API-Key live screen observer, Bengali &amp; English voice training, and Assistant Mind compilation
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
          <div className="rounded-xl bg-white/[0.06] border border-white/15 px-4 py-2.5 text-xs text-zinc-200 flex items-center justify-between gap-3">
            <span className="min-w-0 break-words">{notice}</span>
            <button type="button" onClick={() => setNotice(null)} className="text-zinc-400 hover:text-white shrink-0">
              Dismiss
            </button>
          </div>
        )}

        {/* LIVE TRAINING TAB */}
        {activeTab === 'live' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-2">
            {/* Voice Ring & Session Starter */}
            <div className="lg:col-span-5 rounded-2xl bg-[#0A0A0C] border border-white/10 p-5 sm:p-6 flex flex-col items-center text-center justify-center space-y-4">
              {/* Language & Voice Reply Switcher */}
              <div className="flex flex-wrap items-center justify-center gap-2">
                <div className="inline-flex items-center gap-1 bg-[#14161B] p-1 rounded-full border border-white/10 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => setVoiceLang('bn-BD')}
                    className={`px-3 py-1 rounded-full transition-colors ${
                      voiceLang === 'bn-BD' ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    বাংলা Voice
                  </button>
                  <button
                    type="button"
                    onClick={() => setVoiceLang('en-US')}
                    className={`px-3 py-1 rounded-full transition-colors ${
                      voiceLang === 'en-US' ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    English Voice
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (autoSpeak) stopSpeaking();
                    setAutoSpeak((v) => !v);
                  }}
                  title="Toggle spoken voice replies (Text-to-Speech)"
                  className={`px-3 py-1.5 rounded-full border text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors ${
                    autoSpeak
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                      : 'bg-[#14161B] border-white/10 text-zinc-400 hover:text-white'
                  }`}
                >
                  {autoSpeak ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
                  <span>{autoSpeak ? 'Voice Reply ON' : 'Voice Reply OFF'}</span>
                </button>
              </div>

              <button
                type="button"
                onClick={async () => {
                  if (!liveSessionId) {
                    await handleStartLiveTraining();
                  }
                  handleVoiceMic();
                }}
                className={`w-24 h-24 sm:w-28 sm:h-28 rounded-full border-2 flex items-center justify-center transition-all ${
                  listening
                    ? 'border-red-400 bg-red-500/20 scale-105'
                    : liveSessionId
                    ? 'border-emerald-400/60 bg-white/5 hover:bg-white/10'
                    : 'border-white/25 bg-white/5 hover:bg-white/10'
                }`}
              >
                <Mic className="w-8 h-8 sm:w-9 sm:h-9 text-white" />
              </button>

              <div>
                <h2 className="text-base font-semibold text-white">
                  {listening
                    ? 'Listening... (Tap to Stop)'
                    : liveSessionId
                    ? 'Tap Mic to Speak or Ask'
                    : 'Tap Mic to Start & Speak'}
                </h2>
                <p className="text-xs text-zinc-400 mt-1 max-w-xs">
                  Teach from your Phone Home screen, YouTube, or any app ({voiceLang}). Ask "তুমি কি বুঝতে পেরেছ?" anytime — AI key stays strictly isolated to training.
                </p>
              </div>

              {voiceFeedback && (
                <div
                  className={`w-full rounded-xl px-3 py-2 text-xs text-left border break-words ${
                    listening
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                      : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                  }`}
                >
                  {voiceFeedback}
                </div>
              )}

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
                      if (val === 'Phone Home / All Apps' || val === 'Custom Phone App') {
                        setTargetPlatform('phone_screen');
                        setScreenState('phone_home_screen');
                        setSelector('accessibility:launcher_home');
                      } else if (val.toLowerCase() === 'chrome' || val === 'Test Workspace Web') {
                        setTargetPlatform('web');
                      } else {
                        setTargetPlatform(val.toLowerCase());
                      }
                    }}
                    className="h-10 px-3 rounded-xl bg-[#14161B] border border-white/10 text-xs text-white min-w-0"
                  >
                    <option value="Phone Home / All Apps">Phone Home / All Apps</option>
                    <option value="YouTube">YouTube</option>
                    <option value="Instagram">Instagram</option>
                    <option value="TikTok">TikTok</option>
                    <option value="Facebook">Facebook</option>
                    <option value="Chrome">Chrome</option>
                    <option value="Custom Phone App">Custom Phone App</option>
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
                      Finish &amp; Compile
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Live Screen Observer + Structured Event Capture */}
            <div className="lg:col-span-7 space-y-4">
              {/* Zero-API-Key Live Screen Observer */}
              <div className="rounded-2xl bg-[#0A0A0C] border border-white/10 p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Eye className="w-4 h-4 text-sky-400 shrink-0" />
                    <h3 className="text-sm font-semibold text-white">Live Screen Observer (No API Key Needed)</h3>
                  </div>
                  <button
                    type="button"
                    onClick={handleToggleScreenShare}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 ${
                      screenStreamActive
                        ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                        : 'bg-white/10 text-white hover:bg-white/20'
                    }`}
                  >
                    <Monitor className="w-3.5 h-3.5" />
                    {screenStreamActive ? 'Stop Screen Share' : 'Share Screen Preview'}
                  </button>
                </div>

                {screenStreamActive && (
                  <video
                    ref={screenVideoRef}
                    autoPlay
                    muted
                    playsInline
                    className="w-full max-h-48 rounded-xl border border-white/15 bg-black object-contain"
                  />
                )}

                <div className="flex flex-col sm:flex-row gap-2">
                  <select
                    value={observeAccountId}
                    onChange={(e) => setObserveAccountId(e.target.value)}
                    className="flex-1 min-w-0 h-9 px-3 rounded-xl bg-[#14161B] border border-white/10 text-xs text-white"
                  >
                    {accounts.length === 0 && <option value="">No accounts added yet</option>}
                    {accounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.display_name} ({acc.username} · {acc.platform})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleCaptureAccountScreen}
                    className="h-9 px-3.5 rounded-xl bg-white text-black text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    Capture WebView Screen State
                  </button>
                </div>

                {observedSnapshot && (
                  <div className="rounded-xl bg-[#14161B] border border-white/10 p-3 text-[11px] text-zinc-300 space-y-0.5 break-all">
                    <div className="font-semibold text-white">{observedSnapshot.page_title}</div>
                    <div className="font-mono text-zinc-400">{observedSnapshot.current_url}</div>
                  </div>
                )}

                {androidObservations.length > 0 && (
                  <div className="rounded-xl bg-[#14161B] border border-emerald-500/30 p-3 text-[11px] space-y-1">
                    <p className="font-semibold text-emerald-400">Live Android Accessibility Screen Stream</p>
                    {androidObservations.slice(0, 3).map((ev, i) => (
                      <div key={i} className="text-zinc-300 font-mono truncate">
                        {ev.packageName} · {ev.action_type} · {ev.screen_state}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Structured Event Capture */}
              <div className="rounded-2xl bg-[#0A0A0C] border border-white/10 p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-white">Structured Event Capture</h3>
                  {liveSessionId && (
                    <button
                      type="button"
                      onClick={handleVoiceMic}
                      className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-white inline-flex items-center gap-1"
                    >
                      <Mic className="w-3 h-3" />
                      {listening ? 'Listening...' : 'Voice Fill'}
                    </button>
                  )}
                </div>

                <form onSubmit={handleRecordEvent} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    value={spokenNote}
                    onChange={(e) => {
                      const txt = e.target.value;
                      setSpokenNote(txt);
                      if (txt.trim().length >= 3) {
                        const mapped = parseSpokenInstructionToStep(txt);
                        setActionType(mapped.actionType);
                      }
                    }}
                    placeholder="Spoken instruction in Bengali or English (e.g. চ্যানেল সার্চ করো)"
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
                    <p className="text-xs text-zinc-500 text-center py-4">
                      Start a Live Training session and append voice/screen steps to build a structured timeline.
                    </p>
                  )}
                </div>
              </div>

              {/* Interactive Understanding Check & Two-Way Voice Q&A */}
              <div className="rounded-2xl bg-[#0A0A0C] border border-white/10 p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <HelpCircle className="w-4 h-4 text-emerald-400 shrink-0" />
                    <h3 className="text-sm font-semibold text-white">
                      Interactive Understanding Check &amp; Voice Q&amp;A
                    </h3>
                  </div>
                  <span className="text-[11px] font-mono text-zinc-400">Training-Only Isolated</span>
                </div>
                <p className="text-xs text-zinc-400">
                  Ask &ldquo;তুমি কি আমার কথা শুনতে পাচ্ছ?&rdquo; or &ldquo;তুমি কি বুঝতে পেরেছ?&rdquo; anytime. Replies appear right below and speak aloud automatically.
                </p>

                <div className="flex flex-wrap gap-1.5">
                  {[
                    'তুমি কি আমার কথা শুনতে পাচ্ছ?',
                    'তুমি কি বুঝতে পেরেছ?',
                  ].map((qPreset) => (
                    <button
                      key={qPreset}
                      type="button"
                      disabled={checkingUnderstanding}
                      onClick={() => {
                        setTutorQuestion(qPreset);
                        handleVerifyUnderstanding(qPreset);
                      }}
                      className="px-2.5 py-1 rounded-full bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-zinc-200 disabled:opacity-40"
                    >
                      {qPreset}
                    </button>
                  ))}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleVerifyUnderstanding();
                  }}
                  className="flex flex-col sm:flex-row gap-2"
                >
                  <div className="flex-1 flex gap-2 min-w-0">
                    <input
                      type="text"
                      value={tutorQuestion}
                      onChange={(e) => setTutorQuestion(e.target.value)}
                      placeholder='Ask or clarify (e.g. তুমি কি আমার কথা শুনতে পাচ্ছ?)'
                      className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-[#14161B] border border-white/10 text-xs text-white"
                    />
                    <button
                      type="button"
                      onClick={handleTutorVoiceAsk}
                      disabled={checkingUnderstanding}
                      title="Speak question to assistant"
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border border-white/10 ${
                        listeningTutor
                          ? 'bg-red-500 text-white'
                          : 'bg-[#14161B] text-white hover:bg-white/10 disabled:opacity-40'
                      }`}
                    >
                      <Mic className="w-4 h-4" />
                    </button>
                  </div>
                  <button
                    type="submit"
                    disabled={checkingUnderstanding}
                    className="h-10 px-4 rounded-xl bg-white text-black text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-40 shrink-0"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                    <span>
                      {checkingUnderstanding ? 'Checking...' : 'Ask / Check Reply'}
                    </span>
                  </button>
                </form>

                {tutorVoiceFeedback && (
                  <div
                    className={`rounded-xl px-3 py-2 text-xs border break-words ${
                      listeningTutor
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                        : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                    }`}
                  >
                    {tutorVoiceFeedback}
                  </div>
                )}

                {tutorResult && (
                  <div
                    className={`rounded-xl p-3.5 border text-xs space-y-2 ${
                      tutorResult.understood
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-100'
                        : 'bg-amber-500/10 border-amber-500/30 text-amber-100'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">
                        {tutorResult.understood
                          ? 'Understood (হ্যাঁ, শুনতে ও বুঝতে পারছি)'
                          : 'Needs Clarification (কিছু প্রশ্ন আছে)'}
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-zinc-300">
                          {tutorResult.usedExternalAi ? 'Training-Only Gemini' : 'Zero-Key Tutor'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            primeSpeechSynthesis();
                            speakText(tutorResult.reply, voiceLang);
                          }}
                          className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                        >
                          <Volume2 className="w-3 h-3" />
                          <span>Listen</span>
                        </button>
                      </div>
                    </div>
                    <p className="leading-relaxed break-words">{tutorResult.reply}</p>
                    {tutorResult.followUpQuestions.length > 0 && (
                      <ul className="list-disc list-inside space-y-1 text-[11px] opacity-90">
                        {tutorResult.followUpQuestions.map((q, idx) => (
                          <li key={idx}>{q}</li>
                        ))}
                      </ul>
                    )}
                  </div>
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
                            <option value="stop_and_notify">Stop &amp; Notify</option>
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
              <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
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
              Validate &amp; Import as Draft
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
