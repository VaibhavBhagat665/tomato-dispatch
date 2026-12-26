#!/usr/bin/env tsx
// Simple simulator for testing dispatch

const BASE_URL = process.env.BASE_URL || 'http://localhost:8080';
const PROFILE = process.argv[2] || 'ci';

const PROFILES: Record<string, { riders: number; orders: number; duration: number }> = {
  ci: { riders: 10, orders: 20, duration: 30 },
  grader: { riders: 20, orders: 50, duration: 60 },
};

const profile = PROFILES[PROFILE];
if (!profile) {
  console.error(`Unknown profile: ${PROFILE}`);
  process.exit(1);
}

console.log(`🍅 Tomato Simulator - ${PROFILE} profile`);
console.log(`Riders: ${profile.riders}, Orders: ${profile.orders}, Duration: ${profile.duration}s`);
console.log(`Base URL: ${BASE_URL}\n`);

async function main() {
  const startTime = Date.now();
  
  // Create actors
  console.log('Creating actors...');
  const actorsRes = await fetch(`${BASE_URL}/api/eval/actors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      riders: profile.riders,
      restaurants: 5,
      customers: profile.orders,
    }),
  });
  
  if (!actorsRes.ok) {
    console.error('Failed to create actors:', await actorsRes.text());
    process.exit(1);
  }
  
  const actors = await actorsRes.json();
  console.log(`✓ Created ${actors.riders.length} riders, ${actors.restaurants.length} restaurants, ${actors.customers.length} customers\n`);
  
  // Start riders pinging
  const riderPings = actors.riders.map((rider: any) => {
    const lat = 12.97 + (Math.random() - 0.5) * 0.05;
    const lng = 77.59 + (Math.random() - 0.5) * 0.05;
    
    const ping = async () => {
      try {
        await fetch(`${BASE_URL}/api/riders/${rider.id}/location`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${rider.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ lat, lng }),
        });
      } catch (err) {
        // Ignore ping errors
      }
    };
    
    const interval = setInterval(ping, 5000);
    ping(); // Initial ping
    return interval;
  });
  
  let ordersCreated = 0;
  let ordersDelivered = 0;
  let ordersCancelled = 0;
  
  // Create orders
  console.log('Creating orders...');
  for (let i = 0; i < profile.orders; i++) {
    const customer = actors.customers[i % actors.customers.length];
    const restaurant = actors.restaurants[i % actors.restaurants.length];
    
    try {
      const orderRes = await fetch(`${BASE_URL}/api/orders`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${customer.token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `sim-${Date.now()}-${i}`,
        },
        body: JSON.stringify({
          restaurant_id: restaurant.id,
          items: [{ name: 'Item', price: 100 + Math.random() * 400, quantity: 1 }],
          delivery_location: { lat: 12.98, lng: 77.60 },
        }),
      });
      
      if (orderRes.ok) {
        const order = await orderRes.json();
        ordersCreated++;
        
        // Mock payment
        const amount = order.total_minor;
        const timestamp = Math.floor(Date.now() / 1000);
        const crypto = await import('node:crypto');
        const payload = JSON.stringify({
          id: `evt_${Date.now()}_${i}`,
          type: 'payment.succeeded',
          data: { order_id: order.id, amount },
        });
        const signature = crypto.createHmac('sha256', 'whsec_aiopen_r2_test')
          .update(`${timestamp}.${payload}`)
          .digest('hex');
        
        await fetch(`${BASE_URL}/api/payments/webhook`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Signature': `t=${timestamp},v1=${signature}`,
          },
          body: payload,
        });
        
        // Restaurant accepts and marks ready
        await fetch(`${BASE_URL}/api/orders/${order.id}/status`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${restaurant.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ status: 'ACCEPTED' }),
        });
        
        await fetch(`${BASE_URL}/api/orders/${order.id}/status`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${restaurant.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ status: 'READY' }),
        });
      }
    } catch (err) {
      console.error(`Failed to create order ${i}:`, err);
    }
    
    await new Promise(r => setTimeout(r, 100));
  }
  
  console.log(`✓ Created ${ordersCreated} orders\n`);
  console.log('Waiting for dispatch and deliveries...');
  
  // Wait for profile duration
  await new Promise(r => setTimeout(r, profile.duration * 1000));
  
  // Stop rider pings
  riderPings.forEach(clearInterval);
  
  // Check invariants
  console.log('\nChecking invariants...');
  const invRes = await fetch(`${BASE_URL}/api/admin/invariants`, {
    headers: { 'Authorization': `Bearer ${actors.admin.token}` },
  });
  
  if (invRes.ok) {
    const inv = await invRes.json();
    const totalViolations = inv.checks.reduce((sum: number, c: any) => sum + c.violations, 0);
    
    console.log('='.repeat(60));
    for (const check of inv.checks) {
      const status = check.violations === 0 ? '✅' : '❌';
      console.log(`${status} ${check.name}: ${check.violations}`);
    }
    console.log('='.repeat(60));
    console.log(`Total violations: ${totalViolations}`);
    
    const duration = (Date.now() - startTime) / 1000;
    console.log(`\n📊 Summary:`);
    console.log(`Orders created: ${ordersCreated}`);
    console.log(`Duration: ${duration.toFixed(1)}s`);
    console.log(`Result: ${totalViolations === 0 ? '✅ PASSED' : '❌ FAILED'}`);
    
    process.exit(totalViolations === 0 ? 0 : 1);
  } else {
    console.error('Failed to check invariants');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Simulator failed:', err);
  process.exit(1);
});
