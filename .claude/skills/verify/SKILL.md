---
name: verify
description: "Drive and verify the KuonShinLive2D WebGL2 2.5D Live2D preview studio in ego-browser: launch the production preview, run doctor health checks, exercise stage camera/params/expressions/showcase/local MediaPipe face tracking/error recovery through real user controls, capture screenshots and structured proof under .workflow/sweep/runtime-verify/, and clean up cleanly."
---

# KuonShinLive2D Verification Skill

This skill drives the live **KuonShinLive2D** web application (`dist/` served via `pnpm preview`, powered by 42 native 2K transparent parts under `assets/parts-v2/`) in **ego-browser** (`Sin (Chrome)` / `Profile 6`) and proves user-facing behavior across 23 checks covering AC-01 through AC-20 and specialized gates (except AC-18c external USB webcam, which Sin verifies manually).

Read [features/README.md](./features/README.md) before driving individual journeys.

## Launch

1. Build the latest production bundle if `dist/` is stale or absent:

```bash
pnpm build
```

2. Pick an unused local port (default `4173`; use another port such as `4174` if running side by side) and start `pnpm preview` in its own process group while recording its PID into a scratch file:

```bash
lsof -i :4173 -sTCP:LISTEN || true
node -e '
const { spawn } = require("node:child_process");
const fs = require("node:fs");
fs.mkdirSync(".workflow/sweep/runtime-verify", { recursive: true });
const child = spawn("pnpm", ["preview", "--host", "127.0.0.1", "--port", "4173", "--strictPort"], {
  detached: true,
  stdio: "ignore",
});
fs.writeFileSync(".workflow/sweep/runtime-verify/.preview.pid", String(child.pid));
child.unref();
console.log("preview pid:", child.pid);
'
```

3. Wait until the app is **usable** (not only listening):
   - HTTP `GET http://127.0.0.1:4173/` returns `200`;
   - Inside `ego-browser`, `window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready'` and `engine.stats.glObjectCount > 0`.

## Doctor

Run this read-only check before driving or whenever behavior looks wrong:

```bash
node -e '
const fs = require("node:fs");
const required = [
  "dist/index.html",
  "dist/assets/rig/shin.rig.json",
  "dist/assets/parts-v2/face_base.png",
  "dist/mediapipe/wasm/vision_wasm_internal.wasm",
  "dist/mediapipe/models/face_landmarker.task",
];
const missing = required.filter((p) => !fs.existsSync(p));
fetch("http://127.0.0.1:4173/").then(async (r) => {
  const html = await r.text();
  const ok = r.ok && html.includes("id=\"root\"") && missing.length === 0;
  console.log(JSON.stringify({ ok, status: r.status, missing }));
  process.exit(ok ? 0 : 1);
}).catch((e) => { console.error(e.message); process.exit(1); });
'
ego-browser nodejs -e '
const profs = await profiles();
const sin = profs.find((p) => p.name === "Sin (Chrome)");
console.log(JSON.stringify({ hasSinProfile: Boolean(sin), profileId: sin?.id ?? null, spaces: (await listTaskSpaces()).length }));
'
```

Proceed only when `ok === true` and `hasSinProfile === true`. Never drive an unknown server already occupying the port, and never touch the user's regular Google Chrome browser.

## Drive

Run browser steps through non-session `ego-browser nodejs` using the `Sin (Chrome)` profile and a dedicated task space name (e.g., `KuonShinLive2D verify-run`):

- **Viewport switching:** call `await page.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile })` followed by `await page.reload()`. Use `1440×900` (`mobile: false`) for desktop and `390×844` (`mobile: true`) for narrow drawer tests.
- **Evaluate budget:** keep every single `page.evaluate()` call under `10s`. For 15s/20s/30s windows, start a timer inside `window`, wait in Node with `await page.waitForTimeout(ms)`, then read results in a second `page.evaluate()`.
- **Stable handles (real DOM selectors from `src/ui/`):**
  - Stage badge: `.stage-badge`, `.badge-zoom`, `.badge-fps`, `.badge-mode-live`
  - Camera presets & reset: `[aria-label="镜头"] button` (`半身` / `全身`), `button[aria-label="重置镜头"]`
  - Switches: `label.sw-row` containing `眼镜` / `鼠标跟随` / `自动演示` / `摄像头面捕` → `[role="switch"]`
  - Expressions: `[aria-label="表情"] button` (`平静求真`, `好奇`, `认真专注`, `微愣`, `困倦疲惫`)
  - Sliders & locks: `input#param-<ParamId>` (`ParamAngleX`..`ParamBreath`, `physicsScale`), `output[for="param-<ParamId>"]`, `button[aria-label="解锁<中文名>"]`, `button.text-btn` (`重置参数`)
  - Desktop fold & narrow drawer: `button.fold-btn`, `.drawer`, `button.drawer-handle[aria-label="切换抽屉高度"]`
  - Overlays & errors: `.stage-loading`, `.stage-card[role="alert"]`, `.stage-float:not([data-hidden]) .pill`, `.stage-toast`
