# Stage & Camera

The full-viewport moonlight stage renders Kuon Shin in WebGL2 with a top-left live status badge, bust/full framing presets, wheel zoom, drag pan with click separation, three interactive model hit areas, desktop panel folding, and a narrow-screen three-snap bottom drawer.

## Sub-features

- `stage-default-bust` loads Kuon Shin in bust framing without glasses, with `.stage-badge` showing `半身 · 1.00× · <fps> fps · 鼠标跟随`.
- `camera-presets-5x` switches smoothly between `半身` and `全身` five consecutive times while clearing user zoom and pan.
- `camera-zoom-pan-reset` clamps wheel zoom to `[0.5x, 2.5x]`, pans on drag (> 5px) without triggering hit-area click reactions, and smoothly resets via `重置镜头`.
- `hit-areas-3` triggers distinct physics impulses when clicking `ahoge`, `face`, and `badge_torso`.
- `viewport-inset-layout` folds/unfolds the desktop inspector (`fold-btn` stays at identical coordinates) and cycles the `390×844` narrow drawer snap points without horizontal overflow.

## How to get to it (user POV)

- Open `http://127.0.0.1:4173/?seed=sweep-check` directly on desktop (`1440×900`) or narrow viewport (`390×844`).
- Click `半身` / `全身` or the `重置镜头` icon button in the `镜头` section of the inspector.
- Scroll the mouse wheel over the stage canvas to zoom; drag the canvas with left mouse button to pan; click the model's ahoge, face, or student-ID badge.
- Click the top-right `收起调参台` / `展开调参台` icon button on desktop, or tap the top handle bar (`切换抽屉高度`) on narrow screens.

## Driving it with ego-browser

Preconditions:

- Preview server passes Doctor at `http://127.0.0.1:4173`.
- Page `p1` is open at `http://127.0.0.1:4173/?seed=sweep-check` with `1440×900` (`dpr=2`) and `load.status === 'ready'`.

- **Default bust & badge.** Inspect `.stage-badge` and `engine.getState()` via `page.evaluate(() => ({ badge: document.querySelector('.stage-badge')?.textContent, preset: window.__KUON_SHIN_ENGINE__.engine.getState().cameraPreset, glasses: window.__KUON_SHIN_ENGINE__.engine.getState().glassesVisible }))`. Badge shows `半身`, `preset === 'bust'`, `glasses === false`, and `ac02-default-bust.png` shows the character centered in the visible left stage area.
- **Preset switch 5x.** Zoom in via `page.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 520, y: 420, deltaX: 0, deltaY: -450 })`, then alternate clicking `[aria-label="镜头"] button` (`全身` / `半身`) five times with `460ms` waits. Each switch smoothly animates and resets `engine.stats.cameraZoom` to `1.00`.
- **Zoom, drag separation & reset.** Dispatch wheel events up/down and assert `engine.stats.cameraZoom` clamps to `[0.5, 2.5]`. Query `debug.hitAreaClientPoint('face')`, press and drag `70px` over 7 steps, release, and assert `hair_bangs` physics delta `< 0.5°` (no click misfire). Click `button[aria-label="重置镜头"]` and wait `450ms`; `cameraZoom` returns to `1.00`.
- **Three hit areas.** Switch to `manual` mode, wait `500ms`, then for each ID in `['ahoge', 'face', 'badge_torso']`, query `debug.hitAreaClientPoint(id)` and dispatch CDP `mouseMoved` → `mousePressed` → `30ms` → `mouseReleased`. After `90ms`, `debug.readPhysicsAngles()` shows clear impulses (`ahoge > 5°`, `face > 1.5°`, `badge_torso > 5°`).
- **Desktop fold & narrow drawer.** On desktop click `button.fold-btn`; `aria-expanded` toggles to `"false"`, panel collapses, and `button.fold-btn` bounding rect shifts `0px`. Switch viewport via `Emulation.setDeviceMetricsOverride({ width: 390, height: 844, deviceScaleFactor: 2, mobile: true })` + `page.reload()`, capture peek drawer screenshot, click `button.drawer-handle` to reach half snap, and assert `document.documentElement.scrollWidth <= window.innerWidth`.
- **Proof.** Save `ac02-default-bust.png`, `ac11-full-body.png`, `ac11-bust-return.png`, `ac19-desktop-collapsed.png`, `ac19-narrow-peek.png`, and `ac19-narrow-half.png` under `.workflow/sweep/runtime-verify/`.

## Gotchas

- `Emulation.setDeviceMetricsOverride` is scoped to the current CDP session and resets when an `ego-browser nodejs` process exits; re-apply it at the start of every stage script and follow viewport changes with `page.reload()` so `applyInitialInset()` runs before the first WebGL frame.
- Always wait `450ms` after clicking `半身` / `全身` / `重置镜头` / `fold-btn` / `drawer-handle` because transitions ease over `360–400ms`.
- Never test hit-area click impulses while `pointer` mode is actively chasing mouse moves; switch to `manual` first so physics deltas reflect only the click reaction.
