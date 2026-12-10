'use client';

import { useState } from 'react';
import { FileCheck2, Lock, ShieldCheck, Table2, Trash2 } from 'lucide-react';
import type { UserDTO } from '@doculens/shared';
import { api, ApiError } from '@/lib/api';

interface AuthViewProps {
  onAuthenticated: (user: UserDTO) => void;
}

export function AuthView({ onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('signup');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res =
        mode === 'signup'
          ? await api.signup({ email, name, password })
          : await api.login({ email, password });
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center py-10 px-4">
      <div className="max-w-4xl w-full mx-auto grid grid-cols-1 md:grid-cols-2 gap-8 items-center">
        {/* Product promise panel */}
        <div className="space-y-6 pr-2">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-50 border border-blue-200 text-blue-700 text-xs font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" />
            Private Grounded Document Intelligence
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">
            DocuLens
          </h1>
          <p className="text-slate-600 text-sm leading-relaxed">
            Upload contracts, policies, manuals, and dense PDFs. Ask questions in plain language and
            verify every claim against its exact source.
          </p>

          <div className="space-y-3.5 pt-2">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-emerald-50 text-emerald-700 shrink-0">
                <FileCheck2 className="w-4 h-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900">Verifiable citations &amp; strict abstention</p>
                <p className="text-xs text-slate-600">
                  Every answer links to exact pages, sections, and tables — or refuses when evidence is missing.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-indigo-50 text-indigo-700 shrink-0">
                <Table2 className="w-4 h-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900">Table-aware &amp; version-safe</p>
                <p className="text-xs text-slate-600">
                  Reconstructs multi-column PDF tables and ensures superseded versions never leak into answers.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-slate-200/80 text-slate-700 shrink-0">
                <Lock className="w-4 h-4" />
              </div>
              <div>
                <p className="text-sm font-semibold text-slate-900">Tenant-isolated &amp; hard-deleted</p>
                <p className="text-xs text-slate-600">
                  Your files and vectors are strictly private to your account and permanently purged on deletion.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Auth form */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-7">
          <div className="flex rounded-lg bg-slate-100 p-1 mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('signup');
                setError(null);
              }}
              className={`flex-1 py-2 text-sm font-medium rounded-md transition ${
                mode === 'signup'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Create Account
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`flex-1 py-2 text-sm font-medium rounded-md transition ${
                mode === 'login'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign In
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Full name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Password {mode === 'signup' && <span className="text-slate-400">(min 8 chars)</span>}
              </label>
              <input
                type="password"
                required
                minLength={mode === 'signup' ? 8 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold transition cursor-pointer"
            >
              {loading
                ? 'Please wait...'
                : mode === 'signup'
                ? 'Create Private Workspace'
                : 'Sign In'}
            </button>
          </form>

          <p className="mt-4 text-[11px] text-slate-500 flex items-center gap-1.5">
            <Trash2 className="w-3 h-3 shrink-0" />
            You can permanently delete any document or your entire account at any time.
          </p>
        </div>
      </div>
    </div>
  );
}
