export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export type VegType = 'veg' | 'egg' | 'nonveg';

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
  is_eval: boolean;
  created_at: string;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface CartItemWithDish {
  id: string;
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  restaurant_name: string;
  veg_type: VegType;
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
  items: CartItemWithDish[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  eta_minutes: number | null;
  exceeds_budget: boolean;
  requires_high_value_confirm: boolean;
}

export interface OrderPreview {
  confirmation_id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: CartItemWithDish[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  exceeds_budget: boolean;
  requires_high_value_confirm: boolean;
  high_value_confirmed: boolean;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface StatusHistoryEntry {
  status: OrderStatus;
  timestamp: string;
  note: string;
}

export interface OrderRecord {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: CartItemWithDish[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  status: OrderStatus;
  status_history: StatusHistoryEntry[];
  created_at: string;
  updated_at: string;
}

export interface GroupOrderRecord {
  id: string;
  share_code: string;
  host_user_id: string;
  host_name: string;
  restaurant_id: string;
  restaurant_name: string;
  city: string;
  status: 'OPEN' | 'LOCKED' | 'ORDERED';
  items: Array<{
    id: string;
    contributor_name: string;
    dish_id: string;
    dish_name: string;
    veg_type: VegType;
    allergens: string[];
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  total: number;
  created_at: string;
}
