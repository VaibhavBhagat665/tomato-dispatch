import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { SignJWT, jwtVerify } from 'jose';
import { unauth, forbidden } from './errors.js';
import type { Config } from '../config.js';

const scryptAsync = promisify(scrypt);

export interface JwtPayload {
  sub: string;  // User ID
  role: 'customer' | 'restaurant' | 'rider' | 'admin';
  name: string;
  iat: number;  // Issued at timestamp
  exp: number;  // Expiration timestamp
}

export interface User {
  id: string;
  role: 'customer' | 'restaurant' | 'rider' | 'admin';
  name: string;
  email?: string;
}

// Password hashing
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt$16384$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const [algo, N, saltHex, hashHex] = hash.split('$');
  if (algo !== 'scrypt') return false;

  const salt = Buffer.from(saltHex, 'hex');
  const expectedHash = Buffer.from(hashHex, 'hex');
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;

  if (derived.length !== expectedHash.length) return false;
  return timingSafeEqual(derived, expectedHash);
}

// JWT
export async function signToken(user: User, config: Config): Promise<string> {
  const secret = new TextEncoder().encode(config.JWT_SECRET);
  
  return await new SignJWT({
    sub: user.id,
    role: user.role,
    name: user.name,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(`${config.JWT_TTL_SEC}s`)
    .sign(secret);
}

export async function verifyToken(token: string, config: Config): Promise<JwtPayload> {
  try {
    const secret = new TextEncoder().encode(config.JWT_SECRET);
    const { payload } = await jwtVerify(token, secret);
    
    if (!payload.role || !payload.name) {
      throw unauth('UNAUTHENTICATED', 'Invalid token payload');
    }
    
    return payload as unknown as JwtPayload;
  } catch (err) {
    throw unauth('UNAUTHENTICATED', 'Invalid or expired token');
  }
}

// Fastify decorators and hooks
declare module 'fastify' {
  interface FastifyRequest {
    user?: User;
  }
}

export function authenticate(config: Config) {
  return async (request: any, reply: any) => {
    const auth = request.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) {
      throw unauth('UNAUTHENTICATED', 'Missing or invalid authorization header');
    }

    const token = auth.substring(7);
    const payload = await verifyToken(token, config);

    request.user = {
      id: payload.sub,
      role: payload.role,
      name: payload.name,
    };
  };
}

export function requireRole(...roles: Array<'customer' | 'restaurant' | 'rider' | 'admin'>) {
  return async (request: any, reply: any) => {
    if (!request.user) {
      throw unauth('UNAUTHENTICATED');
    }
    if (!roles.includes(request.user.role)) {
      throw forbidden('Insufficient permissions');
    }
  };
}
