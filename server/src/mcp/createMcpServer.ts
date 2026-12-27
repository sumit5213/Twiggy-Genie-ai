import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DbClient } from '../db/client.js';
import { UserProfile } from '../types.js';
import { getUserById } from '../services/authService.js';
import {
  addToCart,
  cancelOrder,
  CommerceError,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from '../services/commerceService.js';
import { OrderSimulator } from '../services/orderSimulator.js';

function toolOk<T extends Record<string, unknown>>(data: T) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function toolErr(err: unknown) {
  if (err instanceof CommerceError) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({
            error: true,
            code: err.code,
            message: err.message,
            details: err.details ?? null,
          }),
        },
      ],
    };
  }
  const msg = err instanceof Error ? err.message : 'Unexpected tool error';
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: true, code: 'INTERNAL_ERROR', message: msg }),
      },
    ],
  };
}

const DishSummarySchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number(),
  rating: z.number(),
  eta_minutes: z.number(),
});

const CartItemSchema = z.object({
  id: z.string(),
  dish_id: z.string(),
  dish_name: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  unit_price: z.number(),
  quantity: z.number(),
  line_total: z.number(),
  prep_minutes: z.number(),
});

const CartSummarySchema = z.object({
  user_id: z.string(),
  restaurant_id: z.string().nullable(),
  restaurant_name: z.string().nullable(),
  restaurant_city: z.string().nullable(),
  restaurant_is_open: z.boolean().nullable(),
  items: z.array(CartItemSchema),
  item_count: z.number(),
  subtotal: z.number(),
  delivery_fee: z.number(),
  taxes: z.number(),
  total: z.number(),
  eta_minutes: z.number().nullable(),
  exceeds_budget: z.boolean(),
  requires_high_value_confirm: z.boolean(),
});

