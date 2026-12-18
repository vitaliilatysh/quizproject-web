#!/usr/bin/env bash
set -euo pipefail

# Package installation and disposable Docker fixtures have no shared state.
# Keep their output live so GitHub processes fixture credential masks promptly.
(
  npm ci
  npx playwright install --with-deps chromium
  cat > playwright.pair.config.ts <<'CONFIG'
import { defineConfig } from '@playwright/test';
import base from './playwright.config';
const { webServer, ...config } = base;
export default defineConfig(config);
CONFIG
) &
browser_pid=$!
bash "${PAIR_FIXTURE:?}" start &
fixtures_pid=$!

# Reap both children even when one fails. The action's always() cleanup then
# removes the fixtures, and browser execution only starts after both succeeded.
browser_status=0
wait "$browser_pid" || browser_status=$?
fixtures_status=0
wait "$fixtures_pid" || fixtures_status=$?
if (( browser_status != 0 )); then exit "$browser_status"; fi
exit "$fixtures_status"
