#!/usr/bin/env bash
# Chaos test: a flash sale while the broker and two services are killed mid-run.
#   docker compose --profile app up -d --build --wait && scripts/chaos.sh
# Passes only if the catalog keeps answering while inventory is down and, after recovery, no unit is oversold or unaccounted, every order has settled,
# every outbox event is published and the catalog agrees with inventory.
set -euo pipefail

STORE="chaos-$(date +%s)"
PRODUCT=hot-1
SETTLE_SECONDS=${SETTLE_SECONDS:-240}
sql() { docker compose exec -T postgres psql -U blinkut -d blinkut -tAc "$1"; }

docker run --rm --network blinkut_default -v "$PWD/loadtest:/loadtest" -w /loadtest \
  -e BASE_URL=http://caddy -e STORE="$STORE" -e RATE="${RATE:-200}" -e DURATION=60s \
  -e STOCK=300 -e USERS=600 -e P95_MS=60000 -e MAX_ERROR_RATE=0.5 \
  grafana/k6:2.4.0 run --quiet flash-sale.js &
k6=$!

sleep 10; echo "chaos: killing redpanda";  docker compose kill redpanda
sleep 10; echo "chaos: starting redpanda"; docker compose start redpanda
sleep 5;  echo "chaos: killing inventory"; docker compose kill inventory
# The catalog must keep serving while inventory is down: it reads its own model, never inventory.
sleep 1
for i in 1 2 3; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "http://localhost:8080/api/stores/$STORE/products")
  echo "chaos: catalog answered $code with inventory down"
  if [[ $code != 200 ]]; then
    echo "chaos: FAILED: the catalog went down with inventory"
    docker compose start inventory
    exit 1
  fi
  sleep 1
done
sleep 1;  echo "chaos: starting inventory"; docker compose start inventory
sleep 5;  echo "chaos: killing checkout";  docker compose kill checkout
sleep 5;  echo "chaos: starting checkout"; docker compose start checkout

# k6 checks the ledger in its teardown: oversold and unaccounted units must both be 0.
wait "$k6"

echo "chaos: waiting up to ${SETTLE_SECONDS}s for orders, outboxes and the catalog to settle"
deadline=$((SECONDS + SETTLE_SECONDS))
while :; do
  state=$(sql "
    SELECT (SELECT count(*) FROM checkout.orders WHERE store_id = '$STORE' AND status = 'PENDING_PAYMENT')
         || ' ' || (SELECT count(*) FROM inventory.outbox WHERE published_at IS NULL)
         + (SELECT count(*) FROM checkout.outbox WHERE published_at IS NULL)
         + (SELECT count(*) FROM inventory.reservations WHERE status = 'CONFIRMED' AND NOT stock_settled)
         || ' ' || (SELECT count(*) FROM inventory.stock_items s
                    LEFT JOIN catalog.store_products c USING (store_id, product_id)
                    WHERE s.store_id = '$STORE' AND c.available IS DISTINCT FROM s.available)")
  read -r pending unpublished drift <<<"$state"
  [[ $pending == 0 && $unpublished == 0 && $drift == 0 ]] && break
  if ((SECONDS > deadline)); then
    echo "chaos: FAILED to settle: pending orders=$pending unpublished events=$unpublished catalog drift=$drift"
    exit 1
  fi
  sleep 5
done

ledger=$(sql "
  SELECT s.available || ' ' || s.reserved || ' ' || coalesce(sum(r.quantity), 0)
  FROM inventory.stock_items s
  LEFT JOIN inventory.reservations r
    ON r.store_id = s.store_id AND r.product_id = s.product_id AND r.status = 'CONFIRMED' AND r.stock_settled
  WHERE s.store_id = '$STORE' AND s.product_id = '$PRODUCT'
  GROUP BY s.available, s.reserved")
read -r available reserved sold <<<"$ledger"
orders=$(sql "SELECT string_agg(status || '=' || n, ' ') FROM (SELECT status, count(*) n FROM checkout.orders WHERE store_id = '$STORE' GROUP BY status) t")
echo "chaos: settled. available=$available reserved=$reserved sold=$sold of 300; orders: $orders"
if ((sold == 0)); then
  echo "chaos: FAILED: nothing was sold, so the run proves nothing"
  exit 1
fi
if ((available + reserved + sold != 300 || sold > 300)); then
  echo "chaos: FAILED: the ledger does not add up"
  exit 1
fi
confirmed=$(sql "SELECT count(*) FROM checkout.orders WHERE store_id = '$STORE' AND status = 'CONFIRMED'")
if ((confirmed != sold)); then
  echo "chaos: FAILED: $confirmed confirmed orders but $sold units sold"
  exit 1
fi
echo "chaos: passed"
