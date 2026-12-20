#!/usr/bin/env bash
set -euo pipefail
target="${1:?}"
test "$(node -p 'require("./package.json").version')" = 1.0.7-beta.7
node scripts/verify-memory-core.mjs "$target"
# The exact desktop sources already passed the full three-target workflow 50600432908.
# Intel is a fourth native target, so run the desktop tests there as well.
if [[ "$target" == x86_64-apple-darwin ]]; then
  bash packaging/check-target.sh "$target"
  cargo test --locked --target "$target" -p bluelayer --no-default-features --lib -- memory core::manager::input::tests cmd::panel::tests module::lightweight_session::tests
else
  node scripts/tests/platform-service-check.mjs "$target"
  cargo test --locked -p clash_verge_service_ipc --features standalone --lib --bin bluelayer-mihomo-service-install --target "$target"
fi
