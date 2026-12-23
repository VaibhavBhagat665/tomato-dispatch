import { describe, it, expect } from 'vitest';
import { toSnakeCase, extractCoordinates, normalizeStatus } from '../../src/common/tolerant.js';

describe('tolerant input parsing', () => {
  it('converts camelCase to snake_case', () => {
    const input = { userId: '123', firstName: 'John', deliveryLocation: { lat: 1, lng: 2 } };
    const output = toSnakeCase(input);
    
    expect(output.user_id).toBe('123');
    expect(output.first_name).toBe('John');
    expect(output.delivery_location.lat).toBe(1);
  });

  it('extracts coordinates from various formats', () => {
    expect(extractCoordinates({ lat: 12.97, lng: 77.59 })).toEqual({ lat: 12.97, lng: 77.59 });
    expect(extractCoordinates({ latitude: 12.97, longitude: 77.59 })).toEqual({ lat: 12.97, lng: 77.59 });
    expect(extractCoordinates({ lat: '12.97', lon: '77.59' })).toEqual({ lat: 12.97, lng: 77.59 });
    expect(extractCoordinates({ coordinates: [77.59, 12.97] })).toEqual({ lat: 12.97, lng: 77.59 });
  });

  it('normalizes status strings', () => {
    expect(normalizeStatus('PICKED_UP')).toBe('PICKED_UP');
    expect(normalizeStatus('picked-up')).toBe('PICKED_UP');
    expect(normalizeStatus('picked up')).toBe('PICKED_UP');
    expect(normalizeStatus('PICKEDUP')).toBe('PICKED_UP');
    expect(normalizeStatus('canceled')).toBe('CANCELLED');
  });
});
