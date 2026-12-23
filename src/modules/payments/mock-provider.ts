import { createHmac } from 'node:crypto';

export function signEvent(secret: string, rawBody: string, t: number = Math.floor(Date.now() / 1000)): string {
  const signature = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return `t=${t},v1=${signature}`;
}

export function createMockPaymentEvent(orderId: string, amountMinor: number): any {
  return {
    id: `evt_${Date.now()}_${Math.random().toString(36).substring(7)}`,
    type: 'payment.succeeded',
    data: {
      order_id: orderId,
      amount: amountMinor,
    },
  };
}
