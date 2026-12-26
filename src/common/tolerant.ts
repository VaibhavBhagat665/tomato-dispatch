import { badRequest } from './errors.js';

// Convert camelCase keys to snake_case recursively for input normalization
export function toSnakeCase(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) return obj.map(toSnakeCase);
  if (typeof obj === 'object' && !(obj instanceof Date)) {
    const result: any = {};
    for (const [key, value] of Object.entries(obj)) {
      const snakeKey = key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
      result[snakeKey] = toSnakeCase(value);
    }
    return result;
  }
  return obj;
}

// Extract coordinates from various formats
export function extractCoordinates(obj: any): { lat: number; lng: number } | null {
  const tryCoerce = (val: any): number | null => {
    if (typeof val === 'number') return val;
    if (typeof val === 'string') {
      const num = parseFloat(val);
      return isNaN(num) ? null : num;
    }
    return null;
  };

  // Try coordinates array [lng, lat]
  if (obj.coordinates && Array.isArray(obj.coordinates) && obj.coordinates.length === 2) {
    const lng = tryCoerce(obj.coordinates[0]);
    const lat = tryCoerce(obj.coordinates[1]);
    if (lat !== null && lng !== null) {
      if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        return { lat, lng };
      }
    }
  }

  // Try lat/lng variants
  const latKeys = ['lat', 'latitude'];
  const lngKeys = ['lng', 'lon', 'long', 'longitude'];

  let lat: number | null = null;
  let lng: number | null = null;

  for (const key of latKeys) {
    if (obj[key] !== undefined) {
      lat = tryCoerce(obj[key]);
      if (lat !== null) break;
    }
  }

  for (const key of lngKeys) {
    if (obj[key] !== undefined) {
      lng = tryCoerce(obj[key]);
      if (lng !== null) break;
    }
  }

  if (lat !== null && lng !== null) {
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw badRequest('VALIDATION_ERROR', 'Coordinates out of range');
    }
    return { lat, lng };
  }

  return null;
}

// Normalize order items
export function normalizeItems(items: any[]): Array<{ name: string; price: number; quantity: number; line_total: number }> {
  return items.map((item) => {
    if (typeof item === 'string') {
      return { name: item, price: 0, quantity: 1, line_total: 0 };
    }

    const name = item.name || item.item || item.title || item.item_id || item.id || item.sku || 'Item';
    
    let price = 0;
    if (item.price !== undefined) price = typeof item.price === 'number' ? item.price : parseFloat(item.price);
    if (item.unit_price !== undefined) price = typeof item.unit_price === 'number' ? item.unit_price : parseFloat(item.unit_price);
    if (item.amount !== undefined) price = typeof item.amount === 'number' ? item.amount : parseFloat(item.amount);
    if (item.price_cents !== undefined) price = (typeof item.price_cents === 'number' ? item.price_cents : parseFloat(item.price_cents)) / 100;
    if (item.price_minor !== undefined) price = (typeof item.price_minor === 'number' ? item.price_minor : parseFloat(item.price_minor)) / 100;

    const quantity = item.quantity || item.qty || item.count || 1;
    const line_total = price * quantity;

    return { name, price, quantity, line_total };
  });
}

// Normalize status
export function normalizeStatus(status: string): string {
  const normalized = status.toUpperCase().replace(/[\s-]/g, '_');
  const map: Record<string, string> = {
    'PICKED_UP': 'PICKED_UP',
    'PICKEDUP': 'PICKED_UP',
    'CANCELED': 'CANCELLED',
  };
  return map[normalized] || normalized;
}

// Extract restaurant ID
export function extractRestaurantId(body: any): string {
  if (body.restaurant_id) return body.restaurant_id;
  if (body.restaurant) {
    if (typeof body.restaurant === 'string') return body.restaurant;
    if (body.restaurant.id) return body.restaurant.id;
  }
  throw badRequest('VALIDATION_ERROR', 'Missing restaurant_id');
}

// Extract delivery location
export function extractDeliveryLocation(body: any, customerHomeLat?: number, customerHomeLng?: number): { lat: number; lng: number } {
  const keys = ['delivery_location', 'dropoff', 'delivery', 'delivery_address', 'customer_location', 'location', 'address'];
  
  for (const key of keys) {
    if (body[key]) {
      const coords = extractCoordinates(body[key]);
      if (coords) return coords;
    }
  }

  // Try top-level lat/lng or delivery_lat/delivery_lng
  const topLevel = extractCoordinates(body);
  if (topLevel) return topLevel;

  if (body.delivery_lat !== undefined && body.delivery_lng !== undefined) {
    const coords = extractCoordinates({ lat: body.delivery_lat, lng: body.delivery_lng });
    if (coords) return coords;
  }

  // Fall back to customer home
  if (customerHomeLat !== undefined && customerHomeLng !== undefined) {
    return { lat: customerHomeLat, lng: customerHomeLng };
  }

  throw badRequest('VALIDATION_ERROR', 'Missing delivery location');
}
