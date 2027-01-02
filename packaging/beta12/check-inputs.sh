#!/usr/bin/env bash
set -euo pipefail
target="${1:?}"
test "$(node -p 'require("./package.json").version')" = 1.0.7-beta.12
node scripts/verify-memory-core.mjs "$target"
# All four targets passed desktop tests in 53262650168. Recheck the
# dependency graph, service IPC and both actual core binaries used here.
node scripts/tests/platform-service-check.mjs "$target"
node scripts/tests/strict-delay-smoke.mjs "$target"
cargo test --locked -p clash_verge_service_ipc --features standalone --lib --bin bluelayer-mihomo-service-install --target "$target"
cargo test --locked -p clash_verge_service_ipc --features client,standalone --lib --target "$target" core::server::tests::configured_listener_serves_authenticated_version -- --exact
