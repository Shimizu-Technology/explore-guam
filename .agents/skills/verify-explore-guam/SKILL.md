---
name: verify-explore-guam
description: Verify the private Explore Guam web viewer after changes to the island, neighborhood, controls, offline data or local launch.
---

# Verify Explore Guam

Read the [journey map](features/README.md). Record each scenario as `not_run` until you exercise it. Keep the viewer private and loopback only. There is no database, account, location permission, hosted preview or external asset provider.

## Launch

Use Node 22.22.0 from the repo root. On a fresh checkout run `npm ci` and `npx playwright install chromium` before going offline. Run `npm run build`. Use local-dev-lifecycle to record the baseline and claim each new process and tab immediately with your hook session and owner. Check the selected port with `lsof -nP -iTCP:4189 -sTCP:LISTEN`. Pick another free port if occupied.

## Doctor

Run `npm run doctor` before driving. It checks Node, dependencies, the five packaged inputs, bundle freshness and Chromium. Rebuild on any source or data change. Confirm the intended commit with `git rev-parse HEAD`. Never reuse a listener from a previous run.

## Drive

The Playwright tests start their own production server, refuse an occupied port and isolate each browser context. Keep the default single worker. Use a fresh evidence folder for each invocation.

```sh
export GUAM_TEST_PORT=4189
export CAPTURE_EVIDENCE=0
run=$(mktemp -d "${TMPDIR:-/tmp}/guam.XXXXXX")
proof="$HOME/.local/state/verify/explore-guam/$(basename "$run")"
mkdir -p "$proof"
rmdir "$run"
git rev-parse HEAD > "$proof/revision"
GUAM_METAL=1 npx playwright test tests/e2e/integrated.spec.ts --grep 'both marker' --trace on --output "$proof/trace" > "$proof/drive.log" 2>&1
```

Read the exit code and log. The sample drives the two entry paths at both widths. On systems without Metal omit `GUAM_METAL=1` and record the actual renderer. Use the other specs in the map for full coverage. For a guided browser visit use `PORT=4189 npm run start:local` separately. Check the printed PID against your listener. Use an isolated T3 incognito tab with reuse disabled when requested. A usable 3D launch shows Guam, Cocos Island and the active neighborhood marker. A static map counts only for fallback checks.

At 390 px check both of these expressions in the page on the island, street and overlay states.

```js
document.documentElement.scrollWidth <= window.innerWidth
Array.from(document.querySelectorAll('[role="tablist"], [data-scroll-row]'))
  .every(row => new Set(Array.from(row.children, child => child.offsetTop)).size <= 1)
```

## Evidence

Keep the run ID, revision, commands, exit codes, action traces, screenshots and observed state in the proof folder outside Git. Confirm zero blocked outbound requests and zero browser errors. Use real controls with no internal position setters. Stub only failure boundaries such as missing data. On macOS with a free port run `npm run verify:local -- --gpu --port 4187` and save stdout and stderr there. Elsewhere omit `--gpu`. Record graphics mode and timing against 5 s overview, 8 s detail and 33 ms median for at least 30 seconds of accelerated movement. Report simulated touch separately from physical hardware. A missing hardware run stays pending.

## Cleanup

Playwright tears down its own server and contexts. Close only the tabs you opened and stop any manual server with Ctrl+C in its terminal. Use `dev-lifecycle cleanup --session "$session" --owner "$owner" --execute` with the recorded hook session and owner after checking the machine profile. Verify status and that your port is free. Retain the proof folder and check its log and trace files after cleanup.
