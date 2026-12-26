import { Queue, Worker, type Job } from 'bullmq';
import type { Config } from '../../config.js';
import type Redis from 'ioredis';

export interface DispatchJob {
  orderId?: string;   // For tick jobs
  offerId?: string;   // For expiry jobs
}

let dispatchQueue: Queue<DispatchJob> | null = null;
let dispatchWorker: Worker<DispatchJob> | null = null;

export function createDispatchQueue(redis: Redis, config: Config): Queue<DispatchJob> {
  if (dispatchQueue) return dispatchQueue;

  dispatchQueue = new Queue<DispatchJob>('dispatch', {
    connection: redis,
    defaultJobOptions: {
      removeOnComplete: true,
      removeOnFail: 1000,
      attempts: 3,
      backoff: {
        type: 'fixed',
        delay: 500,
      },
    },
  });

  return dispatchQueue;
}

export async function startDispatchWorker(
  redis: Redis,
  config: Config,
  processor: (job: Job<DispatchJob>) => Promise<void>
): Promise<Worker<DispatchJob>> {
  if (dispatchWorker) return dispatchWorker;

  dispatchWorker = new Worker<DispatchJob>('dispatch', processor, {
    connection: redis,
    concurrency: config.WORKER_CONCURRENCY,
    autorun: true,
  });

  dispatchWorker.on('completed', (job) => {
    console.log(`✓ Job ${job.name} completed for ${JSON.stringify(job.data)}`);
  });

  dispatchWorker.on('failed', (job, err) => {
    console.error(`✗ Job ${job?.name} failed:`, err.message);
  });

  return dispatchWorker;
}

export async function enqueueDispatchTick(orderId: string): Promise<void> {
  if (!dispatchQueue) throw new Error('Dispatch queue not initialized');
  
  await dispatchQueue.add('tick', { orderId }, { jobId: `tick-${orderId}` });
}

export async function enqueueOfferExpiry(offerId: string, ttlMs: number): Promise<void> {
  if (!dispatchQueue) throw new Error('Dispatch queue not initialized');
  
  await dispatchQueue.add(
    'expire',
    { offerId },
    { jobId: `expire-${offerId}`, delay: ttlMs }
  );
}

export async function stopDispatchWorker(): Promise<void> {
  if (dispatchWorker) {
    await dispatchWorker.close();
    dispatchWorker = null;
  }
}

export function getDispatchQueue(): Queue<DispatchJob> | null {
  return dispatchQueue;
}
