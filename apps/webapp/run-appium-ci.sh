#!/usr/bin/env bash
# Device end-to-end suite. The caller has already booted one Android emulator with Chrome
# and placed tenderlyTestnetData.json at the repo root. Runs from apps/webapp so the fork
# RPC file resolves, same as a local `pnpm exec wdio` run.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"

if ! adb shell pm path com.android.chrome >/dev/null; then
  echo "The emulator has no Chrome. Device tests drive the webapp in Chrome."
  adb shell pm list packages | grep -i -E 'chrome|chromium' || true
  exit 1
fi

pnpm -F webapp exec appium driver install uiautomator2
# The API 34 Play image ships Chrome 113, which the driver does not bundle a driver for.
# Downloading one is an insecure feature, so the server has to allow it or the capability is ignored.
pnpm -F webapp exec appium --address 127.0.0.1 --port 4723 \
  --allow-insecure uiautomator2:chromedriver_autodownload >"$root/appium-server.log" 2>&1 &
appium_pid=$!

cd "$root/apps/webapp"
# Same-origin stand-in for Circle. A path, so it stays out of .env.
VITE_CCTP_FORK_IRIS_URL=/__fork-iris pnpm dev >"$root/vite-dev.log" 2>&1 &
vite_pid=$!

cleanup() {
  kill "$appium_pid" "$vite_pid" 2>/dev/null || true
}
trap cleanup EXIT

wait_for() {
  local url="$1"
  local name="$2"
  local log="$3"
  for _ in $(seq 1 150); do
    if curl -sf "$url" >/dev/null; then
      return 0
    fi
    sleep 2
  done
  echo "$name did not answer. Last log lines:"
  tail -n 40 "$log" || true
  return 1
}

wait_for "http://127.0.0.1:4723/status" "Appium" "$root/appium-server.log"
wait_for "http://127.0.0.1:3000" "The dev server" "$root/vite-dev.log"

pnpm exec wdio run src/test/appium/wdio.conf.ts --logLevel error
