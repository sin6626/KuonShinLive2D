# KuonShinLive2D verification map

This directory is the maintained source for verifying the user-facing behavior of KuonShinLive2D. Read this index before driving the app, then open the matching feature file as your recipe.

## Baseline preconditions

- Production bundle `dist/` is built via `pnpm build` and passes `python3 scripts/verify-parts.py`.
- `pnpm preview --host 127.0.0.1 --port 4173 --strictPort` is started by the current verification run and passes the Doctor check in [../SKILL.md](../SKILL.md).
- Browser runs use `ego-browser` with the `Sin (Chrome)` profile (`Profile 6`) inside a dedicated task space; never touch the user's regular Google Chrome.
- Determinism-sensitive journeys load `http://127.0.0.1:4173/?seed=sweep-check`.

## Driving conventions

- Start every recipe from the baseline ready state (`load.status === 'ready'`, `1440×900` desktop unless testing narrow `390×844`).
- Prefer accessible names, `aria-label`, `role`, and `#param-<ParamId>` over pixel guesses; for canvas hit areas, query `window.__KUON_SHIN_ENGINE__.debug.hitAreaClientPoint(id)` before dispatching real CDP mouse events.
- Keep every `page.evaluate()` under `10s`; execute multi-second waits in Node via `page.waitForTimeout(ms)`.
- Restore state or open a clean tab inside the same task space when injecting `Page.addScriptToEvaluateOnNewDocument` stubs, and close extra tabs before finishing.
- Never remove proof artifacts under `.workflow/sweep/runtime-verify/` during cleanup.

## Proof and skip reporting

- Capture both the action and the observable end state (DOM text/state, numeric metrics, and screenshots where visual fidelity matters).
- Assert network same-origin (`performance.getEntriesByType('resource')` + CDP `Network.requestWillBeSent`) and zero uncaught errors / `unhandledrejection`.
- On hosts that have a physical webcam, mark hardware `NO_CAMERA` as `SKIP` with `realVideoCount`, then verify `NO_CAMERA` via an injected `enumerateDevices: () => []` stub; never report a stub run as a real-hardware pass.
- AC-18c (external physical webcam tracking quality) is manually verified by Sin and does not block V1 automated passes.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior, followed by exactly four H2 sections in this order:

1. `Sub-features` — short IDs with one line per behavior.
2. `How to get to it (user POV)` — every user entry point.
3. `Driving it with ego-browser` — starts with `Preconditions:` and pairs each user action with an exact command and observable result.
4. `Gotchas` — traps that can invalidate or slow down a verification run.

## Features

- [Stage & Camera](./stage-and-camera.md) covers initial bust rendering, stage badge, bust/full preset switching, wheel zoom, safe pan drag without click misfire, camera reset, 3 hit areas, desktop fold, and narrow 3-snap drawer.
- [Inspector & Params](./inspector-and-params.md) covers the 18 sliders with 30Hz zero-allocation readouts, manual locking and single unlock, single-eye lock blink pause, reset params scope, collapsible groups, and 0px layout stability.
- [Expressions & Showcase](./expressions-and-showcase.md) covers the 5 character expression presets, independent glasses switch, 20-second showcase choreography, snapshot save/exit/non-interrupt rules, and seeded organic idle animation.
- [Camera Tracking & Errors](./camera-tracking-and-errors.md) covers local MediaPipe face tracking, 1-second no-face debounce, all degraded error notices, zero-external-network enforcement, and WebGL2/rig failure recovery.
