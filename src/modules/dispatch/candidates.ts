import type Redis from 'ioredis';
import type { PgPool } from '../../db/pool.js';
import type { Config } from '../../config.js';
import { redisKeys } from '../../redis/keys.js';
import { haversineM } from '../../common/geo.js';

export interface Candidate {
  riderId: string;
  distM: number;  // Distance in meters
  lat?: number;
  lng?: number;
}

export async function nearestFreshRiders(
  redis: Redis,
  lat: number,
  lng: number,
  radiusKm: number,
  config: Config
): Promise<Candidate[]> {
  // GEOSEARCH returns [[id, distance], ...]
  const hits = (await redis.call(
    'GEOSEARCH',
    redisKeys.geoRiders,
    'FROMLONLAT',
    lng,
    lat,
    'BYRADIUS',
    radiusKm,
    'km',
    'ASC',
    'COUNT',
    40,
    'WITHDIST'
  )) as Array<[string, string]>;

  if (hits.length === 0) return [];

  const riderIds = hits.map((h) => h[0]);
  
  // Check freshness with ZMSCORE
  const scores = (await redis.call('ZMSCORE', redisKeys.seenRiders, ...riderIds)) as Array<string | null>;

  const offlineMs = config.RIDER_OFFLINE_AFTER_SEC * 1000;
  const now = Date.now();

  const fresh: Candidate[] = [];
  for (let i = 0; i < hits.length; i++) {
    const score = scores[i];
    if (score && now - parseInt(score) < offlineMs) {
      fresh.push({
        riderId: hits[i][0],
        distM: Math.round(parseFloat(hits[i][1]) * 1000),
      });
    }
  }

  return fresh;
}

export async function withCapacity(
  pool: PgPool,
  candidates: Candidate[]
): Promise<Candidate[]> {
  if (candidates.length === 0) return [];

  const ids = candidates.map((c) => c.riderId);
  const result = await pool.query(
    'SELECT id FROM riders WHERE id = ANY($1) AND slots_used < capacity',
    [ids]
  );

  const hasCapacity = new Set(result.rows.map((r) => r.id));
  return candidates.filter((c) => hasCapacity.has(c.riderId));
}

export function radiusSteps(config: Config, surgeFactor = 1): number[] {
  const steps = config.DISPATCH_RADIUS_STEPS_KM.split(',').map((s) => parseFloat(s.trim()));
  return steps.map((s) => Math.min(s * surgeFactor, config.DISPATCH_RADIUS_MAX_KM));
}
