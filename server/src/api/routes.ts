import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { assertNoDbError, DbClient } from '../db/client.js';
import {
  createEvalUserToken,
  getUserByToken,
  loginUser,
  signupUser,
  updateUserProfile,
} from '../services/authService.js';
import {
  addToCart,
  cancelOrder,
  clearCart,
  CommerceError,
  getMenu,
  getUserPreferenceSummary,
  listOrders,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from '../services/commerceService.js';
import {
  addGroupOrderItem,
  createGroupOrder,
  getGroupOrder,
  mergeGroupOrderToHostCart,
} from '../services/groupOrderService.js';
import { OrderSimulator } from '../services/orderSimulator.js';
import { UserProfile } from '../types.js';
import { CITY_PRESETS, getTimeOfDayContext } from '../utils/cities.js';

export interface AuthedRequest extends Request {
  user?: UserProfile;
  authToken?: string;
}

function getBearerOrQueryToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (authHeader) {
    const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (m?.[1]) return m[1].trim();
  }
  const qToken = req.query.token;
  if (typeof qToken === 'string' && qToken.trim()) {
    return qToken.trim();
  }
  return undefined;
}

export function createApiRouter(
  db: DbClient,
  simulator: OrderSimulator,
  options: {
    onChatRoute?: (req: AuthedRequest, res: Response) => Promise<void>;
    getMcpBaseUrl: () => string;
  }
): Router {
  const router = Router();

  const requireAuth = async (req: AuthedRequest, res: Response, next: NextFunction) => {
    const token = getBearerOrQueryToken(req);
    const user = await getUserByToken(db, token);
    if (!user || !token) {
      res.status(401).json({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
      return;
    }
    req.user = user;
    req.authToken = token;
    next();
  };

  const handleErr = (res: Response, err: unknown) => {
    if (err instanceof CommerceError) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
        details: err.details ?? null,
      });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({
        error: 'Validation error',
        code: 'VALIDATION_ERROR',
        details: err.issues,
      });
      return;
    }
    console.error('API Error:', err);
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Internal server error',
      code: 'INTERNAL_ERROR',
    });
  };

  // Health & Metadata
  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'twiggy-commerce-mcp',
      database: 'supabase',
      llm_provider: 'groq',
      cities: Object.keys(CITY_PRESETS),
      time_context: getTimeOfDayContext(),
      llm_configured: Boolean(process.env.GROQ_API_KEY?.trim()),
    });
  });

  // REQUIRED CONTRACT: POST /api/eval/token
  router.post('/eval/token', async (req, res) => {
    try {
      const schema = z.object({
        diet: z.string().optional(),
        allergens: z.array(z.string()).optional(),
        city: z.string().optional(),
        budget: z.number().optional(),
        address: z.string().optional(),
      });
      const input = schema.parse(req.body ?? {});
      const { token, user } = await createEvalUserToken(db, input);
      res.status(201).json({
        token,
        user_id: user.id,
        profile: {
          diet: user.diet,
          allergens: user.allergens,
          city: user.city,
          address: user.address,
          budget: user.budget,
        },
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // M1 Auth & Profile
  router.post('/auth/signup', async (req, res) => {
    try {
      const schema = z.object({
        name: z.string().min(1),
        email: z.string().email(),
        password: z.string().min(4),
        city: z.string().optional(),
        address: z.string().optional(),
        diet: z.string().optional(),
        allergens: z.array(z.string()).optional(),
        budget: z.number().optional(),
      });
      const body = schema.parse(req.body);
      const { token, user } = await signupUser(db, body);
      res.status(201).json({ token, user });
    } catch (err) {
      if (err instanceof Error && err.message === 'EMAIL_EXISTS') {
        res.status(409).json({ error: 'Email already registered', code: 'EMAIL_EXISTS' });
        return;
      }
      handleErr(res, err);
    }
  });

  router.post('/auth/login', async (req, res) => {
    try {
      const schema = z.object({
        email: z.string().email(),
        password: z.string().min(1),
      });
      const body = schema.parse(req.body);
      const { token, user } = await loginUser(db, body.email, body.password);
      res.json({ token, user });
    } catch (err) {
      if (err instanceof Error && err.message === 'INVALID_CREDENTIALS') {
        res.status(401).json({ error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
        return;
      }
      handleErr(res, err);
    }
  });

  router.get('/profile', requireAuth, async (req: AuthedRequest, res) => {
    const user = req.user!;
    const preferences = await getUserPreferenceSummary(db, user.id);
    const cityInfo = CITY_PRESETS[user.city] ?? CITY_PRESETS.Bengaluru;
    res.json({
      user,
      preferences,
      context: {
        city_weather: cityInfo.weather,
        weather_suggestion: cityInfo.weatherSuggestion,
        time_context: getTimeOfDayContext(),
      },
      mcp_config: {
        endpoint: `${options.getMcpBaseUrl()}/mcp`,
        bearer_token: req.authToken,
      },
    });
  });

  router.put('/profile', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const schema = z.object({
        name: z.string().min(1).optional(),
        city: z.string().optional(),
        address: z.string().min(3).optional(),
        lat: z.number().optional(),
        lng: z.number().optional(),
        diet: z.string().optional(),
        allergens: z.array(z.string()).optional(),
        budget: z.number().min(50).optional(),
      });
      const patch = schema.parse(req.body);
      const user = await updateUserProfile(db, req.user!.id, patch);
      res.json({ user });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // M2 Commerce API
  router.get('/restaurants', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const q = req.query;
      const result = await searchRestaurants(db, req.user!, {
        city: typeof q.city === 'string' ? q.city : undefined,
        query: typeof q.query === 'string' ? q.query : undefined,
        cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
        veg_only: q.veg_only === 'true',
        max_price: q.max_price ? Number(q.max_price) : undefined,
        max_eta_minutes: q.max_eta_minutes ? Number(q.max_eta_minutes) : undefined,
        min_rating: q.min_rating ? Number(q.min_rating) : undefined,
        min_spice: q.min_spice ? Number(q.min_spice) : undefined,
        max_spice: q.max_spice ? Number(q.max_spice) : undefined,
        include_closed: q.include_closed === 'true',
        limit: q.limit ? Number(q.limit) : undefined,
      });
      res.json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.get('/restaurants/:id/menu', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const q = req.query;
      const result = await getMenu(db, req.user!, {
        restaurant_id: String(req.params.id),
        query: typeof q.query === 'string' ? q.query : undefined,
        max_price: q.max_price ? Number(q.max_price) : undefined,
        min_spice: q.min_spice ? Number(q.min_spice) : undefined,
        max_spice: q.max_spice ? Number(q.max_spice) : undefined,
        include_unsafe: q.include_unsafe === 'true',
      });
      res.json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.get('/cart', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const cart = await viewCart(db, req.user!);
      res.json({ cart });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/cart/items', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const schema = z.object({
        dish_id: z.string().min(1),
        quantity: z.number().int().min(0).max(50).optional(),
        mode: z.enum(['add', 'set']).optional(),
        replace_cart: z.boolean().optional(),
      });
      const body = schema.parse(req.body);
      const result = await addToCart(db, req.user!, body);
      res.json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.delete('/cart', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const cart = await clearCart(db, req.user!);
      res.json({ cart });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/orders/preview', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const schema = z.object({
        delivery_address: z.string().optional(),
        high_value_confirmed: z.boolean().optional(),
      });
      const body = schema.parse(req.body ?? {});
      const preview = await previewOrder(db, req.user!, body);
      res.json({ preview });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/orders', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const schema = z.object({
        confirmation_id: z.string().min(1),
        high_value_confirmed: z.boolean().optional(),
      });
      const body = schema.parse(req.body);
      const order = await placeOrder(db, simulator, req.user!, body);
      res.status(201).json({ order });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.get('/orders', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const orders = await listOrders(db, req.user!);
      res.json({ orders });
    } catch (err) {
      handleErr(res, err);
    }
  });

  // G3: Live order tracking SSE stream for all user orders
  router.get('/orders/stream', requireAuth, async (req: AuthedRequest, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

    const unsub = simulator.onUserOrderUpdate(req.user!.id, (order) => {
      res.write(`event: order_update\ndata: ${JSON.stringify(order)}\n\n`);
    });

    const keepAlive = setInterval(() => {
      res.write(': ping\n\n');
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsub();
    });
  });

  router.get('/orders/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const order = await trackOrder(db, req.user!, String(req.params.id));
      res.json({ order });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/orders/:id/cancel', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
      const result = await cancelOrder(db, simulator, req.user!, String(req.params.id), reason);
      res.json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Bonus: Group Orders (shared link where friends can view restaurant menu & add dishes)
  router.post('/group-orders', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const schema = z.object({ restaurant_id: z.string().min(1) });
      const { restaurant_id } = schema.parse(req.body);
      const group = await createGroupOrder(db, req.user!, restaurant_id);
      res.status(201).json({ group });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.get('/group-orders/:code', async (req, res) => {
    try {
      const group = await getGroupOrder(db, String(req.params.code));
      const { data: dishes, error } = await db
        .from('dishes')
        .select('id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating')
        .eq('restaurant_id', group.restaurant_id)
        .order('rating', { ascending: false });
      assertNoDbError(error, 'group-orders menu');
      res.json({
        group,
        menu: (dishes ?? []).map((d: any) => ({
          ...d,
          jain_friendly: Boolean(d.jain_friendly),
          allergens: JSON.parse(d.allergens_json || '[]'),
        })),
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/group-orders/:code/items', async (req, res) => {
    try {
      const schema = z.object({
        contributor_name: z.string().min(1),
        dish_id: z.string().min(1),
        quantity: z.number().int().min(1).max(20).optional(),
      });
      const body = schema.parse(req.body);
      const group = await addGroupOrderItem(db, String(req.params.code), body);
      res.json({ group });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/group-orders/:code/merge', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const result = await mergeGroupOrderToHostCart(db, req.user!, String(req.params.code));
      res.json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  // Chat history & Genie streaming chat
  router.get('/chat/history', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id : 'default';
      const { data: rows, error } = await db
        .from('chat_messages')
        .select('id, role, content, tool_calls_json, created_at')
        .eq('user_id', req.user!.id)
        .eq('session_id', sessionId)
        .order('created_at', { ascending: true })
        .limit(100);
      assertNoDbError(error, 'chat history');
      res.json({
        messages: (rows ?? []).map((r: any) => ({
          id: r.id,
          role: r.role,
          content: r.content,
          tool_calls: JSON.parse(r.tool_calls_json || '[]'),
          created_at: r.created_at,
        })),
      });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.delete('/chat/history', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id : 'default';
      const { error } = await db
        .from('chat_messages')
        .delete()
        .eq('user_id', req.user!.id)
        .eq('session_id', sessionId);
      assertNoDbError(error, 'delete chat history');
      res.json({ ok: true });
    } catch (err) {
      handleErr(res, err);
    }
  });

  router.post('/chat', requireAuth, async (req: AuthedRequest, res) => {
    if (!options.onChatRoute) {
      res.status(501).json({ error: 'Chat agent not configured' });
      return;
    }
    await options.onChatRoute(req, res);
  });

  return router;
}
