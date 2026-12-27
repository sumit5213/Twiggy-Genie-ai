import { EventEmitter } from 'node:events';
import { DbClient } from '../db/client.js';
import { OrderRecord, OrderStatus, StatusHistoryEntry } from '../types.js';

export const ORDER_TRANSITIONS: Array<{
  status: OrderStatus;
  note: string;
}> = [
  { status: 'ACCEPTED', note: 'Restaurant accepted your order and assigned a chef.' },
  { status: 'PREPARING', note: 'Your dishes are being freshly cooked and packed.' },
  { status: 'OUT_FOR_DELIVERY', note: 'Delivery partner picked up your order and is on the way.' },
  { status: 'DELIVERED', note: 'Order delivered! Enjoy your meal.' },
];

export class OrderSimulator {
  private emitter = new EventEmitter();
  private timers = new Map<string, NodeJS.Timeout>();
  private stepMs: number;

  constructor(stepMs?: number) {
    this.stepMs = stepMs ?? Number(process.env.ORDER_SIM_STEP_MS ?? 6000);
    this.emitter.setMaxListeners(200);
  }

  onOrderUpdate(
    orderId: string,
    listener: (order: OrderRecord) => void
  ): () => void {
    const channel = `order:${orderId}`;
    this.emitter.on(channel, listener);
    return () => this.emitter.off(channel, listener);
  }

  onUserOrderUpdate(
    userId: string,
    listener: (order: OrderRecord) => void
  ): () => void {
    const channel = `user:${userId}`;
    this.emitter.on(channel, listener);
    return () => this.emitter.off(channel, listener);
  }

  emitOrder(order: OrderRecord): void {
    this.emitter.emit(`order:${order.id}`, order);
    this.emitter.emit(`user:${order.user_id}`, order);
  }

  scheduleLifecycle(db: DbClient, orderId: string): void {
    if (this.stepMs <= 0) return;
    this.clearTimer(orderId);
    this.scheduleNextStep(db, orderId, 0);
  }

  private scheduleNextStep(db: DbClient, orderId: string, stepIndex: number): void {
    if (stepIndex >= ORDER_TRANSITIONS.length) return;
    const timer = setTimeout(async () => {
      try {
        const row = await db.queryOne<{
          id: string;
          user_id: string;
          restaurant_id: string;
          restaurant_name: string;
          items_json: string;
          subtotal: number;
          delivery_fee: number;
          taxes: number;
          total: number;
          delivery_address: string;
          eta_minutes: number;
          status: OrderStatus;
          status_history_json: string;
          created_at: string;
          updated_at: string;
        }>('SELECT * FROM orders WHERE id = ?', [orderId]);

        if (!row || row.status === 'CANCELLED' || row.status === 'DELIVERED') {
          this.clearTimer(orderId);
          return;
        }

        const next = ORDER_TRANSITIONS[stepIndex];
        const history: StatusHistoryEntry[] = JSON.parse(row.status_history_json || '[]');
        const now = new Date().toISOString();
        history.push({
          status: next.status,
          timestamp: now,
          note: next.note,
        });

        await db.execute(
          `UPDATE orders SET status = ?, status_history_json = ?, updated_at = ? WHERE id = ?`,
          [next.status, JSON.stringify(history), now, orderId]
        );

        const updated: OrderRecord = {
          id: row.id,
          user_id: row.user_id,
          restaurant_id: row.restaurant_id,
          restaurant_name: row.restaurant_name,
          items: JSON.parse(row.items_json || '[]'),
          subtotal: Number(row.subtotal),
          delivery_fee: Number(row.delivery_fee),
          taxes: Number(row.taxes),
          total: Number(row.total),
          delivery_address: row.delivery_address,
          eta_minutes: Number(row.eta_minutes),
          status: next.status,
          status_history: history,
          created_at: row.created_at,
          updated_at: now,
        };

        this.emitOrder(updated);
        this.scheduleNextStep(db, orderId, stepIndex + 1);
      } catch {
        this.clearTimer(orderId);
      }
    }, this.stepMs);

    // Unref so tests/CLI scripts don't hang waiting for timers
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this.timers.set(orderId, timer);
  }

  clearTimer(orderId: string): void {
    const existing = this.timers.get(orderId);
    if (existing) {
      clearTimeout(existing);
      this.timers.delete(orderId);
    }
  }

  stopAll(): void {
    for (const t of this.timers.values()) {
      clearTimeout(t);
    }
    this.timers.clear();
  }
}
