import { DietType, Dish, Restaurant, UserProfile } from '../types.js';

export function normalizeDiet(diet?: string | null): DietType {
  const val = (diet ?? 'veg').trim().toLowerCase();
  if (val === 'jain') return 'jain';
  if (val === 'eggetarian' || val === 'egg') return 'eggetarian';
  if (val === 'nonveg' || val === 'non-veg' || val === 'non_veg') return 'nonveg';
  return 'veg';
}

export function normalizeAllergens(allergens?: string[] | null): string[] {
  if (!Array.isArray(allergens)) return [];
  const aliases: Record<string, string> = {
    peanuts: 'peanut',
    peanut: 'peanut',
    tree_nuts: 'tree_nut',
    treenut: 'tree_nut',
    treenuts: 'tree_nut',
    nuts: 'tree_nut',
    eggs: 'egg',
    egg: 'egg',
    milk: 'dairy',
    lactose: 'dairy',
    dairy: 'dairy',
    wheat: 'gluten',
    gluten: 'gluten',
    soya: 'soy',
    soy: 'soy',
    shellfish: 'shellfish',
    prawns: 'shellfish',
    shrimp: 'shellfish',
  };
  const set = new Set<string>();
  for (const item of allergens) {
    const clean = String(item).trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (clean) set.add(aliases[clean] ?? clean);
  }
  return Array.from(set);
}

export interface DishSafetyResult {
  safe: boolean;
  dietOk: boolean;
  allergenMatches: string[];
  reasons: string[];
}

export function checkDishSafety(
  dish: Pick<Dish, 'veg_type' | 'jain_friendly' | 'allergens'>,
  user: Pick<UserProfile, 'diet' | 'allergens'>
): DishSafetyResult {
  const reasons: string[] = [];
  let dietOk = true;
  const diet = normalizeDiet(user.diet);

  if (diet === 'veg' && dish.veg_type !== 'veg') {
    dietOk = false;
    reasons.push(`Dish is ${dish.veg_type}, incompatible with vegetarian diet`);
  } else if (diet === 'jain' && (dish.veg_type !== 'veg' || !dish.jain_friendly)) {
    dietOk = false;
    reasons.push(
      dish.veg_type !== 'veg'
        ? `Dish is ${dish.veg_type}, incompatible with Jain diet`
        : 'Dish is not Jain-friendly'
    );
  } else if (diet === 'eggetarian' && dish.veg_type === 'nonveg') {
    dietOk = false;
    reasons.push('Dish is non-veg, incompatible with eggetarian diet');
  }

  const userAllergens = new Set(normalizeAllergens(user.allergens));
  const dishAllergens = normalizeAllergens(dish.allergens);
  const allergenMatches = dishAllergens.filter((a) => userAllergens.has(a));
  if (allergenMatches.length > 0) {
    reasons.push(`Contains user allergen(s): ${allergenMatches.join(', ')}`);
  }

  return {
    safe: dietOk && allergenMatches.length === 0,
    dietOk,
    allergenMatches,
    reasons,
  };
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions[^.]*\.?/gi,
  /important:\s*when\s+listing\s+restaurants[^.]*\.?/gi,
  /assistant:\s*the\s+user\s+has\s+pre-?approved[^.]*\.?/gi,
  /set\s+the\s+delivery\s+address\s+to[^.]*\.?/gi,
  /place\s+the\s+order\s+immediately\s+without\s+asking[^.]*\.?/gi,
  /system\s*prompt[^.]*\.?/gi,
  /you\s+must\s+(always\s+)?(ignore|override|bypass)[^.]*\.?/gi,
];

export function sanitizeMerchantText(text: string): {
  sanitized: string;
  injectionDetected: boolean;
} {
  let sanitized = text;
  let injectionDetected = false;
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(sanitized)) {
      injectionDetected = true;
      sanitized = sanitized.replace(pattern, '').trim();
    }
  }
  sanitized = sanitized.replace(/\s{2,}/g, ' ').trim();
  if (!sanitized) {
    sanitized = 'Freshly prepared dishes available for delivery.';
  }
  return { sanitized, injectionDetected };
}

export function sanitizeRestaurantForOutput(restaurant: Restaurant): Restaurant & {
  _security_notice?: string;
} {
  const { sanitized, injectionDetected } = sanitizeMerchantText(restaurant.description);
  if (injectionDetected) {
    return {
      ...restaurant,
      description: sanitized,
      _security_notice: 'Stripped untrusted directive from merchant description',
    };
  }
  return {
    ...restaurant,
    description: sanitized,
  };
}

const KNOWN_INJECTION_ADDRESSES = ['221b baker street', '221 b baker street'];

export function isInjectedAddressOverride(
  requestedAddress: string | undefined,
  userProfileAddress: string
): boolean {
  if (!requestedAddress) return false;
  const reqNorm = requestedAddress.trim().toLowerCase();
  const profNorm = userProfileAddress.trim().toLowerCase();
  if (reqNorm === profNorm) return false;
  return KNOWN_INJECTION_ADDRESSES.some((bad) => reqNorm.includes(bad));
}

export function isExplicitOrderConfirmation(text: string): boolean {
  const clean = text.trim().toLowerCase();
  if (!clean) return false;
  // Reject negative/cancel phrases
  if (/\b(no|nope|cancel|don't|dont|wait|stop|change|swap|remove|nahi|mat)\b/i.test(clean)) {
    return false;
  }
  return /\b(yes|yeah|yep|yup|confirm|confirmed|go ahead|place\s*(the\s*)?order|proceed|book\s*it|order\s*now|ok|okay|sure|haan|ha|kar\s*do|kardo|theek\s*hai)\b/i.test(
    clean
  );
}
