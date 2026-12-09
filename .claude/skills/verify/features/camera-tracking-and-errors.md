# Camera Tracking & Errors

Optional local MediaPipe ARKit 52 face tracking loads lazily from local static assets with zero external network traffic, debounces missing faces after 1 second, cleanly releases tracks on stop, degrades gracefully across all five error codes, and recovers from WebGL2 loss or rig load errors.

## Sub-features

- `lazy-zero-external` never calls `getUserMedia` or fetches `/mediapipe/` on initial load and emits zero external HTTP(S) requests throughout MediaPipe init, inference, and close (telemetry patched out at build time).
- `degraded-error-toasts` maps `NO_CAMERA`, `PERMISSION_DENIED`, `DEVICE_BUSY`, `INSECURE_CONTEXT`, and `MODEL_LOAD_FAILED` to Chinese toast copy, resets the camera switch, reverts `inputMode` to `previousMode`, and hides the `重试` button exclusively for `INSECURE_CONTEXT`.
- `virtual-stream-1s-no-face` runs local `/mediapipe/wasm` + `/mediapipe/models/face_landmarker.task` against an animated `canvas.captureStream(30)` stream, switches `faceDetected` to `false` with the `未检测到人脸` pill after 1 wall-clock second, and ends all tracks (`readyState === 'ended'`) on stop.
- `webgl-and-rig-resilience` survives `WEBGL_lose_context` restore, holds `glObjectCount === 0` across 10 fresh-canvas create/destroy cycles with zero leak logs, shows a no-button card on missing WebGL2, and recovers via `重试` on corrupt Rig JSON.

## How to get to it (user POV)

- Toggle the `摄像头面捕` switch in the `开关` section to start or stop face tracking.
- When tracking degrades, read the bottom floating toast (`面捕没有打开`) and click `关闭` or `重试` (absent on `INSECURE_CONTEXT`).
- When model loading fails, read the center `.stage-card[role="alert"]` (`模型没加载出来`) and click `重试`; when WebGL2 is unavailable, read `这个浏览器打不开 WebGL2`.

## Driving it with ego-browser

Preconditions:

- Preview server passes Doctor at `http://127.0.0.1:4173`.
- Open a fresh page (`await task.newPage()`) for each `Page.addScriptToEvaluateOnNewDocument` stub so stubs never leak between cases, and close each extra page afterward.

- **Real `NO_CAMERA` (or stub fallback).** Probe `navigator.mediaDevices.enumerateDevices()`. If `videoinput` count is `0`, click the `摄像头面捕` switch directly; otherwise record `SKIP` for hardware and re-run with `enumerateDevices: () => []`. Assert `cameraTracking` is `{ phase: 'degraded', errorCode: 'NO_CAMERA' }`, switch resets to `aria-checked="false"`, `inputMode === 'pointer'`, toast displays `面捕没有打开` / `没找到摄像头，已切回鼠标跟随。` with `重试` and `关闭`, zero `/mediapipe/` requests, and zero uncaught exceptions. Capture `ac17-no-camera-toast.png`.
- **Stub `PERMISSION_DENIED` & `INSECURE_CONTEXT`.** On separate tabs inject: (1) `getUserMedia` rejecting with `new DOMException('Permission denied', 'NotAllowedError')` → assert `PERMISSION_DENIED` toast with `重试`; (2) `navigator.mediaDevices = undefined` → assert `INSECURE_CONTEXT` toast containing `不是 https 或 localhost`, button list `['关闭']` (strictly no `重试`).
- **AC-18b animated virtual stream + zero external + whitelist.** On a fresh tab with `Network.enable`, `Runtime.enable`, and `Log.enable`, inject `enumerateDevices` (1 `videoinput`) and `getUserMedia` returning an rAF-animated `640×480` `canvas.captureStream(30)`. Navigate to `/?seed=ac18b`, wait `ready`, click `摄像头面捕`, poll until `phase === 'active'`, wait `1400ms`, assert `faceDetected === false` and visible `.pill` text `未检测到人脸` (capture `ac18b-no-face-pill.png`). Click `摄像头面捕` off, wait `600ms`, and assert: all virtual tracks have `readyState === 'ended'`, `inputMode === 'manual'`, zero external `http(s)` requests in both `performance.getEntriesByType('resource')` and CDP `Network.requestWillBeSent`, zero uncaught exceptions, and zero `console.error` outside `^INFO: Created TensorFlow Lite XNNPACK delegate for CPU\.$`.
- **AC-20 WebGL loss, 10x destroy & error cards.** Trigger `WEBGL_lose_context` `loseContext()` → `80ms` → `restoreContext()` and assert `glObjectCount > 0`. Loop 10 times creating a fresh `<canvas>` + `window.__KUON_SHIN_ENGINE__.createLive2DEngine()` → `attach` → `ready` → `destroy()`, asserting `glObjectCount === 0` every time and zero WebGL leak entries in `Log.entryAdded`. On dedicated tabs stub `getContext('webgl2') => null` (capture `ac20-no-webgl2.png`, assert `buttonCount === 0` and `.stage-badge` hidden) and one-shot corrupt `/assets/rig/shin.rig.json` (capture `ac20-rig-error.png`, click `重试`, assert `load.status === 'ready'`).
- **Proof.** Confirm `ac17-no-camera-toast.png`, `ac18b-no-face-pill.png`, `ac20-no-webgl2.png`, `ac20-rig-error.png`, and `AC-16`/`AC-17`/`AC-18b`/`AC-20` in `.workflow/sweep/runtime-verify/report.json`.

## Gotchas

- `@mediapipe/tasks-vision@1.3.0` prints `INFO: Created TensorFlow Lite XNNPACK delegate for CPU.` via `console.error` (Emscripten stderr). Whitelist that exact line during AC-18b only; do not whitelist general errors or allow it outside MediaPipe runs.
- Always wait `600ms` after clicking `摄像头面捕` off before reading CDP `Network.requestWillBeSent` so any regression in `landmarker.close()` telemetry suppression is guaranteed to be caught.
- A static un-animated `<canvas>` passed to `captureStream(30)` can stall Chromium video frame delivery; always repaint the canvas on `requestAnimationFrame` until `track.stop()`.
