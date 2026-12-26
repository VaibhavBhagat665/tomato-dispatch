#!/bin/bash
# Quick demo walkthrough - 90 seconds

set -e

BASE_URL="${BASE_URL:-http://localhost:8080}"

echo "🍅 Tomato Dispatch Demo"
echo "Base URL: $BASE_URL"
echo ""

# 1. Create actors
echo "1️⃣  Creating test actors..."
ACTORS=$(curl -s -X POST "$BASE_URL/api/eval/actors" \
  -H "Content-Type: application/json" \
  -d '{"riders":2,"restaurants":1,"customers":1,"near":{"lat":12.97,"lng":77.59}}')

CUSTOMER_TOKEN=$(echo $ACTORS | jq -r '.customers[0].token')
RESTAURANT_TOKEN=$(echo $ACTORS | jq -r '.restaurants[0].token')
RIDER_TOKEN=$(echo $ACTORS | jq -r '.riders[0].token')
RESTAURANT_ID=$(echo $ACTORS | jq -r '.restaurants[0].id')
ADMIN_TOKEN=$(echo $ACTORS | jq -r '.admin.token')

echo "✓ Created actors"

# 2. Create order
echo ""
echo "2️⃣  Creating order..."
ORDER=$(curl -s -X POST "$BASE_URL/api/orders" \
  -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: demo-order-$(date +%s)" \
  -d "{\"restaurant_id\":\"$RESTAURANT_ID\",\"items\":[{\"name\":\"Burger\",\"price\":199,\"quantity\":2}],\"delivery_location\":{\"lat\":12.98,\"lng\":77.60}}")

ORDER_ID=$(echo $ORDER | jq -r '.id')
echo "✓ Order created: $ORDER_ID"

# 3. Send payment webhook
echo ""
echo "3️⃣  Sending payment webhook..."
AMOUNT=$(echo $ORDER | jq -r '.total_minor')
TIMESTAMP=$(date +%s)
PAYLOAD="{\"id\":\"evt_$(date +%s)\",\"type\":\"payment.succeeded\",\"data\":{\"order_id\":\"$ORDER_ID\",\"amount\":$AMOUNT}}"
SIGNATURE=$(echo -n "${TIMESTAMP}.${PAYLOAD}" | openssl dgst -sha256 -hmac "whsec_aiopen_r2_test" | awk '{print $2}')

curl -s -X POST "$BASE_URL/api/payments/webhook" \
  -H "Content-Type: application/json" \
  -H "X-Signature: t=$TIMESTAMP,v1=$SIGNATURE" \
  -d "$PAYLOAD" > /dev/null

echo "✓ Payment received"

# 4. Restaurant accepts
echo ""
echo "4️⃣  Restaurant accepting order..."
curl -s -X POST "$BASE_URL/api/orders/$ORDER_ID/status" \
  -H "Authorization: Bearer $RESTAURANT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"status":"ACCEPTED"}' > /dev/null

echo "✓ Order accepted"

# 5. Restaurant marks ready
echo ""
echo "5️⃣  Restaurant marking order ready..."
curl -s -X POST "$BASE_URL/api/orders/$ORDER_ID/status" \
  -H "Authorization: Bearer $RESTAURANT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"status":"READY"}' > /dev/null

echo "✓ Order ready - dispatch triggered"

# 6. Rider pings location
echo ""
echo "6️⃣  Rider pinging location..."
RIDER_ID=$(echo $ACTORS | jq -r '.riders[0].id')
curl -s -X POST "$BASE_URL/api/riders/$RIDER_ID/location" \
  -H "Authorization: Bearer $RIDER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"lat":12.971,"lng":77.595}' > /dev/null

echo "✓ Rider location updated"

# Wait for dispatch
sleep 2

# 7. Check offers
echo ""
echo "7️⃣  Checking rider offers..."
OFFERS=$(curl -s -X GET "$BASE_URL/api/riders/$RIDER_ID/offers" \
  -H "Authorization: Bearer $RIDER_TOKEN")

OFFER_ID=$(echo $OFFERS | jq -r '.offers[0].offer_id // empty')

if [ -n "$OFFER_ID" ]; then
  echo "✓ Offer received: $OFFER_ID"
  
  # 8. Accept offer
  echo ""
  echo "8️⃣  Accepting offer..."
  curl -s -X POST "$BASE_URL/api/riders/$RIDER_ID/offers/$OFFER_ID/accept" \
    -H "Authorization: Bearer $RIDER_TOKEN" > /dev/null
  
  echo "✓ Offer accepted"
  
  # 9. Mark picked up
  echo ""
  echo "9️⃣  Marking picked up..."
  curl -s -X POST "$BASE_URL/api/orders/$ORDER_ID/status" \
    -H "Authorization: Bearer $RIDER_TOKEN" \
    -H "Content-Type: application/json" \
    -d '{"status":"PICKED_UP"}' > /dev/null
  
  echo "✓ Order picked up"
  
  # 10. Deliver
  echo ""
  echo "🔟 Delivering order..."
  curl -s -X POST "$BASE_URL/api/orders/$ORDER_ID/status" \
    -H "Authorization: Bearer $RIDER_TOKEN" \
    -H "Content-Type: application/json" \
    -d '{"status":"DELIVERED"}' > /dev/null
  
  echo "✓ Order delivered"
else
  echo "⏳ No offer yet (dispatch in progress)"
fi

# 11. Check invariants
echo ""
echo "1️⃣1️⃣  Checking system invariants..."
INVARIANTS=$(curl -s -X GET "$BASE_URL/api/admin/invariants" \
  -H "Authorization: Bearer $ADMIN_TOKEN")

VIOLATIONS=$(echo $INVARIANTS | jq -r '.checks | map(.violations) | add')

if [ "$VIOLATIONS" == "0" ]; then
  echo "✅ All invariants passed - no violations"
else
  echo "❌ Found $VIOLATIONS violations"
  echo $INVARIANTS | jq '.checks[] | select(.violations > 0)'
fi

echo ""
echo "🎉 Demo complete!"
echo "Order ID: $ORDER_ID"
echo "Docs: $BASE_URL/docs"
