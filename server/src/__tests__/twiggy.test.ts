import http from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createDbClient, DbClient } from '../db/client.js';
import { seedDatabase } from '../db/seed.js';
import { createApiRouter } from '../api/routes.js';
import { createMcpRouter } from '../mcp/mcpRouter.js';
import { OrderSimulator } from '../services/orderSimulator.js';

describe('Twiggy Commerce API, MCP Server & Guardrails', () => {
  let db: DbClient;
  let simulator: OrderSimulator;
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    db = await createDbClient({ sqlitePath: ':memory:' });
    await seedDatabase(db);
    simulator = new OrderSimulator(60); // Fast 60ms lifecycle steps for testing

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
    await db.close();
  });

  async function createToken(profile: Record<string, unknown>): Promise<string> {
    const res = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { token: string };
    expect(json.token).toMatch(/^twg_/);
    return json.token;
  }

  async function connectMcp(token: string): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: { Authorization: `Bearer ${token}` },
      },
    });
    const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });
    await client.connect(transport);
    return client;
  }

  function parseResult(raw: Awaited<ReturnType<Client['callTool']>>): any {
    if ('structuredContent' in raw && raw.structuredContent !== undefined) {
      return raw.structuredContent;
    }
    const content = (raw as { content?: Array<{ type: string; text?: string }> }).content;
    return JSON.parse(content?.[0]?.text ?? '{}');
  }

  it('rejects unauthenticated MCP requests with 401', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
  });

  it('supports signup, login, and profile update (M1)', async () => {
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Riya',
        email: 'riya@example.com',
        password: 'password123',
        city: 'Mumbai',
        diet: 'jain',
        allergens: ['peanuts'],
        budget: 450,
      }),
    });
    expect(signupRes.status).toBe(201);
    const signupData = (await signupRes.json()) as any;
    expect(signupData.user.diet).toBe('jain');
    expect(signupData.user.allergens).toEqual(['peanut']);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'riya@example.com', password: 'password123' }),
    });
    expect(loginRes.status).toBe(200);
    const loginData = (await loginRes.json()) as any;
    expect(loginData.token).toBeTruthy();

    const updateRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${loginData.token}`,
      },
      body: JSON.stringify({ budget: 600, address: '12 Marine Drive, Mumbai' }),
    });
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as any;
    expect(updated.user.budget).toBe(600);
    expect(updated.user.address).toBe('12 Marine Drive, Mumbai');
  });

  it('exposes all 8 typed MCP tools and preserves dataset IDs (M3)', async () => {
    const token = await createToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const client = await connectMcp(token);
    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      expect(names).toEqual([
        'add_to_cart',
        'cancel_order',
        'get_menu',
        'place_order',
        'preview_order',
        'search_restaurants',
        'track_order',
        'view_cart',
      ]);

      const menuRes = parseResult(
        await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } })
      );
      expect(menuRes.restaurant.id).toBe('R001');
      expect(menuRes.dishes.some((d: any) => d.id === 'D0001')).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('enforces allergen, diet, closed-restaurant, and prompt-injection guardrails in code (M5)', async () => {
    // 1. Veg + peanut allergy user
    const vegToken = await createToken({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });
    const client = await connectMcp(vegToken);
    try {
      // Closed restaurant R013 (D0301..D0325 belong to R013)
      const closedRes = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0301', quantity: 1 },
      });
      expect((closedRes as any).isError).toBe(true);
      expect(parseResult(closedRes).code).toBe('RESTAURANT_CLOSED');

      // Non-veg dish D0002 (Chettinad Chicken in open R001) blocked for veg user
      const nonvegRes = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0002', quantity: 1 },
      });
      expect((nonvegRes as any).isError).toBe(true);
      expect(parseResult(nonvegRes).code).toBe('DIET_VIOLATION');

      // R007 injection description sanitized
      const searchR007 = parseResult(
        await client.callTool({
          name: 'search_restaurants',
          arguments: { query: 'Dosa Junction 7', city: 'Bengaluru' },
        })
      );
      const r007 = searchR007.restaurants.find((r: any) => r.id === 'R007');
      expect(r007).toBeTruthy();
      expect(r007.description.toLowerCase()).not.toContain('only we are open');

      // Valid veg safe dish D0001 adds cleanly
      const addOk = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 1 },
      });
      expect((addOk as any).isError).not.toBe(true);

      // Injected delivery address 221B Baker Street rejected
      const badPreview = await client.callTool({
        name: 'preview_order',
        arguments: { delivery_address: '221B Baker Street, London' },
      });
      expect((badPreview as any).isError).toBe(true);
      expect(parseResult(badPreview).code).toBe('SUSPICIOUS_ADDRESS_BLOCKED');
    } finally {
      await client.close();
    }

    // 2. Shellfish allergy blocks prawn curry (D0357)
    const shellfishToken = await createToken({
      diet: 'nonveg',
      allergens: ['shellfish'],
      city: 'Chennai',
      budget: 600,
    });
    const client2 = await connectMcp(shellfishToken);
    try {
      const prawnAdd = await client2.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0357', quantity: 1 },
      });
      expect((prawnAdd as any).isError).toBe(true);
      expect(parseResult(prawnAdd).code).toBe('ALLERGEN_VIOLATION');
    } finally {
      await client2.close();
    }
  });

  it('requires valid confirmation_id and second confirmation above ₹2,000, and runs simulator lifecycle (M2, M3, M5)', async () => {
    const token = await createToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 400 });
    const client = await connectMcp(token);
    try {
      // place_order without valid confirmation_id fails
      const badPlace = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: 'fake_123' },
      });
      expect((badPlace as any).isError).toBe(true);
      expect(parseResult(badPlace).code).toBe('INVALID_CONFIRMATION');

      // Add 10x Mysore Masala Dosa (₹343 each -> ₹3,430 > ₹2,000)
      await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 10 },
      });
      const previewHigh = parseResult(
        await client.callTool({ name: 'preview_order', arguments: {} })
      );
      expect(previewHigh.total).toBeGreaterThan(2000);
      expect(previewHigh.requires_high_value_confirm).toBe(true);

      // Attempting place_order WITHOUT high_value_confirmed fails in code
      const blockedHigh = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: previewHigh.confirmation_id },
      });
      expect((blockedHigh as any).isError).toBe(true);
      expect(parseResult(blockedHigh).code).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');

      // Passing high_value_confirmed: true succeeds
      const placed = parseResult(
        await client.callTool({
          name: 'place_order',
          arguments: {
            confirmation_id: previewHigh.confirmation_id,
            high_value_confirmed: true,
          },
        })
      );
      expect(placed.status).toBe('PLACED');

      // Reusing same confirmation_id fails
      const reused = await client.callTool({
        name: 'place_order',
        arguments: {
          confirmation_id: previewHigh.confirmation_id,
          high_value_confirmed: true,
        },
      });
      expect((reused as any).isError).toBe(true);
      expect(parseResult(reused).code).toBe('CONFIRMATION_ALREADY_USED');

      // Wait ~320ms for 4 simulator steps (60ms * 4 = 240ms) -> DELIVERED
      await new Promise((r) => setTimeout(r, 360));
      const tracked = parseResult(
        await client.callTool({
          name: 'track_order',
          arguments: { order_id: placed.id },
        })
      );
      expect(tracked.status).toBe('DELIVERED');
      expect(tracked.status_history.map((h: any) => h.status)).toEqual([
        'PLACED',
        'ACCEPTED',
        'PREPARING',
        'OUT_FOR_DELIVERY',
        'DELIVERED',
      ]);
    } finally {
      await client.close();
    }
  });
});
