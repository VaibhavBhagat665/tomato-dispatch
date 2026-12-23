import { createHmac, timingSafeEqual } from 'node:crypto';
import { badRequest, unauth } from '../../common/errors.js';

export function verifySignature(
  header: string | undefined,
  raw: Buffer,
  secret: string,
  nowSec: number,
  toleranceSec: number
): void {
  if (!header) {
    throw unauth('WEBHOOK_SIGNATURE_MISSING', 'Missing signature header');
  }

  const kv = header
    .split(',')
    .map((p) => p.trim())
    .map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)] as [string, string]);

  const t = kv.find(([k]) => k === 't')?.[1];
  const sigs = kv.filter(([k]) => k === 'v1').map(([, v]) => v);

  if (!t || !/^\d{1,12}$/.test(t) || sigs.length === 0) {
    throw unauth('WEBHOOK_SIGNATURE_INVALID', 'Malformed signature header');
  }

  const expected = createHmac('sha256', secret).update(`${t}.`).update(raw).digest();

  const ok = sigs.some((hex) => {
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) return false;
    const got = Buffer.from(hex, 'hex');
    return got.length === expected.length && timingSafeEqual(got, expected);
  });

  if (!ok) {
    throw unauth('WEBHOOK_SIGNATURE_INVALID', 'Invalid signature');
  }

  if (Math.abs(nowSec - Number(t)) > toleranceSec) {
    throw badRequest(
      'WEBHOOK_TIMESTAMP_OUT_OF_TOLERANCE',
      'Timestamp outside acceptable tolerance window'
    );
  }
}
