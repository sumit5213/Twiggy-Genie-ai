export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  budget: number;
}

export interface CartItem {
  id: string;
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  restaurant_name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
}

export interface CartSummary {
  user_id: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_city: string | null;
  restaurant_is_open: boolean | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  eta_minutes: number | null;
  exceeds_budget: boolean;
  requires_high_value_confirm: boolean;
}

export interface OrderRecord {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  status: OrderStatus;
  status_history: Array<{
    status: OrderStatus;
    timestamp: string;
    note: string;
  }>;
  created_at: string;
  updated_at: string;
}

export interface ToolTrace {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  result?: unknown;
  isError?: boolean;
  durationMs?: number;
  phase?: 'start' | 'finish';
}

export interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant' | 'order_event';
  content: string;
  toolCalls?: ToolTrace[];
  orderUpdate?: OrderRecord;
  usage?: {
    totalTokens?: number;
    latencyMs?: number;
    provider?: string;
    modelId?: string;
    costUsd?: number;
  };
  createdAt: string;
}

export interface UserPreferences {
  total_orders: number;
  favorite_restaurants: Array<{ restaurant_id: string; restaurant_name: string; count: number }>;
  favorite_dishes: Array<{
    dish_id: string;
    dish_name: string;
    restaurant_name: string;
    count: number;
  }>;
  average_spice_level: number | null;
}

export interface ProfilePayload {
  user: UserProfile;
  preferences: UserPreferences;
  context: {
    city_weather: string;
    weather_suggestion: string;
    time_context: { period: string; suggestion: string };
  };
  mcp_config: {
    endpoint: string;
    bearer_token: string;
  };
}

export interface LlmOverrideConfig {
  provider: 'auto' | 'google' | 'openai' | 'groq' | 'openrouter';
  apiKey: string;
  model: string;
}
