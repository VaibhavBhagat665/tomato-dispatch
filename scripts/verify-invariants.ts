#!/usr/bin/env tsx
import { createPool } from '../src/db/pool.js';
import { loadConfig } from '../src/config.js';

const config = loadConfig();
const pool = createPool(config);

async function runInvariants() {
  const checks: Array<{ name: string; violations: number; sample: any[] }> = [];

  console.log('Running invariant checks...\n');

  // A. Orders with more than one live offer
  const a = await pool.query(
    `SELECT order_id FROM offers WHERE status IN ('PENDING', 'ACCEPTED')
     GROUP BY order_id HAVING count(*) > 1 LIMIT 5`
  );
  checks.push({
    name: 'orders_with_multiple_live_offers',
    violations: a.rowCount ?? 0,
    sample: a.rows,
  });

  // B. Assigned order with no accepted offer
  const b = await pool.query(
    `SELECT o.id FROM orders o WHERE o.rider_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM offers f WHERE f.order_id = o.id AND f.rider_id = o.rider_id AND f.status = 'ACCEPTED'
     ) LIMIT 5`
  );
  checks.push({
    name: 'assigned_order_without_accepted_offer',
    violations: b.rowCount ?? 0,
    sample: b.rows,
  });

  // C. Rider over capacity
  const c = await pool.query(
    `SELECT r.id FROM riders r WHERE r.capacity <
       (SELECT count(*) FROM orders o WHERE o.rider_id = r.id AND o.status IN ('READY', 'PICKED_UP'))
      + (SELECT count(*) FROM offers f WHERE f.rider_id = r.id AND f.status = 'PENDING')
     LIMIT 5`
  );
  checks.push({
    name: 'rider_over_capacity',
    violations: c.rowCount ?? 0,
    sample: c.rows,
  });

  // D. Slot counter drift
  const d = await pool.query(
    `SELECT r.id FROM riders r WHERE r.slots_used <>
       (SELECT count(*) FROM orders o WHERE o.rider_id = r.id AND o.status IN ('READY', 'PICKED_UP'))
      + (SELECT count(*) FROM offers f WHERE f.rider_id = r.id AND f.status = 'PENDING')
     LIMIT 5`
  );
  checks.push({
    name: 'slot_counter_drift',
    violations: d.rowCount ?? 0,
    sample: d.rows,
  });

  // E. Duplicate idempotency keys
  const e = await pool.query(
    `SELECT customer_id, idempotency_key FROM orders WHERE idempotency_key IS NOT NULL
     GROUP BY customer_id, idempotency_key HAVING count(*) > 1 LIMIT 5`
  );
  checks.push({
    name: 'duplicate_idempotency_keys',
    violations: e.rowCount ?? 0,
    sample: e.rows,
  });

  const totalViolations = checks.reduce((sum, c) => sum + c.violations, 0);

  console.log('='.repeat(60));
  console.log('INVARIANT CHECK RESULTS');
  console.log('='.repeat(60));
  
  for (const check of checks) {
    const status = check.violations === 0 ? '✅ PASS' : '❌ FAIL';
    console.log(`${status} ${check.name}: ${check.violations} violations`);
    if (check.violations > 0) {
      console.log('  Sample:', JSON.stringify(check.sample, null, 2));
    }
  }
  
  console.log('='.repeat(60));
  console.log(`Total violations: ${totalViolations}`);
  console.log(`Result: ${totalViolations === 0 ? '✅ ALL CHECKS PASSED' : '❌ SOME CHECKS FAILED'}`);
  console.log('='.repeat(60));

  await pool.end();
  process.exit(totalViolations === 0 ? 0 : 1);
}

runInvariants().catch((err) => {
  console.error('Failed to run invariants:', err);
  process.exit(1);
});
