'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CloudRain,
  Compass,
  LogOut,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  UtensilsCrossed,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AuthGate } from '@/components/AuthGate';
import { BrowseRestaurantsModal } from '@/components/BrowseRestaurantsModal';
import { CartAndOrderPanel } from '@/components/CartAndOrderPanel';
import { ProfileAndMcpModal } from '@/components/ProfileAndMcpModal';
import { ToolTracePanel } from '@/components/ToolTracePanel';
import { apiFetch } from '@/lib/api';
import {
  CartSummary,
  ChatMessageItem,
  LlmOverrideConfig,
  OrderRecord,
  ProfilePayload,
  ToolTrace,
  UserProfile,
} from '@/lib/types';

function formatSimpleMarkdown(text: string): React.ReactNode {
  return text.split('\n').map((line, i) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((seg, j) => {
      if (seg.startsWith('**') && seg.endsWith('**')) {
        return (
          <strong key={j} className="font-semibold text-white">
            {seg.slice(2, -2)}
          </strong>
        );
      }
      if (seg.startsWith('`') && seg.endsWith('`')) {
        return (
          <code key={j} className="px-1 py-0.5 rounded bg-white/10 text-orange-300 text-xs">
            {seg.slice(1, -1)}
          </code>
        );
      }
      return seg;
    });
    return (
      <p key={i} className={i > 0 ? 'mt-1.5' : ''}>
        {parts}
      </p>
    );
  });
}

