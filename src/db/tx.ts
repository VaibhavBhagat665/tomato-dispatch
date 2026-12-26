import type { PgPool, PgClient } from './pool.js';

export interface DbClient {
  query<T = any>(text: string, values?: any[]): Promise<{ rows: T[]; rowCount: number }>;
  one<T = any>(text: string, values?: any[]): Promise<T>;
  maybeOne<T = any>(text: string, values?: any[]): Promise<T | null>;
  none(text: string, values?: any[]): Promise<void>;
  exists(text: string, values?: any[]): Promise<boolean>;
}

class ClientWrapper implements DbClient {
  constructor(private client: PgClient) {}

  async query<T = any>(text: string, values?: any[]) {
    const result = await this.client.query(text, values);
    return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 };
  }

  async one<T = any>(text: string, values?: any[]): Promise<T> {
    const result = await this.query<T>(text, values);
    if (result.rows.length === 0) throw new Error('Expected 1 row, got 0');
    return result.rows[0];
  }

  async maybeOne<T = any>(text: string, values?: any[]): Promise<T | null> {
    const result = await this.query<T>(text, values);
    return result.rows[0] ?? null;
  }

  async none(text: string, values?: any[]): Promise<void> {
    await this.query(text, values);
  }

  async exists(text: string, values?: any[]): Promise<boolean> {
    const result = await this.query<{ exists: boolean }>(text, values);
    return result.rows[0]?.exists ?? false;
  }
}

export async function withTx<T>(pool: PgPool, fn: (db: DbClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const wrapper = new ClientWrapper(client);
    const result = await fn(wrapper);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function withTxRetry<T>(
  pool: PgPool,
  fn: (db: DbClient) => Promise<T>,
  maxRetries = 3
): Promise<T> {
  let lastError: any;
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await withTx(pool, fn);
    } catch (err: any) {
      lastError = err;
      if (err.code === '40P01' || err.code === '40001') {
        // Deadlock or serialization failure, retry
        await new Promise((r) => setTimeout(r, 50 * (i + 1)));
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

export async function dbNow(db: DbClient): Promise<Date> {
  const result = await db.one<{ now: Date }>('SELECT now()');
  return result.now;
}
