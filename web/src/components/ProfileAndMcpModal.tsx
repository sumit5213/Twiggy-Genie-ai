'use client';

import React, { useState } from 'react';
import { Check, Copy, Cpu, KeyRound, ShieldCheck, X } from 'lucide-react';
import { ALLERGENS_LIST, apiFetch, CITIES_LIST } from '@/lib/api';
import { DietType, LlmOverrideConfig, UserProfile } from '@/lib/types';

interface ProfileAndMcpModalProps {
  token: string;
  user: UserProfile;
  mcpEndpoint: string;
  llmConfig: LlmOverrideConfig;
  onClose: () => void;
  onProfileSaved: (user: UserProfile) => void;
  onLlmConfigChange: (cfg: LlmOverrideConfig) => void;
}

export function ProfileAndMcpModal({
  token,
  user,
  mcpEndpoint,
  llmConfig,
  onClose,
  onProfileSaved,
  onLlmConfigChange,
}: ProfileAndMcpModalProps) {
  const [name, setName] = useState(user.name);
  const [city, setCity] = useState(user.city);
  const [address, setAddress] = useState(user.address);
  const [diet, setDiet] = useState<DietType>(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budget, setBudget] = useState(user.budget);
  const [localLlm, setLocalLlm] = useState<LlmOverrideConfig>(llmConfig);
  const [saving, setSaving] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const copyText = (label: string, val: string) => {
    navigator.clipboard.writeText(val);
    setCopiedKey(label);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const mcpClientConfig = JSON.stringify(
    {
      mcpServers: {
        twiggy: {
          type: 'http',
          url: mcpEndpoint,
          headers: {
            Authorization: `Bearer ${token}`,
          },
        },
      },
    },
    null,
    2
  );

  const saveAll = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/profile', {
        method: 'PUT',
        token,
        body: JSON.stringify({
          name,
          city,
          address,
          diet,
          allergens,
          budget: Number(budget) || 500,
        }),
      });
      onProfileSaved(res.user);
      onLlmConfigChange(localLlm);
      setMsg('Profile & settings saved!');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/10 bg-[#141720] p-6 space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-orange-400" />
            <h2 className="text-lg font-semibold text-white">Profile, Guardrails &amp; MCP Config</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/10 text-zinc-400 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={saveAll} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Name</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">City</label>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#1c202c] border border-white/10 text-sm text-white"
              >
                {CITIES_LIST.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs text-zinc-400 mb-1">Verified Delivery Address</label>
              <input
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Budget (₹)</label>
              <input
                type="number"
                min={50}
                value={budget}
                onChange={(e) => setBudget(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-sm text-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1">Strict Diet</label>
            <div className="grid grid-cols-4 gap-2">
              {(['veg', 'jain', 'eggetarian', 'nonveg'] as DietType[]).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDiet(d)}
                  className={`py-2 rounded-xl text-xs font-medium border cursor-pointer ${
                    diet === d
                      ? 'bg-orange-500/20 border-orange-500 text-orange-300'
                      : 'bg-white/5 border-white/10 text-zinc-400'
                  }`}
                >
                  {d}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1">Strict Allergens (blocked in code)</label>
            <div className="flex flex-wrap gap-1.5">
              {ALLERGENS_LIST.map((a) => (
                <button
                  key={a}
                  type="button"
                  onClick={() => toggleAllergen(a)}
                  className={`px-3 py-1 rounded-full text-xs border cursor-pointer ${
                    allergens.includes(a)
                      ? 'bg-rose-500/20 border-rose-500 text-rose-300'
                      : 'bg-white/5 border-white/10 text-zinc-400'
                  }`}
                >
                  {a}
                </button>
              ))}
            </div>
          </div>

          {/* Optional BYOK LLM Configuration */}
          <div className="p-4 rounded-xl bg-white/[0.03] border border-white/10 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <Cpu className="w-4 h-4 text-orange-400" />
              LLM Provider Override (Optional — defaults to server .env)
            </div>
            <div className="grid sm:grid-cols-3 gap-2.5">
              <select
                value={localLlm.provider}
                onChange={(e) =>
                  setLocalLlm({ ...localLlm, provider: e.target.value as LlmOverrideConfig['provider'] })
                }
                className="px-3 py-2 rounded-xl bg-[#1c202c] border border-white/10 text-xs text-white"
              >
                <option value="auto">Auto (.env)</option>
                <option value="google">Google Gemini</option>
                <option value="openai">OpenAI</option>
                <option value="groq">Groq</option>
                <option value="openrouter">OpenRouter</option>
              </select>
              <input
                type="password"
                placeholder="API Key (optional BYOK)"
                value={localLlm.apiKey}
                onChange={(e) => setLocalLlm({ ...localLlm, apiKey: e.target.value })}
                className="px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs text-white"
              />
              <input
                placeholder="Model override (e.g. gemini-2.5-flash)"
                value={localLlm.model}
                onChange={(e) => setLocalLlm({ ...localLlm, model: e.target.value })}
                className="px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs text-white"
              />
            </div>
          </div>

          {msg && (
            <div className="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs">
              {msg}
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="w-full py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-sm font-medium cursor-pointer"
          >
            {saving ? 'Saving...' : 'Save Profile & Settings'}
          </button>
        </form>

        {/* External MCP Client Connection Details */}
        <div className="p-4 rounded-xl bg-[#0e1118] border border-white/10 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold text-white">
              <KeyRound className="w-4 h-4 text-emerald-400" />
              Connect External MCP Clients (Claude Desktop / Cursor / MCP Inspector)
            </div>
            <button
              type="button"
              onClick={() => copyText('config', mcpClientConfig)}
              className="text-xs text-orange-300 hover:text-orange-200 flex items-center gap-1 cursor-pointer"
            >
              {copiedKey === 'config' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'config' ? 'Copied JSON' : 'Copy JSON'}
            </button>
          </div>
          <div className="flex items-center justify-between gap-2 text-xs bg-white/5 px-3 py-2 rounded-lg">
            <span className="text-zinc-400">Endpoint:</span>
            <code className="text-emerald-300 font-mono truncate">{mcpEndpoint}</code>
          </div>
          <div className="flex items-center justify-between gap-2 text-xs bg-white/5 px-3 py-2 rounded-lg">
            <span className="text-zinc-400">Bearer Token:</span>
            <code className="text-orange-300 font-mono truncate">{token}</code>
            <button
              type="button"
              onClick={() => copyText('token', token)}
              className="text-zinc-300 hover:text-white shrink-0 cursor-pointer"
            >
              {copiedKey === 'token' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </div>
          <pre className="p-3 rounded-lg bg-black/50 text-[11px] text-zinc-300 overflow-x-auto">
            {mcpClientConfig}
          </pre>
        </div>
      </div>
    </div>
  );
}
