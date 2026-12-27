'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { Plus, RefreshCw, Users } from 'lucide-react';
import { apiFetch } from '@/lib/api';

export default function GroupOrderPage() {
  const params = useParams<{ code: string }>();
  const code = params.code;
  const [name, setName] = useState('Friend');
  const [data, setData] = useState<{ group: any; menu: any[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const res = await apiFetch<{ group: any; menu: any[] }>(`/api/group-orders/${code}`);
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Group order not found');
    }
  };

  useEffect(() => {
    load();
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [code]);

  const addDish = async (dishId: string) => {
    setBusy(true);
    try {
      const res = await apiFetch<{ group: any }>(`/api/group-orders/${code}/items`, {
        method: 'POST',
        body: JSON.stringify({ contributor_name: name || 'Friend', dish_id: dishId, quantity: 1 }),
      });
      setData((prev) => (prev ? { ...prev, group: res.group } : prev));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add item');
    } finally {
      setBusy(false);
    }
  };

  if (error && !data) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 text-rose-300 text-sm">
        {error}
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 text-zinc-400 text-sm">
        Loading group order...
      </div>
    );
  }

  return (
    <div className="min-h-screen p-6 max-w-5xl mx-auto space-y-6">
      <div className="rounded-2xl border border-white/10 bg-[#141720] p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs text-indigo-300 mb-1">
            <Users className="w-4 h-4" /> Twiggy Group Order · Code {data.group.share_code}
          </div>
          <h1 className="text-2xl font-bold text-white">{data.group.restaurant_name}</h1>
          <p className="text-xs text-zinc-400">
            Hosted by {data.group.host_name} in {data.group.city} · Host will import &amp; checkout
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">Your Name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 text-sm text-white"
            />
          </div>
          <button
            type="button"
            onClick={load}
            className="mt-5 p-2 rounded-xl bg-white/5 hover:bg-white/10 text-zinc-300 cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="grid md:grid-cols-12 gap-6">
        <div className="md:col-span-7 space-y-2.5">
          <h2 className="text-sm font-semibold text-white">Restaurant Menu</h2>
          <div className="grid sm:grid-cols-2 gap-2.5">
            {data.menu.map((d) => (
              <div
                key={d.id}
                className="p-3 rounded-xl border border-white/10 bg-[#141720] flex flex-col justify-between gap-2"
              >
                <div>
                  <div className="flex justify-between gap-2 text-xs font-medium text-white">
                    <span>{d.name}</span>
                    <span className="text-orange-300">₹{d.price}</span>
                  </div>
                  <div className="text-[11px] text-zinc-400 mt-1">
                    {d.veg_type} {d.allergens.length > 0 ? `· Allergens: ${d.allergens.join(', ')}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => addDish(d.id)}
                  className="py-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-medium flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add as {name || 'Friend'}
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="md:col-span-5 rounded-2xl border border-white/10 bg-[#141720] p-4 h-fit">
          <h2 className="text-sm font-semibold text-white mb-3">
            Group Basket ({data.group.items.length} items · ₹{data.group.total})
          </h2>
          {data.group.items.length === 0 ? (
            <div className="text-xs text-zinc-500 py-6 text-center">
              No dishes added yet. Add yours from the menu!
            </div>
          ) : (
            <div className="space-y-2">
              {data.group.items.map((it: any) => (
                <div
                  key={it.id}
                  className="flex items-center justify-between text-xs p-2 rounded-lg bg-white/[0.03]"
                >
                  <div>
                    <div className="text-white font-medium">
                      {it.quantity}x {it.dish_name}
                    </div>
                    <div className="text-[11px] text-indigo-300">Added by {it.contributor_name}</div>
                  </div>
                  <span className="text-zinc-300">₹{it.line_total}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