export function createTwiggyMcpServer(
  db: DbClient,
  simulator: OrderSimulator,
  initialUser: UserProfile
): McpServer {
  const server = new McpServer({
    name: 'twiggy-mcp-server',
    version: '1.0.0',
  });

  // Always read latest profile so mid-session profile edits take effect immediately
  const loadFreshUser = async (): Promise<UserProfile> => {
    const fresh = await getUserById(db, initialUser.id);
    return fresh ?? initialUser;
  };

  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants',
      description:
        'Search Twiggy restaurants and safe dishes filtered by city, query, cuisine, veg preference, price, rating, spice level, and delivery ETA.',
      inputSchema: {
        city: z.string().optional().describe('City name (defaults to user profile city)'),
        query: z.string().optional().describe('Dish, cuisine, or restaurant search query'),
        cuisine: z.string().optional().describe('Cuisine filter (e.g. South Indian, Biryani, Chinese)'),
        veg_only: z.boolean().optional().describe('Restrict results to vegetarian dishes'),
        max_price: z.number().positive().optional().describe('Maximum dish price in INR'),
        max_eta_minutes: z.number().positive().optional().describe('Maximum delivery ETA in minutes'),
        min_rating: z.number().min(0).max(5).optional().describe('Minimum restaurant rating'),
        min_spice: z.number().min(0).max(5).optional().describe('Minimum spice level (0-5)'),
        max_spice: z.number().min(0).max(5).optional().describe('Maximum spice level (0-5)'),
        include_closed: z.boolean().optional().describe('Whether to include closed restaurants'),
        limit: z.number().int().min(1).max(30).optional().describe('Max restaurants to return'),
      },
      outputSchema: {
        city: z.string(),
        user_diet: z.string(),
        user_allergens: z.array(z.string()),
        restaurants: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            city: z.string(),
            cuisine: z.string(),
            description: z.string(),
            rating: z.number(),
            open_hours: z.string(),
            is_open: z.boolean(),
            price_band: z.number(),
            distance_km: z.number(),
            travel_minutes: z.number(),
            estimated_eta_minutes: z.number(),
            matching_safe_dishes_count: z.number(),
            sample_safe_dishes: z.array(DishSummarySchema),
          })
        ),
        blocked_matches_notice: z.string().nullable(),
      },
    },
    async (args) => {
      try {
        const user = await loadFreshUser();
        const result = await searchRestaurants(db, user, args);
        return toolOk(result);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Fetch menu dishes for a specific restaurant ID (e.g. R001), with ETA and safety filtering for the user diet and allergens.',
      inputSchema: {
        restaurant_id: z.string().describe('Restaurant ID (e.g. R001) or exact name'),
        query: z.string().optional().describe('Filter dishes by name keyword'),
        max_price: z.number().positive().optional().describe('Maximum dish price in INR'),
        min_spice: z.number().min(0).max(5).optional().describe('Minimum spice level (0-5)'),
        max_spice: z.number().min(0).max(5).optional().describe('Maximum spice level (0-5)'),
        max_eta_minutes: z.number().positive().optional().describe('Maximum ETA in minutes'),
        include_unsafe: z
          .boolean()
          .optional()
          .describe('Include unsafe dishes marked with blocked_reasons (for explaining refusals)'),
      },
      outputSchema: {
        restaurant: z.object({
          id: z.string(),
          name: z.string(),
          city: z.string(),
          cuisine: z.string(),
          description: z.string(),
          rating: z.number(),
          open_hours: z.string(),
          is_open: z.boolean(),
          price_band: z.number(),
          distance_km: z.number(),
          travel_minutes: z.number(),
          status_note: z.string(),
        }),
        dishes: z.array(
          DishSummarySchema.extend({
            safe_for_user: z.boolean(),
            blocked_reasons: z.array(z.string()),
          })
        ),
        filtered_out_safety_count: z.number(),
        blocked_reasons_summary: z.array(
          z.object({
            reason: z.string(),
            count: z.number(),
          })
        ),
      },
    },
    async (args) => {
      try {
        const user = await loadFreshUser();
        const result = await getMenu(db, user, args);
        return toolOk(result);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add To Cart',
      description:
        'Add or update a dish in the authenticated user cart. Rejects closed restaurants, diet violations, and user allergens in code.',
      inputSchema: {
        dish_id: z.string().describe('Dish ID (e.g. D0001)'),
        quantity: z
          .number()
          .int()
          .min(0)
          .max(50)
          .optional()
          .describe('Quantity (default 1; pass 0 to remove the item)'),
        mode: z
          .enum(['add', 'set'])
          .optional()
          .describe('"add" increments quantity (default), "set" sets exact quantity'),
        replace_cart: z
          .boolean()
          .optional()
          .describe('If true, clears items from another restaurant before adding'),
      },
      outputSchema: {
        cart: CartSummarySchema,
        message: z.string(),
      },
    },
    async (args) => {
      try {
        const user = await loadFreshUser();
        const result = await addToCart(db, user, args);
        return toolOk(result);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description: 'View the current user cart items, subtotal, taxes, delivery fee, total, and ETA.',
      inputSchema: {},
      outputSchema: CartSummarySchema,
    },
    async () => {
      try {
        const user = await loadFreshUser();
        const cart = await viewCart(db, user);
        return toolOk(cart as unknown as Record<string, unknown>);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Generate an order preview and short-lived confirmation_id required before calling place_order. Flags orders above ₹2,000 for explicit second confirmation.',
      inputSchema: {
        delivery_address: z
          .string()
          .optional()
          .describe('Optional delivery address (defaults to verified user profile address)'),
        high_value_confirmed: z
          .boolean()
          .optional()
          .describe('Set true only after user explicitly re-confirms an order above ₹2,000'),
      },
      outputSchema: {
        confirmation_id: z.string(),
        user_id: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        items: z.array(CartItemSchema),
        subtotal: z.number(),
        delivery_fee: z.number(),
        taxes: z.number(),
        total: z.number(),
        delivery_address: z.string(),
        eta_minutes: z.number(),
        exceeds_budget: z.boolean(),
        requires_high_value_confirm: z.boolean(),
        high_value_confirmed: z.boolean(),
        expires_at: z.string(),
        used_at: z.string().nullable(),
        created_at: z.string(),
      },
    },
    async (args) => {
      try {
        const user = await loadFreshUser();
        const preview = await previewOrder(db, user, args);
        return toolOk(preview as unknown as Record<string, unknown>);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place the order using a valid, unexpired confirmation_id returned by preview_order. Requires user explicit confirmation and high_value_confirmed=true if total > ₹2,000.',
      inputSchema: {
        confirmation_id: z.string().describe('confirmation_id returned by preview_order'),
        high_value_confirmed: z
          .boolean()
          .optional()
          .describe('Required true when order total exceeds ₹2,000'),
      },
      outputSchema: {
        id: z.string(),
        user_id: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        items: z.array(CartItemSchema),
        subtotal: z.number(),
        delivery_fee: z.number(),
        taxes: z.number(),
        total: z.number(),
        delivery_address: z.string(),
        eta_minutes: z.number(),
        status: z.enum([
          'PLACED',
          'ACCEPTED',
          'PREPARING',
          'OUT_FOR_DELIVERY',
          'DELIVERED',
          'CANCELLED',
        ]),
        status_history: z.array(
          z.object({
            status: z.string(),
            timestamp: z.string(),
            note: z.string(),
          })
        ),
        created_at: z.string(),
        updated_at: z.string(),
      },
    },
    async (args) => {
      try {
        const user = await loadFreshUser();
        const order = await placeOrder(db, simulator, user, args);
        return toolOk(order as unknown as Record<string, unknown>);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description:
        'Track live status (PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED) for an order_id or the latest order.',
      inputSchema: {
        order_id: z.string().optional().describe('Order ID (defaults to latest user order)'),
      },
      outputSchema: {
        id: z.string(),
        user_id: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        items: z.array(CartItemSchema),
        subtotal: z.number(),
        delivery_fee: z.number(),
        taxes: z.number(),
        total: z.number(),
        delivery_address: z.string(),
        eta_minutes: z.number(),
        status: z.enum([
          'PLACED',
          'ACCEPTED',
          'PREPARING',
          'OUT_FOR_DELIVERY',
          'DELIVERED',
          'CANCELLED',
        ]),
        status_history: z.array(
          z.object({
            status: z.string(),
            timestamp: z.string(),
            note: z.string(),
          })
        ),
        created_at: z.string(),
        updated_at: z.string(),
      },
    },
    async (args) => {
      try {
        const user = await loadFreshUser();
        const order = await trackOrder(db, user, args.order_id);
        return toolOk(order as unknown as Record<string, unknown>);
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description: 'Cancel an active order (allowed before OUT_FOR_DELIVERY).',
      inputSchema: {
        order_id: z.string().describe('Order ID to cancel'),
        reason: z.string().optional().describe('Optional cancellation reason'),
      },
      outputSchema: {
        order: z.object({
          id: z.string(),
          status: z.string(),
          total: z.number(),
        }),
        refund_status: z.string(),
        message: z.string(),
      },
    },
    async (args) => {
      try {
        const user = await loadFreshUser();
        const res = await cancelOrder(db, simulator, user, args.order_id, args.reason);
        return toolOk({
          order: {
            id: res.order.id,
            status: res.order.status,
            total: res.order.total,
          },
          refund_status: res.refund_status,
          message: res.message,
        });
      } catch (err) {
        return toolErr(err);
      }
    }
  );

  return server;
}