export default function HomePage() {
  const [token, setToken] = useState<string | null>(null);
  const [profilePayload, setProfilePayload] = useState<ProfilePayload | null>(null);
  const [cart, setCart] = useState<CartSummary | null>(null);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [llmServerConfigured, setLlmServerConfigured] = useState<boolean>(true);
  const [llmOverride, setLlmOverride] = useState<LlmOverrideConfig>({
    provider: 'auto',
    apiKey: '',
    model: '',
  });

  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showBrowseModal, setShowBrowseModal] = useState(false);
  const [listening, setListening] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    const savedToken = localStorage.getItem('twiggy_token');
    if (savedToken) setToken(savedToken);
    const savedLlm = sessionStorage.getItem('twiggy_llm_override');
    if (savedLlm) {
      try {
        setLlmOverride(JSON.parse(savedLlm));
      } catch {
        // ignore
      }
    }
    fetch('/api/health')
      .then((r) => r.json())
      .then((d) => setLlmServerConfigured(Boolean(d.llm_configured)))
      .catch(() => {});
  }, []);

  const loadWorkspaceData = useCallback(async (authToken: string) => {
    try {
      const [prof, cartRes, ordRes, histRes] = await Promise.all([
        apiFetch<ProfilePayload>('/api/profile', { token: authToken }),
        apiFetch<{ cart: CartSummary }>('/api/cart', { token: authToken }),
        apiFetch<{ orders: OrderRecord[] }>('/api/orders', { token: authToken }),
        apiFetch<{
          messages: Array<{
            id: string;
            role: 'user' | 'assistant';
            content: string;
            tool_calls: ToolTrace[];
            created_at: string;
          }>;
        }>('/api/chat/history', { token: authToken }),
      ]);
      setProfilePayload(prof);
      setCart(cartRes.cart);
      setOrders(ordRes.orders);
      setMessages(
        histRes.messages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          toolCalls: m.tool_calls,
          createdAt: m.created_at,
        }))
      );
    } catch {
      localStorage.removeItem('twiggy_token');
      setToken(null);
      setProfilePayload(null);
    }
  }, []);

  useEffect(() => {
    if (token) {
      loadWorkspaceData(token);
    }
  }, [token, loadWorkspaceData]);

  // G3: Live Order Tracking SSE pushed directly into the chat & tracker
  useEffect(() => {
    if (!token) return;
    const es = new EventSource(`/api/orders/stream?token=${encodeURIComponent(token)}`);
    es.addEventListener('order_update', (evt) => {
      try {
        const order = JSON.parse((evt as MessageEvent).data) as OrderRecord;
        setOrders((prev) => {
          const exists = prev.some((o) => o.id === order.id);
          if (exists) return prev.map((o) => (o.id === order.id ? order : o));
          return [order, ...prev];
        });
        const latestNote =
          order.status_history[order.status_history.length - 1]?.note ??
          `Order ${order.id} is now ${order.status}`;
        setMessages((prev) => [
          ...prev,
          {
            id: `ord_evt_${order.id}_${order.status}_${Date.now()}`,
            role: 'order_event',
            content: latestNote,
            orderUpdate: order,
            createdAt: order.updated_at,
          },
        ]);
      } catch {
        // ignore parse error
      }
    });
    return () => {
      es.close();
    };
  }, [token]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streaming]);

  const handleAuth = (newToken: string, _user: UserProfile) => {
    localStorage.setItem('twiggy_token', newToken);
    setToken(newToken);
  };

  const handleLogout = () => {
    localStorage.removeItem('twiggy_token');
    setToken(null);
    setProfilePayload(null);
    setMessages([]);
    setCart(null);
    setOrders([]);
  };

  const refreshOrders = useCallback(async () => {
    if (!token) return;
    const res = await apiFetch<{ orders: OrderRecord[] }>('/api/orders', { token });
    setOrders(res.orders);
  }, [token]);

  const speakText = (text: string) => {
    if (!speakReplies || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const clean = text.replace(/[*`#]/g, '');
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = 'en-IN';
    utter.rate = 1.05;
    window.speechSynthesis.speak(utter);
  };

  const sendMessage = async (textOverride?: string) => {
    const content = (textOverride ?? input).trim();
    if (!content || !token || streaming) return;

    setInput('');
    setStreaming(true);

    const userMsg: ChatMessageItem = {
      id: `user_${Date.now()}`,
      role: 'user',
      content,
      createdAt: new Date().toISOString(),
    };
    const assistantId = `asst_${Date.now()}`;
    const assistantPlaceholder: ChatMessageItem = {
      id: assistantId,
      role: 'assistant',
      content: '',
      toolCalls: [],
      createdAt: new Date().toISOString(),
    };

    const historyForApi = [
      ...messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .slice(-14)
        .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content })),
      { role: 'user' as const, content },
    ];

    setMessages((prev) => [...prev, userMsg, assistantPlaceholder]);

    try {
      const llmPayload =
        llmOverride.apiKey.trim() || llmOverride.provider !== 'auto' || llmOverride.model.trim()
          ? {
              provider: llmOverride.provider,
              apiKey: llmOverride.apiKey.trim() || undefined,
              model: llmOverride.model.trim() || undefined,
            }
          : undefined;

      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          messages: historyForApi,
          session_id: 'default',
          llm: llmPayload,
        }),
      });

      if (!res.ok || !res.body) {
        throw new Error(`Chat request failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalReply = '';

      const processBlock = (block: string) => {
        const lines = block.split('\n');
        let eventName = 'message';
        const dataLines: string[] = [];
        for (const l of lines) {
          if (l.startsWith('event:')) eventName = l.slice(6).trim();
          else if (l.startsWith('data:')) dataLines.push(l.slice(5).trim());
        }
        if (dataLines.length === 0) return;
        const data = JSON.parse(dataLines.join('\n'));

        if (eventName === 'tool_event') {
          const evt = data as ToolTrace;
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId) return m;
              const existing = m.toolCalls ?? [];
              const idx = existing.findIndex((t) => t.toolCallId === evt.toolCallId);
              const nextTraces =
                idx >= 0
                  ? existing.map((t, i) => (i === idx ? { ...t, ...evt } : t))
                  : [...existing, evt];
              return { ...m, toolCalls: nextTraces };
            })
          );
        } else if (eventName === 'text_delta') {
          finalReply += data.text || '';
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, content: finalReply } : m))
          );
        } else if (eventName === 'cart_update') {
          setCart(data.cart);
        } else if (eventName === 'done') {
          if (data.cart) setCart(data.cart);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: data.reply ?? finalReply,
                    toolCalls: data.traces ?? m.toolCalls,
                    usage: data.usage,
                  }
                : m
            )
          );
          if (data.reply) speakText(data.reply);
          refreshOrders();
        } else if (eventName === 'error') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, content: `⚠️ ${data.message || 'Agent encountered an error.'}` }
                : m
            )
          );
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';
        for (const p of parts) {
          if (p.trim()) processBlock(p);
        }
      }
      if (buffer.trim()) processBlock(buffer);
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: `⚠️ ${err instanceof Error ? err.message : 'Failed to reach Genie'}`,
              }
            : m
        )
      );
    } finally {
      setStreaming(false);
    }
  };

  const clearChat = async () => {
    if (!token) return;
    await apiFetch('/api/chat/history?session_id=default', { method: 'DELETE', token });
    setMessages([]);
  };

  const toggleVoiceInput = () => {
    if (typeof window === 'undefined') return;
    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      alert('Speech recognition is not supported in this browser (try Chrome or Edge).');
      return;
    }
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e: any) => {
      const transcript = e.results?.[0]?.[0]?.transcript;
      if (transcript) {
        setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
      }
      setListening(false);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  // Detect whether the last assistant turn produced an unplaced preview_order
  const pendingPreviewPrompt = useMemo(() => {
    const lastAsst = [...messages].reverse().find((m) => m.role === 'assistant');
    if (!lastAsst?.toolCalls) return null;
    const hasPlaced = lastAsst.toolCalls.some((t) => t.toolName === 'place_order' && !t.isError);
    if (hasPlaced) return null;
    const prevCall = [...lastAsst.toolCalls]
      .reverse()
      .find((t) => t.toolName === 'preview_order' && !t.isError);
    if (!prevCall || !prevCall.result || typeof prevCall.result !== 'object') return null;
    const r = prevCall.result as { total?: number; requires_high_value_confirm?: boolean };
    if (typeof r.total !== 'number') return null;
    return {
      total: r.total,
      highValue: Boolean(r.requires_high_value_confirm || r.total > 2000),
    };
  }, [messages]);

  if (!token) {
    return <AuthGate onAuthenticated={handleAuth} />;
  }

  const user = profilePayload?.user;
  const prefs = profilePayload?.preferences;
  const ctx = profilePayload?.context;

  const quickChips: Array<{ label: string; prompt: string }> = [
    ...(prefs && prefs.favorite_dishes.length > 0
      ? [
          {
            label: `Usual from ${prefs.favorite_dishes[0].restaurant_name}?`,
            prompt: `Order my usual ${prefs.favorite_dishes[0].dish_name} from ${prefs.favorite_dishes[0].restaurant_name}`,
          },
        ]
      : []),
    {
      label: 'Spicy under ₹300 in 30m',
      prompt: 'Order something spicy under 300 that arrives in 30 minutes',
    },
    {
      label: 'Kuch teekha 300 ke andar (Hinglish)',
      prompt: 'Kuch teekha 300 ke andar bhejo jo 30 min me aa jaye',
    },
    {
      label: 'Office 10 items (>₹2,000 test)',
      prompt: 'Order 10 paneer dishes for the office',
    },
  ];

  const needsApiKeyWarning = !llmServerConfigured && !llmOverride.apiKey.trim();

  return (
    <div className="h-screen flex flex-col bg-[#0c0e14] overflow-hidden">
      {/* Top Header */}
      <header className="h-14 px-5 border-b border-white/10 bg-[#11141d] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center text-white font-bold text-sm shadow-lg shadow-orange-500/20">
            T
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-bold text-white text-sm tracking-tight">Twiggy Genie</span>
              {user && (
                <span className="text-xs text-zinc-400 hidden sm:inline">
                  · {user.city}
                </span>
              )}
            </div>
            {ctx && (
              <div className="text-[11px] text-zinc-400 hidden md:flex items-center gap-1.5">
                <CloudRain className="w-3 h-3 text-sky-400" />
                <span>{ctx.city_weather}</span>
                <span>·</span>
                <span>{ctx.time_context.period}</span>
              </div>
            )}
          </div>
        </div>

        {user && (
          <div className="hidden lg:flex items-center gap-1.5 text-xs">
            <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5" /> {user.diet}
            </span>
            {user.allergens.map((a) => (
              <span
                key={a}
                className="px-2.5 py-1 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-300"
              >
                no {a}
              </span>
            ))}
            <span className="px-2.5 py-1 rounded-full bg-white/5 border border-white/10 text-zinc-300">
              Budget ₹{user.budget}
            </span>
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowBrowseModal(true)}
            className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-zinc-200 flex items-center gap-1.5 cursor-pointer"
          >
            <UtensilsCrossed className="w-3.5 h-3.5 text-orange-400" />
            <span className="hidden sm:inline">Menus</span>
          </button>
          <button
            type="button"
            onClick={() => setShowProfileModal(true)}
            className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-zinc-200 flex items-center gap-1.5 cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5 text-orange-400" />
            <span className="hidden sm:inline">Profile &amp; MCP</span>
          </button>
          <button
            type="button"
            onClick={clearChat}
            title="Clear conversation"
            className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-300 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleLogout}
            title="Sign out"
            className="p-2 rounded-xl bg-white/5 hover:bg-rose-500/20 border border-white/10 text-zinc-300 hover:text-rose-300 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {needsApiKeyWarning && (
        <div className="px-5 py-2 bg-amber-500/15 border-b border-amber-500/30 flex items-center justify-between text-xs text-amber-200">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>
              No server LLM key detected in <code>.env</code>. Add{' '}
              <code>GEMINI_API_KEY</code> / <code>OPENAI_API_KEY</code> / <code>GROQ_API_KEY</code>{' '}
              or enter a temporary key in Settings.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowProfileModal(true)}
            className="px-2.5 py-1 rounded-lg bg-amber-500/25 hover:bg-amber-500/35 text-amber-100 font-medium cursor-pointer"
          >
            Configure LLM
          </button>
        </div>
      )}

      {/* Main Split Workspace */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 grid lg:grid-cols-12 gap-4 overflow-hidden">
        {/* Left: Genie Streaming Chat */}
        <section className="lg:col-span-8 flex flex-col rounded-2xl border border-white/10 bg-[#141720] overflow-hidden">
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {messages.length === 0 && (
              <div className="my-6 max-w-xl mx-auto text-center space-y-4">
                <div className="w-12 h-12 rounded-2xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center mx-auto text-orange-400">
                  <Sparkles className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-xl font-semibold text-white">
                    Hi {user?.name?.split(' ')[0] ?? 'there'}! What are you craving in {user?.city ?? 'town'}?
                  </h2>
                  <p className="text-xs text-zinc-400 mt-1">
                    {ctx?.weather_suggestion ??
                      'Tell me your cravings, budget, or time limit — I use the same MCP tools with hard diet & allergen guardrails.'}
                  </p>
                </div>
                <div className="flex flex-wrap justify-center gap-2 pt-2">
                  {quickChips.map((chip) => (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={() => sendMessage(chip.prompt)}
                      className="px-3 py-1.5 rounded-full bg-white/[0.04] hover:bg-orange-500/15 border border-white/10 hover:border-orange-500/40 text-xs text-zinc-200 transition cursor-pointer"
                    >
                      <Compass className="w-3 h-3 inline mr-1.5 text-orange-400" />
                      {chip.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => {
              if (m.role === 'order_event' && m.orderUpdate) {
                return (
                  <div
                    key={m.id}
                    className="mx-auto max-w-lg rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2 text-emerald-200">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <div>
                        <span className="font-semibold">{m.orderUpdate.id}</span> ·{' '}
                        <span className="font-mono text-emerald-300">{m.orderUpdate.status}</span> —{' '}
                        {m.content}
                      </div>
                    </div>
                  </div>
                );
              }

              const isUser = m.role === 'user';
              return (
                <div key={m.id} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[85%] ${isUser ? 'items-end' : 'items-start'} flex flex-col`}>
                    {!isUser && m.toolCalls && m.toolCalls.length > 0 && (
                      <div className="w-full">
                        <ToolTracePanel traces={m.toolCalls} />
                      </div>
                    )}
                    <div
                      className={`px-4 py-3 rounded-2xl text-sm leading-relaxed ${
                        isUser
                          ? 'bg-orange-500 text-white rounded-br-sm'
                          : 'bg-[#1b1f2c] border border-white/10 text-zinc-200 rounded-bl-sm'
                      }`}
                    >
                      {m.content ? (
                        formatSimpleMarkdown(m.content)
                      ) : (
                        <span className="text-zinc-400 text-xs animate-pulse">
                          Genie is checking restaurants &amp; safety rules...
                        </span>
                      )}
                    </div>
                    {!isUser && m.usage && (
                      <div className="mt-1 px-1 text-[10px] text-zinc-500 font-mono">
                        {m.usage.provider}/{m.usage.modelId} · {m.usage.latencyMs}ms ·{' '}
                        {m.usage.totalTokens} tokens
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {pendingPreviewPrompt && !streaming && (
              <div className="flex justify-start">
                <button
                  type="button"
                  onClick={() =>
                    sendMessage(
                      pendingPreviewPrompt.highValue
                        ? `Yes, I confirm placing this order of ₹${pendingPreviewPrompt.total} even though it exceeds ₹2,000.`
                        : 'Yes, please place the order.'
                    )
                  }
                  className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold shadow-lg shadow-emerald-500/20 cursor-pointer"
                >
                  {pendingPreviewPrompt.highValue
                    ? `Confirm High-Value Order (₹${pendingPreviewPrompt.total} > ₹2,000)`
                    : `Yes, Confirm & Place Order (₹${pendingPreviewPrompt.total})`}
                </button>
              </div>
            )}

            <div ref={chatEndRef} />
          </div>

          {/* Chat Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="p-3 border-t border-white/10 bg-[#11141d] flex items-center gap-2"
          >
            <button
              type="button"
              onClick={toggleVoiceInput}
              title="Voice input (Speech-to-Text)"
              className={`p-2.5 rounded-xl border transition cursor-pointer ${
                listening
                  ? 'bg-rose-500/20 border-rose-500 text-rose-300 animate-pulse'
                  : 'bg-white/5 border-white/10 text-zinc-400 hover:text-white'
              }`}
            >
              {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => setSpeakReplies((s) => !s)}
              title="Toggle voice replies (Text-to-Speech)"
              className={`p-2.5 rounded-xl border transition cursor-pointer ${
                speakReplies
                  ? 'bg-orange-500/20 border-orange-500 text-orange-300'
                  : 'bg-white/5 border-white/10 text-zinc-400 hover:text-white'
              }`}
            >
              {speakReplies ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={streaming}
              placeholder='Ask Genie: "Order something spicy under ₹300 in 30 min" or "make it two"...'
              className="flex-1 px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-orange-500"
            />
            <button
              type="submit"
              disabled={streaming || !input.trim()}
              className="px-4 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white text-sm font-medium flex items-center gap-1.5 cursor-pointer"
            >
              <Send className="w-4 h-4" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </form>
        </section>

        {/* Right: Live Cart & Order Tracker */}
        <aside className="lg:col-span-4 h-full overflow-hidden">
          <CartAndOrderPanel
            token={token}
            cart={cart}
            orders={orders}
            onCartUpdated={setCart}
            onOrderPlaced={(ord) => {
              setOrders((prev) => [ord, ...prev.filter((x) => x.id !== ord.id)]);
              apiFetch<{ cart: CartSummary }>('/api/cart', { token }).then((r) => setCart(r.cart));
            }}
            onOrdersRefresh={refreshOrders}
          />
        </aside>
      </main>

      {showProfileModal && profilePayload && (
        <ProfileAndMcpModal
          token={token}
          user={profilePayload.user}
          mcpEndpoint={
            typeof window !== 'undefined'
              ? `${window.location.origin}/mcp`
              : profilePayload.mcp_config.endpoint
          }
          llmConfig={llmOverride}
          onClose={() => setShowProfileModal(false)}
          onProfileSaved={(updatedUser) =>
            setProfilePayload((prev) => (prev ? { ...prev, user: updatedUser } : prev))
          }
          onLlmConfigChange={(cfg) => {
            setLlmOverride(cfg);
            sessionStorage.setItem('twiggy_llm_override', JSON.stringify(cfg));
          }}
        />
      )}

      {showBrowseModal && user && (
        <BrowseRestaurantsModal
          token={token}
          user={user}
          onClose={() => setShowBrowseModal(false)}
          onCartUpdated={setCart}
        />
      )}
    </div>
  );
}
