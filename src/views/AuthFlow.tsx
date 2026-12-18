import React, { useState } from 'react';
import { ArrowRight, Lock, Mail, ShieldCheck, User } from 'lucide-react';
import { BrandLogo } from '../components/BrandLogo';
import { apiRequest, setAuthToken } from '../lib/api';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: string;
  avatar_url: string | null;
}

interface AuthFlowProps {
  needsSetup: boolean;
  hasEnvPasscode: boolean;
  onAuthenticated: (user: AuthUser) => void;
}

export const AuthFlow: React.FC<AuthFlowProps> = ({ needsSetup, hasEnvPasscode, onAuthenticated }) => {
  const [stage, setStage] = useState<'splash' | 'form'>('splash');
  const [name, setName] = useState('Platform Owner');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (needsSetup) {
        const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/setup', {
          method: 'POST',
          body: JSON.stringify({ name, email, password }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } else {
        const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email: email || undefined, password }),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  if (stage === 'splash') {
    return (
      <div className="min-h-screen obsidian-curves flex flex-col items-center justify-between px-6 py-12 text-white">
        <div className="w-full max-w-md flex items-center justify-between text-xs text-zinc-400">
          <span>Private Cloud Workspace</span>
          <span>Encrypted Sessions</span>
        </div>

        <div className="w-full max-w-md flex flex-col items-center text-center my-auto py-12">
          <div className="w-24 h-24 rounded-3xl bg-white/[0.04] border border-white/10 flex items-center justify-center mb-8 shadow-2xl">
            <BrandLogo size={54} />
          </div>
          <h1 className="text-3xl sm:text-4xl font-semibold tracking-tight text-white mb-3 text-balance">
            AI Automation Platform
          </h1>
          <p className="text-sm sm:text-base text-zinc-400 max-w-xs leading-relaxed mb-10">
            Your personal multi-account automation hub, universal training engine, and Android companion.
          </p>

          <button
            type="button"
            onClick={() => setStage('form')}
            className="w-full max-w-xs h-12 rounded-full bg-white text-black font-semibold text-sm flex items-center justify-center gap-2 hover:bg-zinc-200 active:scale-[0.98] transition-all shadow-lg"
          >
            <span>Get Started</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>

        <div className="text-xs text-zinc-500 font-mono tabular-nums">v1.0.0</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen obsidian-curves flex items-center justify-center px-4 py-10 text-white">
      <div className="w-full max-w-md rounded-3xl bg-[#121317]/95 border border-white/10 p-6 sm:p-8 shadow-2xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-11 h-11 rounded-2xl bg-white/[0.06] border border-white/10 flex items-center justify-center">
            <BrandLogo size={26} />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-white">
              {needsSetup ? 'Initialize Owner Account' : 'Sign In'}
            </h1>
            <p className="text-xs text-zinc-400">
              {needsSetup
                ? 'Create your private admin credentials to unlock the workspace.'
                : hasEnvPasscode
                ? 'Enter your configured owner passcode or account credentials.'
                : 'Authenticate to access your isolated account workspaces.'}
            </p>
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-xl bg-red-500/10 border border-red-500/30 px-4 py-3 text-xs text-red-200">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {needsSetup && (
            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">Owner Name</label>
              <div className="relative">
                <User className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full h-11 pl-10 pr-4 rounded-xl bg-[#0A0A0C] border border-white/10 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/40"
                  placeholder="Alex Morgan"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
              {needsSetup ? 'Owner Email' : 'Email (optional if using passcode)'}
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="email"
                required={needsSetup}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full h-11 pl-10 pr-4 rounded-xl bg-[#0A0A0C] border border-white/10 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/40"
                placeholder="owner@domain.com"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-300 mb-1.5">
              {needsSetup ? 'Create Admin Password (6+ chars)' : 'Password or Passcode'}
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                required
                minLength={needsSetup ? 6 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full h-11 pl-10 pr-4 rounded-xl bg-[#0A0A0C] border border-white/10 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-white/40"
                placeholder="Enter password"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full h-11 rounded-xl bg-white text-black font-semibold text-sm hover:bg-zinc-200 disabled:opacity-50 transition-colors flex items-center justify-center gap-2 mt-2"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>{loading ? 'Verifying...' : needsSetup ? 'Create Owner Workspace' : 'Sign In'}</span>
          </button>
        </form>

        <button
          type="button"
          onClick={() => setStage('splash')}
          className="mt-5 w-full text-center text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
        >
          Back to welcome screen
        </button>
      </div>
    </div>
  );
};
