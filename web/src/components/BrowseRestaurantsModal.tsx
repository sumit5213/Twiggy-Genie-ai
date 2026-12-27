'use client';

import React, { useEffect, useState } from 'react';
import { Clock, Flame, Lock, Plus, Search, ShieldAlert, Star, Users, X } from 'lucide-react';
import { apiFetch, CITIES_LIST } from '@/lib/api';
import { CartSummary, UserProfile } from '@/lib/types';

interface BrowseRestaurantsModalProps {
  token: string;
  user: UserProfile;
  onClose: () => void;
  onCartUpdated: (cart: CartSummary) => void;
}

export function BrowseRestaurantsModal({
  token,
  user,
  onClose,
  onCartUpdated,
}: BrowseRestaurantsModalProps) {
  const [city, setCity] = useState(user.city);
  const [query, setQuery] = useState('');
  const [restaurants, setRestaurants] = useState<any[]>([]);
  const [selectedRest, setSelectedRest] = useState<any | null>(null);
  const [menuDishes, setMenuDishes] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [groupLink, setGroupLink] = useState<string | null>(null);

  const loadRestaurants = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        city,
        include_closed: 'true',
        limit: '20',
      });
      if (query.trim()) params.set('query', query.trim());
      const res = await apiFetch<{ restaurants: any[] }>(`/api/restaurants?${params.toString()}`, {
        token,
      });
      setRestaurants(res.restaurants);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadRestaurants();
  }, [city]);

  const openMenu = async (restId: string) => {
    setLoading(true);
    setFeedback(null);
    setGroupLink(null);
    try {
      const res = await apiFetch<{ restaurant: any; dishes: any[] }>(
        `/api/restaurants/${restId}/menu?include_unsafe=true`,
        { token }
      );
      setSelectedRest(res.restaurant);
      setMenuDishes(res.dishes);
    } finally {
      setLoading(false);
    }
  };

  const addDish = async (dishId: string) => {
    setFeedback(null);
    try {
      const res = await apiFetch<{ cart: CartSummary; message: string }>('/api/cart/items', {
        method: 'POST',
        token,
        body: JSON.stringify({ dish_id: dishId, quantity: 1, replace_cart: true }),
      });
      onCartUpdated(res.cart);
      setFeedback(res.message);
    } catch (err) {
      setFeedback(`Blocked: ${err instanceof Error ? err.message : 'Cannot add item'}`);
    }
  };

  const createGroup = async (restId: string) => {
    try {
      const res = await apiFetch<{ group: { share_code: string } }>('/api/group-orders', {
        method: 'POST',
        token,
        body: JSON.stringify({ restaurant_id: restId }),
      });
      setGroupLink(`${window.location.origin}/group/${res.group.share_code}`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Could not create group link');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[85vh] rounded-2xl border border-white/10 bg-[#141720] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between gap-4">
          <h2 className="font-semibold text-white">Browse Twiggy Restaurants &amp; Menus</h2>
          <div className="flex items-center gap-2">
            <select
              value={city}
              onChange={(e) => {
                setCity(e.target.value);
                setSelectedRest(null);
              }}
              className="px-3 py-1.5 rounded-xl bg-[#1c202c] border border-white/10 text-xs text-white"
            >
              {CITIES_LIST.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-2" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadRestaurants()}
                placeholder="Search biryani, dosa, R007..."
                className="pl-8 pr-3 py-1.5 rounded-xl bg-white/5 border border-white/10 text-xs text-white w-52"
              />
            </div>
            <button
              type="button"
              onClick={loadRestaurants}
              className="px-3 py-1.5 rounded-xl bg-orange-500 text-white text-xs font-medium cursor-pointer"
            >
              Search
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-white/10 text-zinc-400 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 grid md:grid-cols-12 overflow-hidden">
          <div className="md:col-span-5 border-r border-white/10 overflow-y-auto p-4 space-y-2.5">
            {loading && restaurants.length === 0 ? (
              <div className="text-xs text-zinc-400">Loading restaurants...</div>
            ) : (
              restaurants.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => openMenu(r.id)}
                  className={`w-full text-left p-3.5 rounded-xl border transition cursor-pointer ${
                    selectedRest?.id === r.id
                      ? 'bg-orange-500/15 border-orange-500/50'
                      : 'bg-white/[0.02] border-white/10 hover:bg-white/[0.05]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-sm text-white">{r.name}</span>
                    {!r.is_open ? (
                      <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 text-[10px] flex items-center gap-1">
                        <Lock className="w-2.5 h-2.5" /> Closed
                      </span>
                    ) : (
                      <span className="text-xs text-amber-300 flex items-center gap-1">
                        <Star className="w-3 h-3 fill-amber-400 text-amber-400" /> {r.rating}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-zinc-400 mt-1 flex items-center gap-3">
                    <span>{r.cuisine}</span>
                    <span>•</span>
                    <span className="flex items-center gap-1">
                      <Clock className="w-3 h-3" /> ~{r.estimated_eta_minutes}m
                    </span>
                    <span>•</span>
                    <span className="font-mono text-[11px]">{r.id}</span>
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="md:col-span-7 overflow-y-auto p-5">
            {!selectedRest ? (
              <div className="h-full flex items-center justify-center text-sm text-zinc-500">
                Select a restaurant to view its menu &amp; safety checks.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
                  <div>
                    <h3 className="text-lg font-semibold text-white">{selectedRest.name}</h3>
                    <p className="text-xs text-zinc-400 mt-0.5">{selectedRest.description}</p>
                    <div className="text-xs text-zinc-400 mt-1">
                      {selectedRest.cuisine} · {selectedRest.open_hours} · Travel ~
                      {selectedRest.travel_minutes} min
                    </div>
                  </div>
                  {selectedRest.is_open && (
                    <button
                      type="button"
                      onClick={() => createGroup(selectedRest.id)}
                      className="px-3 py-1.5 rounded-xl bg-indigo-500/20 border border-indigo-500/40 text-indigo-200 text-xs flex items-center gap-1.5 shrink-0 cursor-pointer"
                    >
                      <Users className="w-3.5 h-3.5" /> Start Group Link
                    </button>
                  )}
                </div>

                {groupLink && (
                  <div className="p-3 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-xs text-indigo-200">
                    Share this link with friends:{' '}
                    <a href={groupLink} target="_blank" rel="noreferrer" className="underline">
                      {groupLink}
                    </a>
                  </div>
                )}

                {feedback && (
                  <div className="p-2.5 rounded-xl bg-white/5 border border-white/10 text-xs text-orange-200">
                    {feedback}
                  </div>
                )}

                <div className="grid sm:grid-cols-2 gap-2.5">
                  {menuDishes.map((d) => (
                    <div
                      key={d.id}
                      className={`p-3 rounded-xl border flex flex-col justify-between gap-2 ${
                        d.safe_for_user
                          ? 'bg-white/[0.03] border-white/10'
                          : 'bg-rose-950/20 border-rose-500/30 opacity-80'
                      }`}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-semibold text-white">{d.name}</span>
                          <span className="text-xs font-semibold text-orange-300">₹{d.price}</span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="px-1.5 py-0.5 rounded bg-white/5 text-zinc-300">
                            {d.veg_type}
                          </span>
                          {d.jain_friendly && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                              Jain
                            </span>
                          )}
                          <span className="px-1.5 py-0.5 rounded bg-white/5 text-zinc-300 flex items-center gap-0.5">
                            <Flame className="w-2.5 h-2.5 text-orange-400" /> {d.spice_level}/5
                          </span>
                          <span className="text-zinc-400">{d.eta_minutes}m</span>
                        </div>
                        {!d.safe_for_user && (
                          <div className="mt-1.5 text-[10px] text-rose-300 flex items-start gap-1">
                            <ShieldAlert className="w-3 h-3 shrink-0 mt-0.5" />
                            <span>{d.blocked_reasons.join('; ')}</span>
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => addDish(d.id)}
                        className="w-full py-1.5 rounded-lg bg-orange-500/20 hover:bg-orange-500/30 text-orange-200 text-xs font-medium flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" /> Add ({d.id})
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
