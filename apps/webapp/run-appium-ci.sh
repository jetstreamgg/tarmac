#!/usr/bin/env bash
# Device end-to-end suite. The caller has already booted one Android emulator with Chrome
# and placed tenderlyTestnetData.json at the repo root. Appium and WebdriverIO come from
# apps/device-tests. The dev server stays the webapp. The suite runs from apps/device-tests
# so the fork RPC path (../../tenderlyTestnetData.json) still reaches the repo root.
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$root"

if ! adb shell pm path com.android.chrome >/dev/null; then
  echo "The emulator has no Chrome. Device tests drive the webapp in Chrome."
  adb shell pm list packages | grep -i -E 'chrome|chromium' || true
  exit 1
fi

# The driver is a lockfile dependency (appium-uiautomator2-driver@8.7.3). Register
# that copy. `appium driver install uiautomator2` would fetch an unpinned release.
driver_pkg="$(
  cd "$root/apps/device-tests" &&
    pnpm exec node --input-type=module -e "import {createRequire} from 'node:module'; console.log(createRequire(import.meta.url).resolve('appium-uiautomator2-driver/package.json'))"
)"
pnpm -F device-tests exec appium driver install --source=local "$(dirname "$driver_pkg")"

# The API 34 Play image ships Chrome 113. This is that chromedriver, checksummed,
# instead of the driver's runtime autodownload.
chrome_dir="$root/.ci-chromedriver"
mkdir -p "$chrome_dir"
curl -fsSL -o "$chrome_dir/chromedriver_linux64.zip" \
  "https://chromedriver.storage.googleapis.com/113.0.5672.63/chromedriver_linux64.zip"
echo "126151e17b5e42a39d6945f1df2b675d08ad2c79b469a84ecca3aa32f9b9a127  chromedriver_linux64.zip" |
  (cd "$chrome_dir" && sha256sum -c)
unzip -o "$chrome_dir/chromedriver_linux64.zip" -d "$chrome_dir"
chmod +x "$chrome_dir/chromedriver"
export CHROMEDRIVER_EXECUTABLE="$chrome_dir/chromedriver"

pnpm -F device-tests exec appium --address 127.0.0.1 --port 4723 >"$root/appium-server.log" 2>&1 &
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
  # The server log includes execute() arguments, which hold the fork RPC URLs.
  tail -n 40 "$log" |
    sed -E 's#https://[^[:space:]'\''"]*tenderly\.co/[^[:space:]'\''"]*#https://tenderly.example/redacted#g' || true
  return 1
}

wait_for "http://127.0.0.1:4723/status" "Appium" "$root/appium-server.log"
wait_for "http://127.0.0.1:3000" "The dev server" "$root/vite-dev.log"

cd "$root/apps/device-tests"
pnpm exec wdio run src/wdio.conf.ts --logLevel error
