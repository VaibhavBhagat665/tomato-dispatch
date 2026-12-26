import { haversineM, roadDistanceM, clamp, type LatLng } from '../../common/geo.js';
import type { Config } from '../../config.js';

const PICKUP_DWELL = 120;  // Restaurant pickup time in seconds
const DROP_DWELL = 60;     // Customer delivery time in seconds
const ASSIGN_WAIT = 90;    // Expected wait for rider assignment
const FIND_RIDER_TRAVEL = 180;  // Average time for rider to reach restaurant

interface OrderState {
  status: string;
  pickup: LatLng;
  drop: LatLng;
  accepted_at?: Date;
  ready_at?: Date;
  picked_up_at?: Date;
  promised_at?: Date;
}

interface RiderPos extends LatLng {
  speedEma?: number;
}

function speed(riderEma: number | undefined, config: Config): number {
  const defaultMps = config.ETA_SPEED_KMH / 3.6;
  return clamp(riderEma ?? defaultMps, 3, 11);
}

function travel(a: LatLng, b: LatLng, v: number, config: Config): number {
  return roadDistanceM(a, b, config.ETA_CIRCUITY) / v;
}

function since(ts: Date | undefined): number {
  if (!ts) return 0;
  return Math.max(0, (Date.now() - ts.getTime()) / 1000);
}

export function rawEtaSeconds(o: OrderState, rider: RiderPos | undefined, config: Config): number {
  const v = speed(rider?.speedEma, config);
  const prepSla = config.PREP_SLA_SEC;

  switch (o.status) {
    case 'PLACED':
      return prepSla + 60 + ASSIGN_WAIT + FIND_RIDER_TRAVEL + PICKUP_DWELL + 
             travel(o.pickup, o.drop, v, config) + DROP_DWELL;

    case 'ACCEPTED':
      return Math.max(0, prepSla - since(o.accepted_at)) + ASSIGN_WAIT + FIND_RIDER_TRAVEL +
             PICKUP_DWELL + travel(o.pickup, o.drop, v, config) + DROP_DWELL;

    case 'READY':
      if (rider) {
        return travel(rider, o.pickup, v, config) + PICKUP_DWELL + 
               travel(o.pickup, o.drop, v, config) + DROP_DWELL;
      }
      return ASSIGN_WAIT + FIND_RIDER_TRAVEL + PICKUP_DWELL + 
             travel(o.pickup, o.drop, v, config) + DROP_DWELL;

    case 'PICKED_UP':
      const from = rider || o.pickup;
      return travel(from, o.drop, v, config) + DROP_DWELL;

    case 'DELIVERED':
      return 0;

    default:
      return NaN;
  }
}

export interface EtaResult {
  eta_seconds: number;
  eta_minutes: number;
  distance_m: number;
  phase: string | null;
  rider_stale: boolean;
}

export function calculateEta(
  order: OrderState,
  rider: RiderPos | undefined,
  config: Config
): EtaResult | null {
  if (order.status === 'CANCELLED' || order.status === 'DELIVERED') {
    return null;
  }

  const raw = rawEtaSeconds(order, rider, config);
  if (isNaN(raw)) return null;

  // Simple smoothing for now (full smoothing needs Redis cache)
  const etaSec = Math.max(30, Math.floor(raw));

  let phase: string | null = null;
  if (order.status === 'READY' && rider) phase = 'TO_RESTAURANT';
  if (order.status === 'PICKED_UP') phase = 'TO_CUSTOMER';

  let distanceM = 0;
  if (order.status === 'READY' && rider) {
    distanceM = Math.round(haversineM(rider, order.pickup));
  } else if (order.status === 'PICKED_UP' && rider) {
    distanceM = Math.round(haversineM(rider, order.drop));
  }

  return {
    eta_seconds: etaSec,
    eta_minutes: etaSec / 60,
    distance_m: distanceM,
    phase,
    rider_stale: false,
  };
}
