export interface CityPreset {
  name: string;
  lat: number;
  lng: number;
  defaultAddress: string;
  weather: string;
  weatherSuggestion: string;
}

export const CITY_PRESETS: Record<string, CityPreset> = {
  Bengaluru: {
    name: 'Bengaluru',
    lat: 12.96801,
    lng: 77.5871,
    defaultAddress: '42 Church Street, Indiranagar, Bengaluru 560038',
    weather: '23°C · Evening Drizzle',
    weatherSuggestion: 'Crisp drizzle outside — hot spicy dishes, dosas, or warm bowls hit the spot.',
  },
  Mumbai: {
    name: 'Mumbai',
    lat: 19.05897,
    lng: 72.87822,
    defaultAddress: '18 Pali Hill, Bandra West, Mumbai 400050',
    weather: '29°C · Coastal Breeze',
    weatherSuggestion: 'Humid coastal evening — light tiffins, chaat, or fragrant biryani work great.',
  },
  Delhi: {
    name: 'Delhi',
    lat: 28.62248,
    lng: 77.21457,
    defaultAddress: '14 Connaught Place, New Delhi 110001',
    weather: '20°C · Cool Clear Night',
    weatherSuggestion: 'Cool breeze in Delhi — comforting North Indian curries, parathas, or warm desserts.',
  },
  Hyderabad: {
    name: 'Hyderabad',
    lat: 17.38923,
    lng: 78.48036,
    defaultAddress: '72 Road No 12, Banjara Hills, Hyderabad 500034',
    weather: '26°C · Pleasant Evening',
    weatherSuggestion: 'Great weather for Hyderabadi biryani, spicy starters, or healthy bowls.',
  },
  Chennai: {
    name: 'Chennai',
    lat: 13.06893,
    lng: 80.27467,
    defaultAddress: '9 Khader Nawaz Khan Rd, Nungambakkam, Chennai 600006',
    weather: '30°C · Sea Breeze',
    weatherSuggestion: 'Warm evening by the coast — South Indian tiffin, light meals, or cool desserts.',
  },
  Pune: {
    name: 'Pune',
    lat: 18.51159,
    lng: 73.87447,
    defaultAddress: '21 Lane 6, Koregaon Park, Pune 411001',
    weather: '24°C · Mild & Breezy',
    weatherSuggestion: 'Pleasant Pune weather — street food chaat, hot momos/noodles, or North Indian mains.',
  },
};

export function resolveCity(city?: string): CityPreset {
  if (!city) return CITY_PRESETS.Bengaluru;
  const normalized = city.trim().toLowerCase();
  const aliasMap: Record<string, string> = {
    bangalore: 'Bengaluru',
    bengaluru: 'Bengaluru',
    mumbai: 'Mumbai',
    bombay: 'Mumbai',
    delhi: 'Delhi',
    'new delhi': 'Delhi',
    hyderabad: 'Hyderabad',
    chennai: 'Chennai',
    madras: 'Chennai',
    pune: 'Pune',
  };
  const canonical = aliasMap[normalized];
  if (canonical && CITY_PRESETS[canonical]) {
    return CITY_PRESETS[canonical];
  }
  const direct = Object.values(CITY_PRESETS).find(
    (p) => p.name.toLowerCase() === normalized
  );
  return direct ?? CITY_PRESETS.Bengaluru;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function computeTravelMinutes(
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number
): { distanceKm: number; travelMinutes: number } {
  const distanceKm = Math.round(haversineKm(userLat, userLng, restLat, restLng) * 10) / 10;
  // Cap cross-city test anomalies cleanly while keeping in-city distance realistic (~33 km/h rider speed)
  const effectiveKm = Math.min(distanceKm, 25);
  const travelMinutes = Math.max(4, Math.round(effectiveKm * 1.8));
  return { distanceKm, travelMinutes };
}

export function getTimeOfDayContext(date = new Date()): {
  period: string;
  suggestion: string;
} {
  const hour = date.getHours();
  if (hour >= 6 && hour < 11) {
    return {
      period: 'Breakfast',
      suggestion: 'Morning time — light idli, dosa, upma, or poha are quick and fresh.',
    };
  }
  if (hour >= 11 && hour < 16) {
    return {
      period: 'Lunch',
      suggestion: 'Lunch hours — biryanis, thalis, bowls, or quick wraps under 30 mins.',
    };
  }
  if (hour >= 16 && hour < 19) {
    return {
      period: 'Evening Snacks',
      suggestion: 'Evening snack time — chaat, pav bhaji, momos, or brownies.',
    };
  }
  return {
    period: 'Dinner',
    suggestion: 'Dinner hours — hearty curries, biryanis, fried rice, or late-night bites.',
  };
}
