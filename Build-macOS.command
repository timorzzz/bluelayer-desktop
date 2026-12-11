#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")"
if [[ "$(uname -s)" != Darwin ]]; then
  echo "请在装有 Xcode 命令行工具的 Mac 上运行。" >&2
  exit 1
fi
case "$(uname -m)" in
  arm64) target=aarch64-apple-darwin ;;
  x86_64) target=x86_64-apple-darwin ;;
  *) echo "此构建包支持 Apple 芯片及 Intel Mac。" >&2; exit 1 ;;
esac

for program in xcrun node rustup cargo; do
  command -v "$program" >/dev/null || { echo "缺少构建工具 $program，请查看随包的 macOS 构建说明。" >&2; exit 1; }
done
xcrun --sdk macosx --show-sdk-path >/dev/null
node -e 'if (Number(process.versions.node.split(".")[0]) < 24) { console.error("请使用 Node.js 24 或更高版本。"); process.exit(1) }'
required_pnpm="$(node -p 'require("./package.json").packageManager.split("@")[1]')"
if ! command -v pnpm >/dev/null || [[ "$(pnpm --version)" != "$required_pnpm" ]]; then
  command -v corepack >/dev/null || { echo "请先安装 pnpm $required_pnpm 或 Corepack。" >&2; exit 1; }
  shim_dir="$(mktemp -d)"
  trap 'rm -f "$shim_dir/pnpm"; rmdir "$shim_dir"' EXIT
  printf '%s\n' '#!/bin/sh' 'exec corepack pnpm "$@"' > "$shim_dir/pnpm"
  chmod 755 "$shim_dir/pnpm"
  export PATH="$shim_dir:$PATH"
fi

export BLUELAYER_BUILD_TARGET="$target" CARGO_TARGET_DIR="$PWD/target"
printf '构建 Bluelayer %s (%s)\n' "$(node -p 'require("./package.json").version')" "$target"
rustup target add "$target"
pnpm install --frozen-lockfile
node --test scripts/tests/home-route-group.test.mjs
pnpm run prebuild "$target"
node scripts/check-service-architecture.mjs "$target"
pnpm tauri build --ci --target "$target" --bundles dmg -- --locked

dmgs=("$CARGO_TARGET_DIR/$target/release/bundle/dmg/"*.dmg)
[[ -f "${dmgs[0]}" ]] || { echo "没有找到构建生成的 DMG。" >&2; exit 1; }
for dmg in "${dmgs[@]}"; do
  hdiutil verify "$dmg"
  shasum -a 256 "$dmg"
done
