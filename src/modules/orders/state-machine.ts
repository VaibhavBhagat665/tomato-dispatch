export type Status = 'PLACED' | 'ACCEPTED' | 'READY' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED';
export type Role = 'customer' | 'restaurant' | 'rider' | 'admin';

// Transition rules: from -> to -> allowed roles
export const TRANSITIONS: Record<Status, Partial<Record<Status, { roles: Role[] }>>> = {
  PLACED: {
    ACCEPTED: { roles: ['restaurant', 'admin'] },
    CANCELLED: { roles: ['customer', 'restaurant', 'admin'] },
  },
  ACCEPTED: {
    READY: { roles: ['restaurant', 'admin'] },
    CANCELLED: { roles: ['customer', 'restaurant', 'admin'] },
  },
  READY: {
    PICKED_UP: { roles: ['rider', 'restaurant', 'admin'] },
    CANCELLED: { roles: ['customer', 'restaurant', 'admin'] },
  },
  PICKED_UP: {
    DELIVERED: { roles: ['rider', 'admin'] },
  },
  DELIVERED: {},
  CANCELLED: {},
};

export const TS_COLUMN: Record<Status, string> = {
  PLACED: 'created_at',
  ACCEPTED: 'accepted_at',
  READY: 'ready_at',
  PICKED_UP: 'picked_up_at',
  DELIVERED: 'delivered_at',
  CANCELLED: 'cancelled_at',
};

export function canTransition(from: Status, to: Status): boolean {
  return !!TRANSITIONS[from]?.[to];
}

export function isAllowedRole(from: Status, to: Status, role: Role): boolean {
  const rule = TRANSITIONS[from]?.[to];
  return !!rule && rule.roles.includes(role);
}

export function isTerminal(status: Status): boolean {
  return status === 'DELIVERED' || status === 'CANCELLED';
}
