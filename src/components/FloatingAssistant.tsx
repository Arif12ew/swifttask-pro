import React, { useState } from 'react';
import {
  AlertOctagon,
  ListTodo,
  Mic,
  Minimize2,
  Send,
  Shield,
  Sliders,
  X,
} from 'lucide-react';
import { BrandLogo } from './BrandLogo';
import { apiRequest } from '../lib/api';

export type AssistantMode = 'closed' | 'open' | 'minimized';

interface FloatingAssistantProps {
  onNavigate: (section: string) => void;
  embeddedMode?: boolean;
  mode?: AssistantMode;
  onModeChange?: (mode: AssistantMode) => void;
}

export const FloatingAssistant: React.FC<FloatingAssistantProps> = ({
  onNavigate,
  embeddedMode = false,
  mode,
  onModeChange,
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
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([
    {
      role: 'assistant',
      text: 'Hello. How can I assist with your connected accounts, tasks, or live training today?',
    },
  ]);
  const [sending, setSending] = useState(false);
  const [listening, setListening] = useState(false);

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content) return;
    setMessages((prev) => [...prev, { role: 'user', text: content }]);
    if (!textOverride) setInput('');
    setSending(true);
    try {
      const res = await apiRequest<{ reply: string; suggestedAction?: string }>('/api/assistant/chat', {
        method: 'POST',
        body: JSON.stringify({ message: content }),
      });
      setMessages((prev) => [...prev, { role: 'assistant', text: res.reply }]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', text: err instanceof Error ? err.message : 'Unable to reach assistant.' },
      ]);
    } finally {
      setSending(false);
    }
  };

  const handlePushToTalk = () => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechRec) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', text: 'Voice recognition is unavailable in this browser. Type your instruction instead.' },
      ]);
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
      if (transcript) sendMessage(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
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

  // Minimized Floating Orb: displays only when user minimizes the app/assistant or enters workspace overlay mode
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
          ? 'w-full max-w-xl mx-auto rounded-3xl bg-white text-[#111215] border border-zinc-200 shadow-lg overflow-hidden flex flex-col max-h-[36rem]'
          : 'fixed inset-x-3 bottom-16 lg:inset-x-auto lg:right-6 lg:bottom-6 lg:w-[390px] max-h-[calc(100dvh-8.25rem)] lg:max-h-[34rem] z-50 rounded-3xl bg-white text-[#111215] border border-zinc-200 shadow-2xl overflow-hidden flex flex-col'
      }
    >
      {/* Header — always pinned inside viewport bounds with Minimize + Close */}
      <div className="px-4 py-3 bg-[#121317] text-white flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandLogo size={20} />
          <span className="text-sm font-semibold truncate">AI Assistant</span>
        </div>
        {!embeddedMode && (
          <div className="flex items-center gap-1 shrink-0">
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
          </div>
        )}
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

      {/* Panel Body — bounded scrollable container */}
      <div className="p-4 flex-1 min-h-0 overflow-y-auto space-y-3 bg-[#FAFAFB]">
        {tab === 'chat' && (
          <div className="space-y-2.5">
            {messages.map((m, idx) => (
              <div
                key={idx}
                className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed break-words ${
                  m.role === 'user'
                    ? 'ml-auto bg-[#111215] text-white'
                    : 'bg-white border border-zinc-200 text-[#111215]'
                }`}
              >
                {m.text}
              </div>
            ))}
          </div>
        )}

        {tab === 'voice' && (
          <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center space-y-3">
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
              {listening ? 'Listening for instruction...' : 'Push to Talk'}
            </p>
            <p className="text-[11px] text-zinc-500 max-w-xs">
              Spoken commands are evaluated against Permission Center before any action runs.
            </p>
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
              <ListTodo className="w-4 h-4 shrink-0" /> View Pending Approvals & Tasks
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

      {/* Chat Input — pinned footer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendMessage();
        }}
        className="p-3 bg-white border-t border-zinc-200 flex items-center gap-2 shrink-0"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Type an instruction..."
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