- **Controlled debug bridge (`window.__KUON_SHIN_ENGINE__`):** use only for measurement/targeting (`engine.stats`, `engine.readParams(buf)`, `debug.sampleIrisMask()`, `debug.readPhysicsAngles()`, `debug.hitAreaClientPoint(id)`). Exercise user journeys through real UI controls and CDP mouse/wheel events.
- **Fault injection:** use idempotent `Page.addScriptToEvaluateOnNewDocument` stubs for `PERMISSION_DENIED`, `INSECURE_CONTEXT`, animated `canvas.captureStream(30)` virtual stream (AC-18b), null WebGL2, and corrupt Rig responses.

Follow the 4 feature maps for exact step-by-step recipes:

- [Stage & Camera](./features/stage-and-camera.md)
- [Inspector & Params](./features/inspector-and-params.md)
- [Expressions & Showcase](./features/expressions-and-showcase.md)
- [Camera Tracking & Errors](./features/camera-tracking-and-errors.md)

## Evidence

Write all proof artifacts into `.workflow/sweep/runtime-verify/` (gitignored):

- Structured verification report: `.workflow/sweep/runtime-verify/report.json`
- Keyframe screenshots: `.workflow/sweep/runtime-verify/*.png` and overview sheet `.workflow/sweep/runtime-verify/verify-contact-sheet.png`

Proof rules:
- Record the user action and resulting state, not only a final static screenshot.
- Verify side effects alongside visuals: zero external `http(s)` requests via `performance.getEntriesByType('resource')` + CDP `Network.requestWillBeSent`, zero `console.error` / uncaught exceptions / `unhandledrejection`, virtual stream `MediaStreamTrack.readyState === 'ended'`, and `engine.stats.glObjectCount === 0` after `destroy()`.
- **MediaPipe console whitelist (AC-18b only):** during local MediaPipe execution, only the known Emscripten stderr info line `^INFO: Created TensorFlow Lite XNNPACK delegate for CPU\.$` (logged at `console.error`) and warnings from `gl_context.cc` (`OpenGL error checking is disabled`) / `inference_feedback_manager.cc` (`Disabling support for feedback tensors`) are allowed; any other error fails verification.

## Cleanup

Always tear down browser spaces and the preview process you started, even after a failure. Never kill by process name (`pkill`/`killall`), and never delete proof files in `.workflow/sweep/runtime-verify/`:

```bash
# 1. Close only the ego-browser task space(s) created by this run
node -e '
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const body = fs.readFileSync("scripts/verify-runtime/99-cleanup.ego.js", "utf8");
const cfg = { spaceId: null, spaceName: "KuonShinLive2D verify-run" };
spawnSync("ego-browser", ["nodejs"], { input: `const __VERIFY_CONFIG__ = ${JSON.stringify(cfg)};\n${body}`, stdio: ["pipe", "inherit", "inherit"] });
'

# 2. Terminate only the recorded preview process group and remove the PID file
node -e '
const fs = require("node:fs");
const pidFile = ".workflow/sweep/runtime-verify/.preview.pid";
if (fs.existsSync(pidFile)) {
  const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
  if (Number.isFinite(pid) && pid > 0) {
    try { process.kill(-pid, "SIGTERM"); } catch { try { process.kill(pid, "SIGTERM"); } catch {} }
  }
  fs.unlinkSync(pidFile);
}
'

# 3. Verify zero listening processes on port 4173 and confirm proof files survived
lsof -i :4173 -sTCP:LISTEN || echo "port 4173 free"
ls -la .workflow/sweep/runtime-verify/
```

## Helpers

- **Full automated runtime verification (23 checks covering AC-01..AC-20 and specialized gates; launches preview, runs all 5 stages, builds contact sheet, writes `report.json`, and cleans up automatically):**

```bash
node scripts/verify-runtime.mjs
# Optional custom port / output directory:
node scripts/verify-runtime.mjs --port 4174 --out .workflow/sweep/runtime-verify-custom
```

- **Offline v2 42-part (`assets/parts-v2/`) & `<= 24 MB` VRAM asset gate (v1 `scripts/verify-parts.py` is kept only as historical reference):**

```bash
python3 scripts/verify-parts-v2.py
```

- **Stage scripts orchestrated by `scripts/verify-runtime.mjs`:**
  - `scripts/verify-runtime/01-perf-and-zero-external.ego.js`
  - `scripts/verify-runtime/02-iris-mask-48.ego.js`
  - `scripts/verify-runtime/03-interactions-physics-showcase.ego.js`
  - `scripts/verify-runtime/04-camera-and-errors.ego.js`
  - `scripts/verify-runtime/05-layout-and-resilience.ego.js`
  - `scripts/verify-runtime/99-cleanup.ego.js`
