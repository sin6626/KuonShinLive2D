# Inspector & Params

The right-side inspector exposes 18 live range sliders grouped into 5 collapsible sections, updating readouts at <= 30Hz directly in the DOM with manual per-parameter locking, single-parameter unlock, single-eye blink pause, scoped parameter reset, and 0px coordinate stability.

## Sub-features

- `sliders-18-live` renders 17 controllable model parameter sliders plus `physicsScale` across 5 open-by-default collapsible groups (`头部`, `眼部`, `眉部与口型`, `身体与呼吸`, `物理`).
- `slider-lock-and-single-unlock` locks a model parameter on user input (showing `button[aria-label="解锁<中文名>"]`) so pointer follow cannot override it, and returns it to live control when unlocked.
- `single-eye-lock-pauses-blink` pauses automatic blinking on both eyes while either `ParamEyeLOpen` or `ParamEyeROpen` is locked.
- `reset-params-scope` clears all parameter locks and resets `physicsScale` to `1.0` without changing expression, glasses, camera preset, or `inputMode`.
- `zero-px-coordinate-stability` keeps every slider track, readout slot, lock button, switch, expression chip, camera button, and fold button at `0px` displacement across sign/decimal changes and toast overlays on both `1440×900` and `390×844`.

## How to get to it (user POV)

- Open the app on desktop (panel expanded by default) or expand the narrow-screen drawer (`切换抽屉高度`) to the half or full snap point.
- Drag any slider (`input#param-<ParamId>`), use arrow keys / `Shift` + arrow keys, or double-click a slider to write its default value.
- Click the lock icon button (`解锁<中文名>`) on a locked row to unlock that single parameter.
- Click `重置参数` in the `参数` section header, or click any group header (`头部`, `眼部`, etc.) to collapse/expand the group and inspect the collapsed lock count badge.

## Driving it with ego-browser

Preconditions:

- Preview server passes Doctor at `http://127.0.0.1:4173`.
- Page `p1` is ready in `pointer` mode at `1440×900`.

- **Lock & resist pointer follow.** Set `input#param-ParamAngleX` to `-22` and dispatch `input` and `change` events. Assert `button[aria-label="解锁转头"]` appears. Move the mouse to `(1360, 120)` via CDP `mouseMoved` and wait `350ms`; `engine.readParams(buf)` still reads `ParamAngleX === -22`.
- **Single unlock.** Click `button[aria-label="解锁转头"]` and wait `450ms`. The lock button disappears and `ParamAngleX` smoothly follows the right-side cursor (`> 5°`).
- **Single-eye lock pauses blink.** Switch expression to `calm_truth`, lock `ParamEyeLOpen = 0.6`, and sample `ParamEyeROpen` every `40ms` for `6500ms`. Minimum `ParamEyeROpen` stays `> 0.9` (auto-blink paused for both eyes).
- **Reset params scope.** Set expression `focused`, turn glasses on, switch camera to `full`, set `physicsScale = 1.7`, and lock `ParamAngleY = 15`. Click `button.text-btn` (`重置参数`). Assert `lockedParams.size === 0`, `physicsScale === 1.0`, while `expression === 'focused'`, `glassesVisible === true`, `cameraPreset === 'full'`, and `inputMode === 'pointer'` all remain unchanged.
- **0px coordinate stability.** Measure `getBoundingClientRect()` of all `.row .track`, `.row .readout`, active `button.lock`, `.switch`, `.chip`, `.seg-item`, and `button.fold-btn`. Drive multiple sliders from positive to negative decimal extremes (`-30`, `-29.8`, `-0.95`, `1.85`) and trigger a toast overlay. Re-measure rects and assert `maxShiftPx === 0` and `scrollWidth <= innerWidth` on both `1440×900` and `390×844`.
- **Proof.** Save `ac19-desktop-1440.png` and verify `AC-15` / `AC-19` pass entries in `.workflow/sweep/runtime-verify/report.json`.

## Gotchas

- `physicsScale` (`input#param-physicsScale`) is intentionally unlockable (no lock button) and is driven from discrete `EngineUiState.physicsScale`, not `readParams(buf)`.
- When comparing `getBoundingClientRect()` before/after locking, compare `.row .track` and `.row .readout` across unlocked→locked, and compare `button.lock` across locked-positive→locked-negative (unlocked rows render an empty placeholder `<span>` with height `0`).
- Changing `input.value` directly on a React range input requires calling the native `HTMLInputElement.prototype.value` setter before dispatching `input` and `change`.
