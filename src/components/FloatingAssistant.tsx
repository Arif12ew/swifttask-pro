import React, { useState } from 'react';
import {
  AlertOctagon,
  ArrowUpRight,
  Brain,
  ListTodo,
  Mic,
  Minimize2,
  Send,
  Shield,
  Sliders,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { apiRequest } from '../lib/api';
import {
  primeSpeechSynthesis,
  speakText,
  startBrowserSpeechRecognition,
  stopSpeaking,
  type VoiceLang,
} from '../lib/voiceUtils';

export type AssistantMode = 'closed' | 'open' | 'minimized';

interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  usedExternalAi?: boolean;
  savedMemory?: { id: string; trigger_phrase: string };
  suggestedAction?: string;
  latencyMs?: number;
  usedKeyLabel?: string;
  usedProvider?: string;
  tokensUsed?: number;
  costUsd?: number;
  isFreeTier?: boolean;
  failoverCount?: number;
}

interface FloatingAssistantProps {
  onNavigate: (section: string) => void;
  embeddedMode?: boolean;
  mode?: AssistantMode;
  onModeChange?: (mode: AssistantMode) => void;
  onMemorySaved?: () => void;
}

const ACTION_NAV_MAP: Record<string, { section: string; label: string }> = {
  open_task_center: { section: 'tasks', label: 'Open Task Center' },
  start_training: { section: 'training', label: 'Open Training Center' },
  open_permissions: { section: 'permissions', label: 'Open Permission Center' },
  open_providers: { section: 'providers', label: 'Open Task Providers' },
  open_accounts: { section: 'accounts', label: 'Open Account Center' },
  open_assistant: { section: 'assistant', label: 'View Assistant Mind' },
};

