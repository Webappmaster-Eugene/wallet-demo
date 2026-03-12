#!/usr/bin/env bash
#
# Smoke test for Wallet service.
# Verifies the service is running and core endpoints respond correctly.
#
# Usage:
#   ./scripts/smoke-test.sh [BASE_URL]
#
# Default BASE_URL: http://localhost:3000
#
set -euo pipefail

BASE_URL="${1:-http://localhost:3000}"
PASSED=0
FAILED=0

red()   { printf "\033[0;31m%s\033[0m\n" "$1"; }
green() { printf "\033[0;32m%s\033[0m\n" "$1"; }

assert_status() {
  local description="$1"
  local expected_status="$2"
  local actual_status="$3"

  if [ "$actual_status" -eq "$expected_status" ]; then
    green "  ✓ $description (HTTP $actual_status)"
    PASSED=$((PASSED + 1))
  else
    red "  ✗ $description — expected HTTP $expected_status, got $actual_status"
    FAILED=$((FAILED + 1))
  fi
}

echo "=== Wallet Service Smoke Tests ==="
echo "Target: $BASE_URL"
echo ""

# ── 1. Health check ──────────────────────────────────────────────────────────
echo "1. Health check"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/health")
assert_status "GET /health returns 200" 200 "$STATUS"

# ── 2. Input validation — negative amount ────────────────────────────────────
echo "2. Input validation"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
  -X POST "$BASE_URL/topup" \
  -H "Content-Type: application/json" \
  -d '{"userId":"00000000-0000-0000-0000-000000000001","amount":-1,"currency":"RUB","idempotencyKey":"smoke-neg"}')
assert_status "POST /topup with negative amount returns 400" 400 "$STATUS"

# ── 3. Input validation — invalid UUID ───────────────────────────────────────
STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
  -X POST "$BASE_URL/topup" \
  -H "Content-Type: application/json" \
  -d '{"userId":"not-a-uuid","amount":100,"currency":"RUB","idempotencyKey":"smoke-uuid"}')
assert_status "POST /topup with invalid UUID returns 400" 400 "$STATUS"

# ── 4. Non-existent user ─────────────────────────────────────────────────────
echo "3. Business logic"
STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
  -X POST "$BASE_URL/topup" \
  -H "Content-Type: application/json" \
  -d '{"userId":"00000000-0000-0000-0000-000000000000","amount":100,"currency":"RUB","idempotencyKey":"smoke-nouser"}')
assert_status "POST /topup for non-existent user returns 404" 404 "$STATUS"

# ── 5. Balance for non-existent user ─────────────────────────────────────────
STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
  "$BASE_URL/balance?userId=00000000-0000-0000-0000-000000000000")
assert_status "GET /balance for non-existent user returns 404" 404 "$STATUS"

# ── 6. Security headers ─────────────────────────────────────────────────────
echo "4. Security headers"
HEADERS=$(curl -s -D - -o /dev/null "$BASE_URL/health")

if echo "$HEADERS" | grep -qi "x-powered-by"; then
  red "  ✗ X-Powered-By header should not be present"
  FAILED=$((FAILED + 1))
else
  green "  ✓ X-Powered-By header is absent"
  PASSED=$((PASSED + 1))
fi

if echo "$HEADERS" | grep -qi "x-content-type-options: nosniff"; then
  green "  ✓ X-Content-Type-Options: nosniff present (Helmet)"
  PASSED=$((PASSED + 1))
else
  red "  ✗ X-Content-Type-Options: nosniff missing"
  FAILED=$((FAILED + 1))
fi

# ── Summary ──────────────────────────────────────────────────────────────────
echo ""
echo "=== Results: $PASSED passed, $FAILED failed ==="

if [ "$FAILED" -gt 0 ]; then
  red "SMOKE TESTS FAILED"
  exit 1
fi

green "ALL SMOKE TESTS PASSED"
exit 0
