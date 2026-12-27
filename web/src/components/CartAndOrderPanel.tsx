'use client';

import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Copy,
  MapPin,
  Minus,
  Package,
  Plus,
  ShoppingBag,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { CartSummary, OrderRecord } from '@/lib/types';

interface CartAndOrderPanelProps {
  token: string;
  cart: CartSummary | null;
  orders: OrderRecord[];
  onCartUpdated: (cart: CartSummary) => void;
  onOrderPlaced: (order: OrderRecord) => void;
  onOrdersRefresh: () => void;
}

const STEPS: Array<{ key: OrderRecord['status']; label: string }> = [
  { key: 'PLACED', label: 'Placed' },
  { key: 'ACCEPTED', label: 'Accepted' },
  { key: 'PREPARING', label: 'Preparing' },
  { key: 'OUT_FOR_DELIVERY', label: 'Out for Delivery' },
  { key: 'DELIVERED', label: 'Delivered' },
];

export function CartAndOrderPanel({
  token,
  cart,
  orders,
  onCartUpdated,
  onOrderPlaced,
  onOrdersRefresh,
}: CartAndOrderPanelProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    confirmation_id: string;
    total: number;
    requires_high_value_confirm: boolean;
    eta_minutes: number;
    delivery_address: string;
  } | null>(null);
  const [highValueAck, setHighValueAck] = useState(false);
  const [groupShareCode, setGroupShareCode] = useState<string | null>(null);
  const [copiedGroup, setCopiedGroup] = useState(false);

  const updateQty = async (dishId: string, quantity: number) => {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const res = await apiFetch<{ cart: CartSummary }>('/api/cart/items', {
        method: 'POST',
        token,
        body: JSON.stringify({ dish_id: dishId, quantity, mode: 'set' }),
      });
      onCartUpdated(res.cart);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update cart');
    } finally {
      setBusy(false);
    }
  };

  const clearCart = async () => {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const res = await apiFetch<{ cart: CartSummary }>('/api/cart', {
        method: 'DELETE',
        token,
      });
      onCartUpdated(res.cart);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear cart');
    } finally {
      setBusy(false);
    }
  };

  const handlePreview = async () => {
    setBusy(true);
    setError(null);
    setHighValueAck(false);
    try {
      const res = await apiFetch<{ preview: any }>('/api/orders/preview', {
        method: 'POST',
        token,
        body: JSON.stringify({}),
      });
      setPreview(res.preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preview failed');
    } finally {
      setBusy(false);
    }
  };

  const handlePlaceOrder = async () => {
    if (!preview) return;
    if (preview.requires_high_value_confirm && !highValueAck) {
      setError('Please check the confirmation box because total exceeds ₹2,000.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ order: OrderRecord }>('/api/orders', {
        method: 'POST',
        token,
        body: JSON.stringify({
          confirmation_id: preview.confirmation_id,
          high_value_confirmed: preview.requires_high_value_confirm ? highValueAck : undefined,
        }),
      });
      setPreview(null);
      setHighValueAck(false);
      onOrderPlaced(res.order);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to place order');
    } finally {
      setBusy(false);
    }
  };

  const startGroupOrder = async () => {
    if (!cart?.restaurant_id) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ group: { share_code: string } }>('/api/group-orders', {
        method: 'POST',
        token,
        body: JSON.stringify({ restaurant_id: cart.restaurant_id }),
      });
      setGroupShareCode(res.group.share_code);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start group order');
    } finally {
      setBusy(false);
    }
  };

  const mergeGroupOrder = async () => {
    if (!groupShareCode) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch('/api/group-orders/' + groupShareCode + '/merge', {
        method: 'POST',
        token,
      });
      const cartRes = await apiFetch<{ cart: CartSummary }>('/api/cart', { token });
      onCartUpdated(cartRes.cart);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Merge failed');
    } finally {
      setBusy(false);
    }
  };

  const cancelActiveOrder = async (orderId: string) => {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/orders/${orderId}/cancel`, {
        method: 'POST',
        token,
        body: JSON.stringify({ reason: 'Cancelled from tracker' }),
      });
      onOrdersRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancel failed');
    } finally {
      setBusy(false);
    }
  };

  const activeOrder = orders.find((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED') ?? orders[0];

  return (
    <div className="h-full flex flex-col gap-4 overflow-y-auto pr-0.5">
      {/* Live Cart Panel */}
      <div className="rounded-2xl border border-white/10 bg-[#141720] p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <ShoppingBag className="w-4 h-4 text-orange-400" />
            <h2 className="font-semibold text-sm text-white">Live Cart</h2>
            {cart && cart.item_count > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[11px] bg-orange-500/20 text-orange-300 font-medium">
                {cart.item_count} item{cart.item_count === 1 ? '' : 's'}
              </span>
            )}
          </div>
          {cart && cart.items.length > 0 && (
            <button
              type="button"
              onClick={clearCart}
              disabled={busy}
              className="text-xs text-zinc-400 hover:text-rose-400 flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> Clear
            </button>
          )}
        </div>

        {!cart || cart.items.length === 0 ? (
          <div className="py-6 text-center text-xs text-zinc-500 border border-dashed border-white/10 rounded-xl">
            Your cart is empty. Ask Genie to search dishes or browse restaurants!
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-white/[0.03] border border-white/10">
              <div>
                <div className="text-xs font-medium text-white">{cart.restaurant_name}</div>
                <div className="text-[11px] text-zinc-400">{cart.restaurant_city}</div>
              </div>
              {cart.eta_minutes && (
                <div className="flex items-center gap-1 text-xs text-emerald-300">
                  <Clock className="w-3.5 h-3.5" />
                  {cart.eta_minutes} min
                </div>
              )}
            </div>

            <div className="space-y-2 max-h-56 overflow-y-auto">
              {cart.items.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-white/[0.02] border border-white/5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          item.veg_type === 'veg'
                            ? 'bg-emerald-400'
                            : item.veg_type === 'egg'
                              ? 'bg-amber-400'
                              : 'bg-rose-400'
                        }`}
                      />
                      <span className="text-xs font-medium text-white truncate">
                        {item.dish_name}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      ₹{item.unit_price} · Spice {item.spice_level}/5
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => updateQty(item.dish_id, item.quantity - 1)}
                      className="w-6 h-6 rounded-lg bg-white/5 hover:bg-white/10 flex items-center justify-center text-zinc-300 cursor-pointer"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="w-5 text-center text-xs font-mono text-white">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => updateQty(item.dish_id, item.quantity + 1)}
                      className="w-6 h-6 rounded-lg bg-white/5 hover:bg-white/10 flex items-center justify-center text-zinc-300 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <div className="w-12 text-right text-xs font-medium text-white">
                      ₹{item.line_total}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-2 border-t border-white/10 space-y-1 text-xs">
              <div className="flex justify-between text-zinc-400">
                <span>Subtotal</span>
                <span>₹{cart.subtotal}</span>
              </div>
              <div className="flex justify-between text-zinc-400">
                <span>Delivery fee {cart.subtotal >= 499 ? '(Free ≥₹499)' : ''}</span>
                <span>₹{cart.delivery_fee}</span>
              </div>
              <div className="flex justify-between text-zinc-400">
                <span>Taxes (5%)</span>
                <span>₹{cart.taxes}</span>
              </div>
              <div className="flex justify-between text-sm font-semibold text-white pt-1">
                <span>Total</span>
                <span>₹{cart.total}</span>
              </div>
            </div>

            {cart.exceeds_budget && (
              <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[11px] flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                Exceeds your default budget.
              </div>
            )}

            {cart.requires_high_value_confirm && (
              <div className="p-2 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-[11px] flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                High-value order (&gt; ₹2,000): requires explicit second confirmation.
              </div>
            )}

            {preview ? (
              <div className="p-3 rounded-xl bg-orange-500/10 border border-orange-500/30 space-y-2">
                <div className="text-xs font-semibold text-orange-300">
                  Order Preview Ready ({preview.confirmation_id.slice(0, 14)}...)
                </div>
                <div className="text-[11px] text-zinc-300 flex items-start gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-orange-400 shrink-0 mt-0.5" />
                  <span>{preview.delivery_address}</span>
                </div>
                {preview.requires_high_value_confirm && (
                  <label className="flex items-start gap-2 text-[11px] text-rose-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={highValueAck}
                      onChange={(e) => setHighValueAck(e.target.checked)}
                      className="mt-0.5 accent-orange-500"
                    />
                    <span>I explicitly confirm placing this order over ₹2,000 (₹{preview.total}).</span>
                  </label>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handlePlaceOrder}
                    className="flex-1 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold cursor-pointer"
                  >
                    Place Order (₹{preview.total})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreview(null)}
                    className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-zinc-300 text-xs cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handlePreview}
                  className="flex-1 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold transition cursor-pointer"
                >
                  Preview Order
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={startGroupOrder}
                  title="Start a shared Group Order link for friends"
                  className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-200 text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <Users className="w-3.5 h-3.5 text-orange-400" /> Group
                </button>
              </div>
            )}

            {groupShareCode && (
              <div className="p-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-indigo-300 font-medium">
                    Group Link Ready ({groupShareCode})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const url = `${window.location.origin}/group/${groupShareCode}`;
                      navigator.clipboard.writeText(url);
                      setCopiedGroup(true);
                      setTimeout(() => setCopiedGroup(false), 2000);
                    }}
                    className="text-indigo-200 hover:text-white flex items-center gap-1 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" /> {copiedGroup ? 'Copied!' : 'Copy Link'}
                  </button>
                </div>
                <div className="flex gap-2">
                  <a
                    href={`/group/${groupShareCode}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] underline text-indigo-300"
                  >
                    Open friend link ↗
                  </a>
                  <button
                    type="button"
                    onClick={mergeGroupOrder}
                    className="ml-auto px-2 py-1 rounded-lg bg-indigo-500 hover:bg-indigo-600 text-white text-[11px] cursor-pointer"
                  >
                    Import Friends&apos; Items
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="mt-2 p-2 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">
            {error}
          </div>
        )}
      </div>

      {/* Live Order Tracker */}
      <div className="rounded-2xl border border-white/10 bg-[#141720] p-4 flex-1">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <Package className="w-4 h-4 text-emerald-400" />
            <h2 className="font-semibold text-sm text-white">Live Order Tracker</h2>
          </div>
          {activeOrder && (
            <span className="text-[11px] font-mono text-zinc-400">{activeOrder.id}</span>
          )}
        </div>

        {!activeOrder ? (
          <div className="py-6 text-center text-xs text-zinc-500 border border-dashed border-white/10 rounded-xl">
            No orders yet. Once you confirm an order, live simulator updates appear here and in chat!
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs">
              <div>
                <div className="font-medium text-white">{activeOrder.restaurant_name}</div>
                <div className="text-[11px] text-zinc-400">
                  {activeOrder.items.map((i) => `${i.quantity}x ${i.dish_name}`).join(', ')} · ₹
                  {activeOrder.total}
                </div>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                  activeOrder.status === 'DELIVERED'
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : activeOrder.status === 'CANCELLED'
                      ? 'bg-rose-500/20 text-rose-300'
                      : 'bg-orange-500/20 text-orange-300'
                }`}
              >
                {activeOrder.status}
              </span>
            </div>

            {activeOrder.status !== 'CANCELLED' ? (
              <div className="space-y-1.5 pt-1">
                {STEPS.map((st, idx) => {
                  const currentIdx = STEPS.findIndex((s) => s.key === activeOrder.status);
                  const done = idx <= currentIdx;
                  const current = idx === currentIdx;
                  return (
                    <div key={st.key} className="flex items-center gap-2.5 text-xs">
                      <div
                        className={`w-4 h-4 rounded-full flex items-center justify-center shrink-0 ${
                          done
                            ? 'bg-emerald-500 text-white'
                            : 'bg-white/5 border border-white/15 text-zinc-600'
                        }`}
                      >
                        {done && <CheckCircle2 className="w-3 h-3" />}
                      </div>
                      <span
                        className={
                          current
                            ? 'text-white font-medium'
                            : done
                              ? 'text-zinc-300'
                              : 'text-zinc-500'
                        }
                      >
                        {st.label}
                      </span>
                      {current && activeOrder.status !== 'DELIVERED' && (
                        <span className="ml-auto text-[10px] text-orange-300 animate-pulse">
                          Live
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs flex items-center gap-2">
                <XCircle className="w-4 h-4 shrink-0" />
                Order was cancelled.
              </div>
            )}

            {['PLACED', 'ACCEPTED', 'PREPARING'].includes(activeOrder.status) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => cancelActiveOrder(activeOrder.id)}
                className="w-full py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-xs font-medium cursor-pointer"
              >
                Cancel Order
              </button>
            )}
          </div>
        )}

        {orders.length > 1 && (
          <div className="mt-4 pt-3 border-t border-white/10">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 mb-2">
              Order History ({orders.length})
            </div>
            <div className="space-y-1.5 max-h-32 overflow-y-auto">
              {orders.slice(1, 5).map((o) => (
                <div
                  key={o.id}
                  className="flex items-center justify-between text-[11px] text-zinc-400"
                >
                  <span className="truncate max-w-[170px]">
                    {o.restaurant_name} · ₹{o.total}
                  </span>
                  <span className="font-mono text-zinc-500">{o.status}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