export const FloatingAssistant: React.FC<FloatingAssistantProps> = ({
  onNavigate,
  embeddedMode = false,
  mode,
  onModeChange,
  onMemorySaved,
}) => {
  const [internalMode, setInternalMode] = useState<AssistantMode>(embeddedMode ? 'open' : 'closed');
  const activeMode = embeddedMode ? 'open' : mode ?? internalMode;

  const updateMode = (next: AssistantMode) => {
    if (onModeChange) {
      onModeChange(next);
    } else {
      setInternalMode(next);
    }
  };

  const [tab, setTab] = useState<'chat' | 'voice' | 'tasks' | 'tools' | 'permissions'>('chat');
  const [voiceLang, setVoiceLang] = useState<VoiceLang>('bn-BD');
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: 'assistant',
      text: 'Hello. Speak in Bengali or English, ask any question for a voice reply, or teach me using "Remember: ..." / "মনে রাখো: ..." — works even with zero AI API keys.',
    },
  ]);
  const [sending, setSending] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceFeedback, setVoiceFeedback] = useState<string | null>(null);
  const [lastTranscript, setLastTranscript] = useState<string | null>(null);
  const stopRecRef = React.useRef<(() => void) | null>(null);

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content) return;
    primeSpeechSynthesis();
    setVoiceFeedback(null);
    setMessages((prev) => [...prev, { role: 'user', text: content }]);
    if (!textOverride) setInput('');
    setSending(true);
    try {
      const res = await apiRequest<{
        reply: string;
        usedExternalAi?: boolean;
        suggestedAction?: string;
        savedMemory?: { id: string; trigger_phrase: string };
        latencyMs?: number;
        usedKeyLabel?: string;
        usedProvider?: string;
        tokensUsed?: number;
        costUsd?: number;
        isFreeTier?: boolean;
        failoverCount?: number;
      }>('/api/assistant/chat', {
        method: 'POST',
        body: JSON.stringify({ message: content }),
      });
      if (res.savedMemory && onMemorySaved) {
        onMemorySaved();
      }
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: res.reply,
          usedExternalAi: res.usedExternalAi,
          savedMemory: res.savedMemory,
          suggestedAction: res.suggestedAction,
          latencyMs: res.latencyMs,
          usedKeyLabel: res.usedKeyLabel,
          usedProvider: res.usedProvider,
          tokensUsed: res.tokensUsed,
          costUsd: res.costUsd,
          isFreeTier: res.isFreeTier,
          failoverCount: res.failoverCount,
        },
      ]);
      if (autoSpeak) {
        speakText(res.reply, voiceLang);
      }
    } catch (err) {
      const errText = err instanceof Error ? err.message : 'Unable to reach assistant.';
      setVoiceFeedback(errText);
      setMessages((prev) => [...prev, { role: 'assistant', text: errText }]);
    } finally {
      setSending(false);
    }
  };

  const handlePushToTalk = () => {
    if (listening) {
      stopRecRef.current?.();
      stopRecRef.current = null;
      setListening(false);
      return;
    }
    primeSpeechSynthesis();
    setVoiceFeedback(voiceLang === 'bn-BD' ? 'শুনছি... এখন মাইকে কথা বলুন।' : 'Listening... speak into your microphone now.');
    setListening(true);
    const stopFn = startBrowserSpeechRecognition(voiceLang, {
      onResult: (transcript) => {
        setLastTranscript(transcript);
        setVoiceFeedback(null);
        sendMessage(transcript);
      },
      onError: (msg) => {
        setListening(false);
        stopRecRef.current = null;
        setVoiceFeedback(msg);
      },
      onEnd: () => {
        setListening(false);
        stopRecRef.current = null;
      },
    });
    stopRecRef.current = stopFn;
    if (!stopFn) {
      setListening(false);
    }
  };

  const handleEmergencyStop = async () => {
    await apiRequest('/api/permissions/emergency-stop', {
      method: 'POST',
      body: JSON.stringify({ active: true }),
    });
    setMessages((prev) => [
      ...prev,
      { role: 'assistant', text: 'Emergency Stop engaged. All automated workflow actions are halted.' },
    ]);
  };

  // Hidden completely when closed — does NOT float constantly over the dashboard
  if (activeMode === 'closed' && !embeddedMode) {
    return null;
  }

  // Minimized Floating Orb
  if (activeMode === 'minimized' && !embeddedMode) {
    return (
      <div className="fixed bottom-18 lg:bottom-6 right-4 lg:right-6 z-50 flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => updateMode('closed')}
          aria-label="Dismiss floating assistant orb"
          title="Close floating orb"
          className="w-6 h-6 rounded-full bg-[#1B1E26] border border-white/20 text-zinc-300 hover:text-white flex items-center justify-center shadow-lg"
        >
          <X className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={() => updateMode('open')}
          aria-label="Open AI Assistant"
          title="Restore AI Assistant"
          className="w-14 h-14 rounded-full bg-gradient-to-b from-[#252832] via-[#13151B] to-[#0A0B0E] border border-white/25 shadow-[0_12px_30px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.22)] flex items-center justify-center hover:scale-105 active:scale-95 transition-transform"
        >
          <BrandLogo size={28} />
        </button>
      </div>
    );
  }

  return (
    <div
      className={
        embeddedMode
          ? 'w-full rounded-3xl bg-white text-[#111215] border border-zinc-200 shadow-sm overflow-hidden flex flex-col h-[520px]'
          : 'fixed inset-x-3 bottom-16 lg:inset-x-auto lg:right-6 lg:bottom-6 lg:w-[390px] max-h-[calc(100dvh-8.25rem)] lg:max-h-[34rem] z-50 rounded-3xl bg-white text-[#111215] border border-zinc-200 shadow-2xl overflow-hidden flex flex-col'
      }
    >
      {/* Header */}
      <div className="px-4 py-3 bg-[#121317] text-white flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandLogo size={20} />
          <span className="text-sm font-semibold truncate">AI Assistant</span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (autoSpeak) stopSpeaking();
              setAutoSpeak((v) => !v);
            }}
            aria-label={autoSpeak ? 'Mute spoken voice replies' : 'Enable spoken voice replies'}
            title={autoSpeak ? 'Voice Reply ON (Tap to Mute)' : 'Voice Reply OFF (Tap to Speak Replies)'}
            className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
              autoSpeak ? 'bg-emerald-500/20 text-emerald-300' : 'hover:bg-white/10 text-zinc-400'
            }`}
          >
            {autoSpeak ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => setVoiceLang((l) => (l === 'bn-BD' ? 'en-US' : 'bn-BD'))}
            className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-zinc-200"
            title="Switch Voice Recognition & Reply Language"
          >
            {voiceLang === 'bn-BD' ? 'BN' : 'EN'}
          </button>
          {!embeddedMode && (
            <>
              <button
                type="button"
                onClick={() => {
                  onNavigate('assistant');
                  updateMode('closed');
                }}
                aria-label="Open Full Assistant Hub"
                title="Open Assistant Hub & Mind"
                className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-zinc-300 hover:text-white transition-colors"
              >
                <Brain className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => updateMode('minimized')}
                aria-label="Minimize AI Assistant to floating orb"
                title="Minimize to Floating Orb"
                className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-zinc-300 hover:text-white transition-colors"
              >
                <Minimize2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => updateMode('closed')}
                aria-label="Close AI Assistant"
                title="Close"
                className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-zinc-300 hover:text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="px-3 py-2 border-b border-zinc-200 flex items-center gap-1 overflow-x-auto text-xs font-semibold shrink-0 bg-white">
        {(
          [
            ['chat', 'Chat'],
            ['voice', 'Voice'],
            ['tasks', 'Tasks'],
            ['tools', 'Tools'],
            ['permissions', 'Permissions'],
          ] as const
        ).map(([t, label]) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`px-2.5 py-1.5 rounded-lg whitespace-nowrap transition-colors shrink-0 ${
              tab === t ? 'bg-[#111215] text-white' : 'text-zinc-600 hover:bg-zinc-100'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Panel Body */}
      <div className="p-4 flex-1 min-h-0 overflow-y-auto space-y-3 bg-[#FAFAFB]">
        {voiceFeedback && (
          <div
            className={`rounded-xl px-3 py-2 text-[11px] border break-words ${
              listening
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            {voiceFeedback}
          </div>
        )}

        {tab === 'chat' && (
          <div className="space-y-2.5">
            <div className="flex flex-wrap gap-1.5 pb-1">
              {[
                'তুমি কি আমার কথা শুনতে পাচ্ছ?',
                'তুমি কি বুঝতে পেরেছ?',
                'কি শিখেছো?',
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  disabled={sending}
                  onClick={() => sendMessage(preset)}
                  className="px-2.5 py-1 rounded-full bg-white border border-zinc-200 text-[10px] font-semibold text-zinc-700 hover:bg-zinc-100 disabled:opacity-50"
                >
                  {preset}
                </button>
              ))}
            </div>
            {messages.map((m, idx) => {
              const navTarget = m.suggestedAction ? ACTION_NAV_MAP[m.suggestedAction] : undefined;
              return (
                <div
                  key={idx}
                  className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed break-words space-y-1.5 ${
                    m.role === 'user'
                      ? 'ml-auto bg-[#111215] text-white'
                      : 'bg-white border border-zinc-200 text-[#111215]'
                  }`}
                >
                  <p>{m.text}</p>
                  {m.role === 'assistant' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[10px] text-zinc-500">
                      <div className="flex items-center gap-2">
                        <span className="font-mono">
                          {m.usedExternalAi
                            ? `${m.usedProvider ? m.usedProvider.toUpperCase() : 'AI'}${m.latencyMs ? ` · ${m.latencyMs}ms` : ''}${
                                m.isFreeTier ? ' · FREE' : m.costUsd ? ` · $${m.costUsd.toFixed(5)}` : ''
                              }${m.failoverCount ? ` · ↻${m.failoverCount}` : ''}`
                            : m.savedMemory
                              ? 'Saved to Mind'
                              : 'Local Mind'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            primeSpeechSynthesis();
                            speakText(m.text, voiceLang);
                          }}
                          title="Read reply aloud"
                          className="inline-flex items-center gap-0.5 text-zinc-600 hover:text-[#111215] font-semibold"
                        >
                          <Volume2 className="w-3 h-3" />
                          <span>Speak</span>
                        </button>
                      </div>
                      {navTarget && (
                        <button
                          type="button"
                          onClick={() => {
                            onNavigate(navTarget.section);
                            if (!embeddedMode) updateMode('closed');
                          }}
                          className="inline-flex items-center gap-0.5 font-semibold text-[#111215] underline"
                        >
                          {navTarget.label}
                          <ArrowUpRight className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {tab === 'voice' && (
          <div className="min-h-[200px] flex flex-col items-center justify-center text-center space-y-3">
            <div className="flex items-center gap-1 bg-zinc-200/70 p-1 rounded-full text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setVoiceLang('bn-BD')}
                className={`px-3 py-1 rounded-full ${voiceLang === 'bn-BD' ? 'bg-[#111215] text-white' : 'text-zinc-700'}`}
              >
                বাংলা
              </button>
              <button
                type="button"
                onClick={() => setVoiceLang('en-US')}
                className={`px-3 py-1 rounded-full ${voiceLang === 'en-US' ? 'bg-[#111215] text-white' : 'text-zinc-700'}`}
              >
                English
              </button>
            </div>
            <button
              type="button"
              onClick={handlePushToTalk}
              className={`w-20 h-20 rounded-full flex items-center justify-center transition-all ${
                listening ? 'bg-red-600 text-white scale-105' : 'bg-[#111215] text-white hover:bg-zinc-800'
              }`}
            >
              <Mic className="w-7 h-7" />
            </button>
            <p className="text-xs font-semibold text-[#111215]">
              {listening ? 'Listening... (Tap again to stop)' : `Push to Talk (${voiceLang === 'bn-BD' ? 'বাংলা' : 'English'})`}
            </p>
            {lastTranscript && (
              <div className="w-full rounded-xl bg-zinc-100 border border-zinc-200 px-3 py-2 text-left text-[11px] text-[#111215] break-words">
                <span className="font-semibold">You said: </span>
                {lastTranscript}
              </div>
            )}
            {messages.length > 0 && messages[messages.length - 1].role === 'assistant' && (
              <div className="w-full rounded-xl bg-white border border-zinc-200 p-3 text-left text-xs text-[#111215] space-y-1.5 break-words">
                <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-500">
                  <span className="font-semibold">Assistant Reply</span>
                  <button
                    type="button"
                    onClick={() => {
                      primeSpeechSynthesis();
                      speakText(messages[messages.length - 1].text, voiceLang);
                    }}
                    className="inline-flex items-center gap-1 font-semibold text-[#111215]"
                  >
                    <Volume2 className="w-3 h-3" /> Speak
                  </button>
                </div>
                <p>{messages[messages.length - 1].text}</p>
              </div>
            )}
            <div className="flex flex-wrap justify-center gap-1.5">
              <button
                type="button"
                disabled={sending}
                onClick={() => sendMessage('তুমি কি আমার কথা শুনতে পাচ্ছ?')}
                className="px-2.5 py-1 rounded-full bg-white border border-zinc-200 text-[10px] font-semibold text-zinc-700 hover:bg-zinc-100"
              >
                তুমি কি আমার কথা শুনতে পাচ্ছ?
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() => sendMessage('তুমি কি বুঝতে পেরেছ?')}
                className="px-2.5 py-1 rounded-full bg-white border border-zinc-200 text-[10px] font-semibold text-zinc-700 hover:bg-zinc-100"
              >
                তুমি কি বুঝতে পেরেছ?
              </button>
            </div>
          </div>
        )}

        {(tab === 'tasks' || tab === 'tools' || tab === 'permissions') && (
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => {
                onNavigate('training');
                if (!embeddedMode) updateMode('closed');
              }}
              className="w-full p-3 rounded-xl bg-white border border-zinc-200 flex items-center gap-2.5 text-xs font-semibold hover:bg-zinc-50 text-left"
            >
              <Sliders className="w-4 h-4 shrink-0" /> Start / Manage Live Training
            </button>
            <button
              type="button"
              onClick={() => {
                onNavigate('tasks');
                if (!embeddedMode) updateMode('closed');
              }}
              className="w-full p-3 rounded-xl bg-white border border-zinc-200 flex items-center gap-2.5 text-xs font-semibold hover:bg-zinc-50 text-left"
            >
              <ListTodo className="w-4 h-4 shrink-0" /> View Pending Approvals &amp; Tasks
            </button>
            <button
              type="button"
              onClick={() => {
                onNavigate('permissions');
                if (!embeddedMode) updateMode('closed');
              }}
              className="w-full p-3 rounded-xl bg-white border border-zinc-200 flex items-center gap-2.5 text-xs font-semibold hover:bg-zinc-50 text-left"
            >
              <Shield className="w-4 h-4 shrink-0" /> Open Permission Center
            </button>
            <button
              type="button"
              onClick={handleEmergencyStop}
              className="w-full p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 flex items-center gap-2.5 text-xs font-semibold hover:bg-red-100 text-left"
            >
              <AlertOctagon className="w-4 h-4 shrink-0" /> Emergency Stop
            </button>
          </div>
        )}
      </div>

      {/* Chat Input */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendMessage();
        }}
        className="p-3 bg-white border-t border-zinc-200 flex items-center gap-2 shrink-0"
      >
        <button
          type="button"
          onClick={handlePushToTalk}
          aria-label="Speak instruction"
          title={`Voice Input (${voiceLang})`}
          className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-colors ${
            listening ? 'bg-red-600 text-white' : 'bg-zinc-100 text-[#111215] hover:bg-zinc-200'
          }`}
        >
          <Mic className="w-3.5 h-3.5" />
        </button>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder='Ask or teach ("Remember: ...")'
          className="min-w-0 flex-1 h-9 px-3 rounded-full bg-zinc-100 text-xs text-[#111215] focus:outline-none"
        />
        <button
          type="submit"
          disabled={sending}
          aria-label="Send message"
          className="w-9 h-9 rounded-full bg-[#111215] text-white flex items-center justify-center disabled:opacity-50 shrink-0"
        >
          <Send className="w-3.5 h-3.5" />
        </button>
      </form>
    </div>
  );
};
