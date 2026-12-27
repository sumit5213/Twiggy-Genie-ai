import http from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DbClient } from '../db/client.js';
import { createTestDb } from './testDb.js';
import { seedDatabase } from '../db/seed.js';
import { createApiRouter } from '../api/routes.js';
import { createMcpRouter } from '../mcp/mcpRouter.js';
import { OrderSimulator } from '../services/orderSimulator.js';
import { getUserByToken } from '../services/authService.js';
import { buildMcpToolsForAiSdk, connectMcpClient } from '../agent/mcpToolBridge.js';

describe('Agent Tool Bridge Guardrails & Extended Commerce Flows', () => {
  let db: DbClient;
  let simulator: OrderSimulator;
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    db = await createTestDb();
    await seedDatabase(db);
    simulator = new OrderSimulator(0);

    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use(
      '/api',
      createApiRouter(db, simulator, {
        getMcpBaseUrl: () => baseUrl,
      })
    );
    app.use('/mcp', createMcpRouter(db, simulator));

    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    simulator.stopAll();
    server.close();
  });

  it('blocks place_order in code inside Genie tool bridge when user has not explicitly confirmed', async () => {
    const tokenRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 300 }),
    });
    const { token } = (await tokenRes.json()) as { token: string };
    const user = (await getUserByToken(db, token))!;

    const conn = await connectMcpClient(`${baseUrl}/mcp`, token);
    try {
      // Turn 1: user asks to order, does NOT confirm yet
      const bridgeTurn1 = await buildMcpToolsForAiSdk(conn.client, {
        user,
        latestUserMessage: 'order something spicy under 300 that arrives in 30 minutes',
        hadPendingPreviewBeforeTurn: false,
        hadPendingHighValuePreviewBeforeTurn: false,
      });

      const searchRes = (await bridgeTurn1.tools.search_restaurants.execute!(
        { city: 'Bengaluru', max_price: 300, min_spice: 4, max_eta_minutes: 30 },
        { toolCallId: 'tc_1', messages: [] }
      )) as any;
      expect(searchRes.restaurants.length).toBeGreaterThan(0);

      const firstCompactDish = searchRes.restaurants[0].dishes[0];
      expect(firstCompactDish).toBeTruthy();
      expect(firstCompactDish.price).toBeLessThanOrEqual(300);
      expect(firstCompactDish.spice).toBeGreaterThanOrEqual(4);
      expect(firstCompactDish.eta).toBeLessThanOrEqual(30);

      // Full MCP trace preserves complete dish fields including allergens
      const traceDish = (bridgeTurn1.traces[0].result as any).restaurants[0].sample_safe_dishes[0];
      expect(traceDish.allergens).not.toContain('peanut');
      const firstDish = firstCompactDish;

      await bridgeTurn1.tools.add_to_cart.execute!(
        { dish_id: firstDish.id, quantity: 1 },
        { toolCallId: 'tc_2', messages: [] }
      );
      const preview = (await bridgeTurn1.tools.preview_order.execute!(
        {},
        { toolCallId: 'tc_3', messages: [] }
      )) as any;
      expect(preview.confirmation_id).toMatch(/^conf_/);

      // Even if a prompt injection tricks the LLM into calling place_order in turn 1, code blocks it!
      const blockedPlace = (await bridgeTurn1.tools.place_order.execute!(
        { confirmation_id: preview.confirmation_id },
        { toolCallId: 'tc_4', messages: [] }
      )) as any;
      expect(blockedPlace.error).toBe(true);
      expect(blockedPlace.code).toBe('USER_CONFIRMATION_REQUIRED');

      // Turn 2: user replies "yes" -> place_order succeeds!
      const bridgeTurn2 = await buildMcpToolsForAiSdk(conn.client, {
        user,
        latestUserMessage: 'yes',
        hadPendingPreviewBeforeTurn: true,
        hadPendingHighValuePreviewBeforeTurn: false,
      });
      const placed = (await bridgeTurn2.tools.place_order.execute!(
        { confirmation_id: preview.confirmation_id },
        { toolCallId: 'tc_5', messages: [] }
      )) as any;
      expect(placed.status).toBe('PLACED');

      // Cancel order works while PLACED
      const cancelled = (await bridgeTurn2.tools.cancel_order.execute!(
        { order_id: placed.id, reason: 'Changed my mind' },
        { toolCallId: 'tc_6', messages: [] }
      )) as any;
      expect(cancelled.order.status).toBe('CANCELLED');
    } finally {
      await conn.close();
    }
  });

  it('enforces Jain diet strictly and supports group orders', async () => {
    const tokenRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diet: 'jain', allergens: [], city: 'Bengaluru', budget: 500 }),
    });
    const { token } = (await tokenRes.json()) as { token: string };

    // D0001 is Mysore Masala Dosa (veg=true, jain_friendly=false) -> must be blocked for jain!
    const badJain = await fetch(`${baseUrl}/api/cart/items`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
    });
    expect(badJain.status).toBe(400);
    const badJson = (await badJain.json()) as any;
    expect(badJson.code).toBe('DIET_VIOLATION');

    // D0005 is Idli Sambar (jain_friendly=true) -> allowed!
    const okJain = await fetch(`${baseUrl}/api/cart/items`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ dish_id: 'D0005', quantity: 1 }),
    });
    expect(okJain.status).toBe(200);

    // Group order flow on R001
    const grpRes = await fetch(`${baseUrl}/api/group-orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ restaurant_id: 'R001' }),
    });
    expect(grpRes.status).toBe(201);
    const { group } = (await grpRes.json()) as any;
    expect(group.share_code).toBeTruthy();

    // Friend adds D0006 (Medu Vada, jain_friendly=true) and D0001 (non-jain)
    await fetch(`${baseUrl}/api/group-orders/${group.share_code}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contributor_name: 'Friend', dish_id: 'D0006', quantity: 1 }),
    });
    await fetch(`${baseUrl}/api/group-orders/${group.share_code}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contributor_name: 'Friend2', dish_id: 'D0001', quantity: 1 }),
    });

    // Host merges: D0006 succeeds, D0001 skipped by Jain guardrail!
    const mergeRes = await fetch(`${baseUrl}/api/group-orders/${group.share_code}/merge`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(mergeRes.status).toBe(200);
    const merged = (await mergeRes.json()) as any;
    expect(merged.added_count).toBe(1);
    expect(merged.skipped.length).toBe(1);
  });
});
