'use client';

import React, { useState } from 'react';
import { ShieldCheck, Sparkles, UserPlus, LogIn } from 'lucide-react';
import { ALLERGENS_LIST, apiFetch, CITIES_LIST } from '@/lib/api';
import { DietType, UserProfile } from '@/lib/types';

interface AuthGateProps {
  onAuthenticated: (token: string, user: UserProfile) => void;
}

const DEMO_PERSONAS = [
  {
    name: 'Aarav Sharma',
    email: 'aarav@twiggy.in',
    city: 'Bengaluru',
    diet: 'Veg',
    allergens: 'No Peanut',
    badge: 'Has past orders',
  },
  {
    name: 'Meera Shah',
    email: 'meera@twiggy.in',
    city: 'Mumbai',
    diet: 'Jain',
    allergens: 'No Dairy',
    badge: 'Strict Jain',
  },
  {
    name: 'Kabir Menon',
    email: 'kabir@twiggy.in',
    city: 'Chennai',
    diet: 'Non-Veg',
    allergens: 'No Shellfish',
    badge: 'Allergy Guard',
  },
];

export function AuthGate({ onAuthenticated }: AuthGateProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('aarav@twiggy.in');
  const [password, setPassword] = useState('twiggy123');
  const [name, setName] = useState('');
  const [city, setCity] = useState('Bengaluru');
  const [address, setAddress] = useState('');
  const [diet, setDiet] = useState<DietType>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState(500);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      if (mode === 'login') {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        onAuthenticated(res.token, res.user);
      } else {
        const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/signup', {
          method: 'POST',
          body: JSON.stringify({
            name: name || 'Twiggy Foodie',
            email,
            password,
            city,
            address: address || undefined,
            diet,
            allergens,
            budget: Number(budget) || 500,
          }),
        });
        onAuthenticated(res.token, res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const quickLogin = async (demoEmail: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: demoEmail, password: 'twiggy123' }),
      });
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo login failed');
    } finally {
      setLoading(false);
    }
  };

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[radial-gradient(circle_at_top,_rgba(255,90,31,0.14),_transparent_55%)]">
      <div className="w-full max-w-4xl grid md:grid-cols-2 gap-6 items-stretch">
        {/* Left brand & demo personas */}
        <div className="rounded-2xl border border-white/10 bg-[#141720]/90 p-7 flex flex-col justify-between">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-orange-500/15 border border-orange-500/30 text-orange-300 text-xs font-medium mb-4">
              <Sparkles className="w-3.5 h-3.5" />
              MCP-Powered Food Commerce · 6 Indian Cities
            </div>
            <h1 className="text-3xl font-bold tracking-tight text-white">
              Twiggy <span className="text-orange-400">Genie</span>
            </h1>
            <p className="mt-2 text-sm text-zinc-400 leading-relaxed">
              Order naturally with Genie or connect Claude Desktop, Cursor, and MCP Inspector directly to{' '}
              <code className="px-1.5 py-0.5 rounded bg-white/5 text-orange-300">/mcp</code>.
              Allergen, diet, closed-restaurant, and ₹2,000 confirmation guardrails are enforced in code.
            </p>

            <div className="mt-6 space-y-2.5">
              <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                1-Click Demo Personas
              </div>
              {DEMO_PERSONAS.map((p) => (
                <button
                  key={p.email}
                  type="button"
                  disabled={loading}
                  onClick={() => quickLogin(p.email)}
                  className="w-full text-left p-3.5 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-orange-500/10 hover:border-orange-500/40 transition flex items-center justify-between group"
                >
                  <div>
                    <div className="font-medium text-sm text-white group-hover:text-orange-300">
                      {p.name} · <span className="text-zinc-400">{p.city}</span>
                    </div>
                    <div className="text-xs text-zinc-400 mt-0.5">
                      {p.diet} · {p.allergens}
                    </div>
                  </div>
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                    {p.badge}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-white/10 flex items-center gap-2 text-xs text-zinc-400">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>120 restaurants · 3,000 dishes · Per-user bearer auth · Live order simulator</span>
          </div>
        </div>

        {/* Right login/signup form */}
        <div className="rounded-2xl border border-white/10 bg-[#141720] p-7">
          <div className="flex gap-2 p-1 rounded-xl bg-white/5 mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`flex-1 py-2 rounded-lg text-sm font-medium flex items-center justify-center gap-1.5 transition ${
                mode === 'login' ? 'bg-orange-500 text-white' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <LogIn className="w-4 h-4" /> Log In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('signup');
                setError(null);
                if (email === 'aarav@twiggy.in') setEmail('');
              }}
              className={`flex-1 py-2 rounded-lg text-sm font-medium flex items-center justify-center gap-1.5 transition ${
                mode === 'signup' ? 'bg-orange-500 text-white' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <UserPlus className="w-4 h-4" /> Sign Up
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            {mode === 'signup' && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Full Name</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Priya Nair"
                  className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-white focus:outline-none focus:border-orange-500"
                />
              </div>
            )}

            <div>
              <label className="block text-xs text-zinc-400 mb-1">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-white focus:outline-none focus:border-orange-500"
              />
            </div>

            <div>
              <label className="block text-xs text-zinc-400 mb-1">Password</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-white focus:outline-none focus:border-orange-500"
              />
            </div>

            {mode === 'signup' && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">City</label>
                    <select
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-[#1c202c] border border-white/10 text-sm text-white focus:outline-none focus:border-orange-500"
                    >
                      {CITIES_LIST.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">Default Budget (₹)</label>
                    <input
                      type="number"
                      min={50}
                      value={budget}
                      onChange={(e) => setBudget(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-white focus:outline-none focus:border-orange-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-zinc-400 mb-1">
                    Delivery Address (optional, defaults to city center)
                  </label>
                  <input
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="42 Indiranagar 100ft Rd"
                    className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-white focus:outline-none focus:border-orange-500"
                  />
                </div>

                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Diet Preference</label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(['veg', 'jain', 'eggetarian', 'nonveg'] as DietType[]).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setDiet(d)}
                        className={`py-1.5 rounded-lg text-xs font-medium border transition ${
                          diet === d
                            ? 'bg-orange-500/20 border-orange-500 text-orange-300'
                            : 'bg-white/5 border-white/10 text-zinc-400 hover:text-white'
                        }`}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Allergens</label>
                  <div className="flex flex-wrap gap-1.5">
                    {ALLERGENS_LIST.map((a) => (
                      <button
                        key={a}
                        type="button"
                        onClick={() => toggleAllergen(a)}
                        className={`px-2.5 py-1 rounded-full text-xs border transition ${
                          allergens.includes(a)
                            ? 'bg-rose-500/20 border-rose-500 text-rose-300'
                            : 'bg-white/5 border-white/10 text-zinc-400 hover:text-white'
                        }`}
                      >
                        {a}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}

            {error && (
              <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white font-medium text-sm transition cursor-pointer"
            >
              {loading ? 'Please wait...' : mode === 'login' ? 'Sign In to Twiggy' : 'Create Account'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
