#!/usr/bin/env bash
#
# pre-push hook: runs TypeScript compilation and unit tests before allowing push.
# Install: cp wallet/scripts/pre-push.sh .git/hooks/pre-push && chmod +x .git/hooks/pre-push
#
set -euo pipefail

WALLET_DIR="$(git rev-parse --show-toplevel)/wallet"

echo "🔍 pre-push: Running TypeScript compilation check..."
cd "$WALLET_DIR"
npx tsc --noEmit
echo "✅ TypeScript compilation OK"

echo "🧪 pre-push: Running unit tests..."
npx jest --passWithNoTests
echo "✅ Unit tests passed"

echo "✅ pre-push checks passed — pushing."
