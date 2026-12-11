#!/usr/bin/env bash
set -euo pipefail
target="${1:?Rust package target required}"
node scripts/tests/platform-service-check.mjs "$target"
cargo test --locked -p clash_verge_service_ipc --features standalone --lib --bin bluelayer-mihomo-service-install --target "$target"
case "$target" in
  *-apple-darwin)
    cargo test --locked -p clash_verge_service_ipc --features standalone --lib --target "$target" core::server::tests::configured_listener_serves_authenticated_version -- --exact
    ;;
esac
cargo test --locked --target "$target" -p bluelayer --no-default-features --lib feat::clash_mode::tests
node scripts/tests/mode-routing-smoke.mjs "$target"
