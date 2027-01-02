#!/usr/bin/env bash
set -euo pipefail
target="${1:?Rust package target required}"
node scripts/tests/platform-service-check.mjs "$target"
cargo test --locked -p clash_verge_service_ipc --features standalone --lib --bin bluelayer-mihomo-service-install --target "$target" --bin bluelayer-mihomo-service-uninstall
case "$target" in
  x86_64-pc-windows-msvc)
    # Limit this runner to the app library and its two real routing test runs.
    export CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUNNER="node $(cygpath -am scripts/windows-test-manifest.mjs)"
    ;;
  *-apple-darwin)
    cargo test --locked -p clash_verge_service_ipc --features standalone --lib --target "$target" core::server::tests::configured_listener_serves_authenticated_version -- --exact
    ;;
esac
cargo test --locked --target "$target" -p bluelayer --no-default-features --lib feat::clash_mode::tests
node scripts/tests/mode-routing-smoke.mjs "$target"
