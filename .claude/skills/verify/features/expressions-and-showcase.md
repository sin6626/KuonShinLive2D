# Expressions & Showcase

Users can switch among five Kuon Shin character expressions, toggle independent elliptical purple glasses, observe seeded organic breathing and blinking, and launch a 20-second choreographed showcase with snapshot restoration and explicit non-interrupting controls.

## Sub-features

- `expressions-5` smoothly interpolates (`250–350ms`) across `平静求真`, `好奇`, `认真专注`, `微愣`, and `困倦疲惫` without overwriting glasses visibility.
- `glasses-independent` smoothly fades the glasses in/out via the `眼镜` switch and preserves parallax alignment across extreme head rotations.
- `idle-organic-seeded` produces continuous sinusoidal breathing and >= 2 natural random blinks in 15 seconds, reproducible with `?seed=sweep-check`.
- `showcase-20s-snapshot` clears slider locks on entry, plays head/body motion, expression cycling, and glasses toggles over 20 seconds while syncing panel highlights, stays running on non-interrupting actions (model hit, camera zoom/drag/preset/reset, `physicsScale`), and restores `{ previousMode, expression, glasses }` on exit.

## How to get to it (user POV)

- Click any of the five buttons in the `表情` chip grid (`平静求真`, `好奇`, `认真专注`, `微愣`, `困倦疲惫`).
- Toggle the `眼镜` switch in the `开关` section.
- Toggle the `自动演示` switch in the `开关` section to start or stop showcase mode.
- Load `http://127.0.0.1:4173/?seed=sweep-check` and leave the cursor idle for 15 seconds to inspect deterministic idle motion.

## Driving it with ego-browser

Preconditions:

- Preview server passes Doctor at `http://127.0.0.1:4173`.
- Page `p1` is loaded at `http://127.0.0.1:4173/?seed=sweep-check` (`1440×900`) with `load.status === 'ready'`.

- **Seeded 15s organic idle.** Record `ParamBreath` (slot 16) and `ParamEyeLOpen` (slot 3) every `40ms` via `window` timer while Node waits `15200ms` in two chunks (`7600ms` × 2). Assert breath span `>= 0.85` and blink count `>= 2`.
- **All 5 expressions.** Click each button in `[aria-label="表情"]` (`平静求真` → `好奇` → `认真专注` → `微愣` → `困倦疲惫`), waiting `360ms` each. Assert `engine.getState().expression` matches `calm_truth`, `curious`, `focused`, `startled`, `sleepy` in order.
- **Independent glasses & extreme yaw.** Click the `眼镜` switch (`label.sw-row` containing `眼镜` → `[role="switch"]`), wait `320ms`, assert `glassesVisible === true`, capture `ac10-glasses-front.png`, then test `ParamAngleX = 30, ParamAngleY = 12` (`ac10-glasses-yaw30.png`) and `ParamAngleX = -30, ParamAngleY = -12` (`ac10-glasses-yaw-neg30.png`). Toggle `眼镜` off and confirm `glassesVisible === false`.
- **20s showcase & snapshot rules.** Set `pointer` mode + `curious` expression + `glassesVisible = true`. Click the `自动演示` switch and sample `expression`, `glassesVisible`, and `ParamAngleX` every `250ms` across `20200ms` (split into two `10100ms` waits). Mid-showcase, adjust `physicsScale = 1.4` and verify `inputMode` stays `'showcase'`; capture `ac14-showcase-20s.png`. Confirm at least 3 expressions and both glasses states (`true` & `false`) were observed. Click `自动演示` switch off and assert state restores to `{ inputMode: 'pointer', expression: 'curious', glassesVisible: true }`.
- **Proof.** Inspect `ac10-glasses-*.png`, `ac14-showcase-20s.png`, and `AC-13` / `AC-14` assertions in `.workflow/sweep/runtime-verify/report.json`.

## Gotchas

- Never use a single `page.evaluate()` containing a 15s or 20s sleep; always keep the timer in `window` and wait from Node with `page.waitForTimeout()`.
- In `camera` mode, the entire `[aria-label="表情"]` toggle group is disabled and shows the hint `面捕时表情跟着你的脸走`; test expression switching only outside `camera` mode.
- Wait at least `250ms` after toggling glasses so the `220ms` opacity transition finishes before capturing visual proof.
