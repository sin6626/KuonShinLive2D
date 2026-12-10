#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const STAGES_DIR = path.join(__dirname, 'verify-runtime');
const DEFAULT_PORT = 4173;
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, '.workflow/sweep/runtime-verify');
const SPACE_NAME = 'KuonShinLive2D runtime-verify';
const MAX_TEXTURE_BYTES = 24 * 1024 * 1024;
const CUBISM_SDK_RE = /live2dcubismcore|pixi-live2d-display|@framework\/live2d|cubismsdk|cubismcore/i;

function parseArgs(argv) {
	let port = DEFAULT_PORT;
	let outDir = DEFAULT_OUT_DIR;
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--port' && argv[i + 1]) {
			port = Number(argv[++i]);
		} else if (arg === '--out' && argv[i + 1]) {
			outDir = path.resolve(argv[++i]);
		}
	}
	return { port, outDir };
}

function collectTextFiles(dirPath, out = []) {
	if (!fs.existsSync(dirPath)) return out;
	for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
		const full = path.join(dirPath, entry.name);
		if (entry.isDirectory()) {
			collectTextFiles(full, out);
		} else if (entry.isFile() && /\.(html|js|mjs|cjs|css|json)$/i.test(entry.name)) {
			out.push(full);
		}
	}
	return out;
}

function runStaticGates() {
	const partsRun = spawnSync('python3', ['scripts/verify-parts-v2.py'], {
		cwd: REPO_ROOT,
		encoding: 'utf8',
	});
	const partsPassed =
		partsRun.status === 0 && (partsRun.stdout || '').includes('OVERALL: PASS');

	const distDir = path.join(REPO_ROOT, 'dist');
	const requiredDistFiles = [
		path.join(distDir, 'index.html'),
		path.join(distDir, 'assets/rig/shin.rig.json'),
		path.join(distDir, 'mediapipe/wasm/vision_wasm_internal.wasm'),
		path.join(distDir, 'mediapipe/models/face_landmarker.task'),
	];
	const missingDistFiles = requiredDistFiles.filter((f) => !fs.existsSync(f));

	const scanTargets = [
		path.join(REPO_ROOT, 'package.json'),
		path.join(REPO_ROOT, 'pnpm-lock.yaml'),
		...collectTextFiles(distDir),
	];
	const cubismHits = [];
	const telemetryHits = [];
	for (const filePath of scanTargets) {
		if (!fs.existsSync(filePath)) continue;
		const content = fs.readFileSync(filePath, 'utf8');
		if (CUBISM_SDK_RE.test(content)) {
			cubismHits.push(path.relative(REPO_ROOT, filePath));
		}
		if (filePath.startsWith(distDir) && content.includes('odml.pa.googleapis.com')) {
			telemetryHits.push(path.relative(REPO_ROOT, filePath));
		}
	}

	return {
		partsPassed,
		partsExitCode: partsRun.status,
		missingDistFiles: missingDistFiles.map((f) => path.relative(REPO_ROOT, f)),
		cubismHits,
		telemetryHits,
	};
}

async function waitForServer(url, timeoutMs = 10000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const res = await fetch(url);
			if (res.ok) return;
		} catch {}
		await new Promise((r) => setTimeout(r, 150));
	}
	throw new Error(`Preview server did not become ready at ${url} within ${timeoutMs}ms`);
}

function startPreviewServer(port) {
	const child = spawn(
		'pnpm',
		['preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
		{
			cwd: REPO_ROOT,
			detached: true,
			stdio: ['ignore', 'pipe', 'pipe'],
		},
	);
	let logs = '';
	child.stdout.on('data', (chunk) => {
		logs += chunk.toString();
	});
	child.stderr.on('data', (chunk) => {
		logs += chunk.toString();
	});
	return { child, getLogs: () => logs };
}

async function stopPreviewServer(child) {
	if (!child || child.exitCode !== null) return;
	const killGroup = (signal) => {
		try {
			process.kill(-child.pid, signal);
		} catch {
			try {
				child.kill(signal);
			} catch {}
		}
	};
	killGroup('SIGTERM');
	const deadline = Date.now() + 3000;
	while (child.exitCode === null && Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, 100));
	}
	if (child.exitCode === null) {
		killGroup('SIGKILL');
	}
}

function runEgoStage(stageFile, config, timeoutMs = 120000) {
	const filePath = path.join(STAGES_DIR, stageFile);
	const body = fs.readFileSync(filePath, 'utf8');
	const script = `const __VERIFY_CONFIG__ = ${JSON.stringify(config)};\n${body}`;

	const proc = spawnSync('ego-browser', ['nodejs'], {
		cwd: REPO_ROOT,
		input: script,
		encoding: 'utf8',
		timeout: timeoutMs,
		maxBuffer: 20 * 1024 * 1024,
	});

	const stdout = proc.stdout || '';
	const stderr = proc.stderr || '';
	const combined = `${stdout}\n${stderr}`;
	if (proc.status !== 0) {
		throw new Error(
			`Stage ${stageFile} failed (exit=${proc.status}, signal=${proc.signal ?? 'none'}):\n${combined}`,
		);
	}

	const lines = combined.split(/\r?\n/);
	const resultLine = [...lines].reverse().find((line) => line.startsWith('@@RESULT '));
	if (!resultLine) {
		throw new Error(`Stage ${stageFile} did not emit @@RESULT line.\nOUTPUT:\n${combined}`);
	}
	return JSON.parse(resultLine.slice('@@RESULT '.length));
}

function buildContactSheet(outDir, screenshots) {
	const existing = screenshots.filter((p) => fs.existsSync(p));
	if (existing.length === 0) return null;
	const sheetPath = path.join(outDir, 'verify-contact-sheet.png');
	const py = `
import json, math, os, sys
from PIL import Image, ImageDraw

paths = json.loads(sys.argv[1])
out_path = sys.argv[2]
cols = 4
cell_w, cell_h, label_h, pad = 420, 260, 28, 12
rows = math.ceil(len(paths) / cols)
canvas = Image.new("RGB", (cols * (cell_w + pad) + pad, rows * (cell_h + label_h + pad) + pad), (17, 14, 27))
draw = ImageDraw.Draw(canvas)

for idx, p in enumerate(paths):
    r, c = divmod(idx, cols)
    x0 = pad + c * (cell_w + pad)
    y0 = pad + r * (cell_h + label_h + pad)
    img = Image.open(p).convert("RGB")
    img.thumbnail((cell_w, cell_h), Image.Resampling.LANCZOS)
    ox = x0 + (cell_w - img.width) // 2
    oy = y0 + label_h + (cell_h - img.height) // 2
    draw.rectangle([x0, y0, x0 + cell_w, y0 + label_h + cell_h], outline=(60, 52, 86), width=1)
    draw.text((x0 + 8, y0 + 6), os.path.basename(p), fill=(235, 229, 245))
    canvas.paste(img, (ox, oy))

canvas.save(out_path)
`;
	const res = spawnSync('python3', ['-c', py, JSON.stringify(existing), sheetPath], {
		cwd: REPO_ROOT,
		encoding: 'utf8',
	});
	return res.status === 0 ? sheetPath : null;
}

function evaluateAssertions(staticGates, s1, s2, s3, s4, s5) {
	const checks = [];
	const push = (id, pass, detail) => checks.push({ id, pass: Boolean(pass), detail });

	push(
		'AC-01_parts_verify',
		staticGates.partsPassed,
		`verify-parts-v2.py exit=${staticGates.partsExitCode}`,
	);
	push(
		'AC-04_zero_cubism_webgl2',
		staticGates.cubismHits.length === 0 &&
			staticGates.missingDistFiles.length === 0 &&
			s1.initialCheck.hasWebGL2Canvas &&
			s1.initialCheck.glObjectCount > 0,
		`cubismHits=${staticGates.cubismHits.length}, glObjects=${s1.initialCheck.glObjectCount}`,
	);
	push(
		'AC-16_zero_external_and_lazy_mp',
		staticGates.telemetryHits.length === 0 &&
			s1.initialCheck.getUserMediaCalls === 0 &&
			s1.initialCheck.mediapipeUrls.length === 0 &&
			s1.initialCheck.externalPerfUrls.length === 0 &&
			s1.initialExternalCdpUrls.length === 0 &&
			s1.postExternalCdpUrls.length === 0 &&
			s4.ac18b.afterStop.externalPerfUrls.length === 0 &&
			s4.ac18b.afterStop.externalCdpUrls.length === 0,
		`distTelemetry=${staticGates.telemetryHits.length}, gumCalls=${s1.initialCheck.getUserMediaCalls}, extCdp=${s4.ac18b.afterStop.externalCdpUrls.length}`,
	);

	const envReady = s1.warmup.visibilityState === 'visible' && s1.warmup.rafFps >= 55;
	push(
		'AC-05_warmup_env',
		envReady,
		`visibility=${s1.warmup.visibilityState}, warmupRafFps=${s1.warmup.rafFps}`,
	);
	push(
		'AC-05_default_30s',
		s1.default30s.avgFps >= 55 &&
			s1.default30s.maxTextureBytes <= MAX_TEXTURE_BYTES &&
			s1.default30s.consoleErrors.length === 0 &&
			s1.default30s.uncaught.length === 0,
		`avgFps=${s1.default30s.avgFps}, minFps=${s1.default30s.minFps}, texMB=${(s1.default30s.maxTextureBytes / 1048576).toFixed(2)}, errors=${s1.default30s.consoleErrors.length + s1.default30s.uncaught.length}`,
	);
	push(
		'AC-05_showcase_30s',
		s1.showcase30s.avgFps >= 55 &&
			s1.showcase30s.maxTextureBytes <= MAX_TEXTURE_BYTES &&
			s1.showcase30s.consoleErrors.length === 0 &&
			s1.showcase30s.uncaught.length === 0,
		`avgFps=${s1.showcase30s.avgFps}, minFps=${s1.showcase30s.minFps}, texMB=${(s1.showcase30s.maxTextureBytes / 1048576).toFixed(2)}, errors=${s1.showcase30s.consoleErrors.length + s1.showcase30s.uncaught.length}`,
	);

	push(
		'AC-07_iris_mask_48',
		s2.iris48.total === 48 &&
			s2.iris48.passed === 48 &&
			s2.iris48.maxOutside === 0 &&
			s2.iris48.minOpenInside > 0 &&
			s2.iris48.maxClosedInside === 0,
		`${s2.iris48.passed}/${s2.iris48.total} pass, maxOutside=${s2.iris48.maxOutside}, minOpenInside=${s2.iris48.minOpenInside}, maxClosedInside=${s2.iris48.maxClosedInside}`,
	);
	push(
		'AC-02_AC-03_AC-06_AC-10_visual_and_glasses',
		s1.initialCheck.glassesVisible === false &&
			s2.ac06Yaw30Param?.angleX === 30 &&
			s2.glassesToggle.on === true &&
			s2.glassesToggle.off === false &&
			s2.screenshotCount === 15,
		`defaultGlasses=${s1.initialCheck.glassesVisible}, yaw30=${s2.ac06Yaw30Param?.angleX}, shots=${s2.screenshotCount}`,
	);

	push(
		'AC-08_physics_lag_and_convergence',
		s3.ac08.maxPeakDeg >= 1.5 && s3.ac08.convergedMaxDeg < 0.5,
		`peakDeg=${s3.ac08.maxPeakDeg}, converged2.2s=${s3.ac08.convergedMaxDeg}`,
	);
	push(
		'AC-09_physics_scales_finite',
		['0', '1', '2'].every((k) => s3.ac09[k]?.allFinite && s3.ac09[k]?.chainCount === 11) &&
			s3.ac09['0'].maxAbsDeg < 0.2,
		`scale0=${s3.ac09['0']?.maxAbsDeg}, scale1=${s3.ac09['1']?.maxAbsDeg}, scale2=${s3.ac09['2']?.maxAbsDeg}`,
	);
	push(
		'AC-11_camera_preset_5x',
		s3.ac11.zoomBeforePresetSwitch > 1.1 &&
			s3.ac11.presetHistory.length === 5 &&
			s3.ac11.presetHistory.every((h) => Math.abs(h.zoom - 1) < 0.02),
		`zoomBefore=${s3.ac11.zoomBeforePresetSwitch}, switches=${s3.ac11.presetHistory.length}`,
	);
	push(
		'AC-12_zoom_drag_reset',
		s3.ac12.zoomMax <= 2.501 &&
			s3.ac12.zoomMax >= 2.4 &&
			s3.ac12.zoomMin >= 0.499 &&
			s3.ac12.zoomMin <= 0.6 &&
			s3.ac12.dragHairDelta < 0.5 &&
			s3.ac12.stickyDragShiftPx >= 0 &&
			s3.ac12.stickyDragShiftPx < 1 &&
			Math.abs(s3.ac12.zoomAfterReset - 1) < 0.03,
		`zoomRange=[${s3.ac12.zoomMin}, ${s3.ac12.zoomMax}], dragHairDelta=${s3.ac12.dragHairDelta}, stickyShift=${s3.ac12.stickyDragShiftPx}px, reset=${s3.ac12.zoomAfterReset}`,
	);
	push(
		'AC-13_idle15_pointer_hits',
		s3.ac13.idle15.breathSpan >= 0.85 &&
			s3.ac13.idle15.blinks >= 2 &&
			s3.ac13.followPeak.angleX > 10 &&
			Math.abs(s3.ac13.followReturned.angleX) < 5 &&
			s3.ac13.hitChecks.ahoge.deltaDeg > 5 &&
			s3.ac13.hitChecks.face.deltaDeg > 1.5 &&
			s3.ac13.hitChecks.badge_torso.deltaDeg > 5,
		`breathSpan=${s3.ac13.idle15.breathSpan}, blinks=${s3.ac13.idle15.blinks}, follow=${s3.ac13.followPeak.angleX}->${s3.ac13.followReturned.angleX}, hits=(${s3.ac13.hitChecks.ahoge.deltaDeg}/${s3.ac13.hitChecks.face.deltaDeg}/${s3.ac13.hitChecks.badge_torso.deltaDeg})`,
	);
	push(
		'AC-14_expressions_and_showcase20',
		s3.ac14.exprChecks.length === 5 &&
			s3.ac14.stillShowcaseAfterPhysics &&
			s3.ac14.showcase20.expressionsSeen.length >= 3 &&
			s3.ac14.showcase20.glassesStatesSeen.length === 2 &&
			s3.ac14.snapshotRestored.inputMode === 'pointer' &&
			s3.ac14.snapshotRestored.expression === 'curious' &&
			s3.ac14.snapshotRestored.glassesVisible === true,
		`exprsSeen=${s3.ac14.showcase20.expressionsSeen.length}, glassesToggled=${s3.ac14.showcase20.glassesStatesSeen.length === 2}, restored=${JSON.stringify(s3.ac14.snapshotRestored)}`,
	);
	push(
		'AC-15_slider_lock_unlock_reset',
		s3.ac15.lockHeld.hasUnlockButton &&
			Math.abs(s3.ac15.lockHeld.angleXWhileLocked - -22) < 0.1 &&
			!s3.ac15.afterSingleUnlock.hasUnlockButton &&
			s3.ac15.afterSingleUnlock.angleXAfterUnlock > 5 &&
			s3.ac15.singleEyeLockPauseBlink.rightEyeMinDuring6_5s > 0.9 &&
			s3.ac15.afterResetParams.lockedCount === 0 &&
			s3.ac15.afterResetParams.physicsScale === 1 &&
			s3.ac15.afterResetParams.expression === 'focused' &&
			s3.ac15.afterResetParams.glassesVisible === true &&
			s3.ac15.afterResetParams.cameraPreset === 'full' &&
			s3.ac15.afterResetParams.inputMode === 'pointer',
		`locked=${s3.ac15.lockHeld.angleXWhileLocked}, unlocked=${s3.ac15.afterSingleUnlock.angleXAfterUnlock}, rightEyeMin=${s3.ac15.singleEyeLockPauseBlink.rightEyeMinDuring6_5s}`,
	);

	push(
		'AC-17_no_camera',
		s4.ac17NoCamera.cameraTracking.phase === 'degraded' &&
			s4.ac17NoCamera.cameraTracking.errorCode === 'NO_CAMERA' &&
			s4.ac17NoCamera.inputMode === 'pointer' &&
			s4.ac17NoCamera.switchChecked === false &&
			s4.ac17NoCamera.toastTitle === '面捕没有打开' &&
			s4.ac17NoCamera.toastBody === '没找到摄像头，已切回鼠标跟随。' &&
			s4.ac17NoCamera.toastActions.includes('重试') &&
			s4.ac17NoCamera.mediapipeRequested === false &&
			s4.ac17NoCamera.uncaught.length === 0,
		`mode=${s4.ac17NoCamera.mode}, body=${s4.ac17NoCamera.toastBody}`,
	);
	push(
		'AC-17_permission_denied',
		s4.ac17PermissionDenied.cameraTracking.errorCode === 'PERMISSION_DENIED' &&
			s4.ac17PermissionDenied.inputMode === 'pointer' &&
			s4.ac17PermissionDenied.switchChecked === false &&
			s4.ac17PermissionDenied.toastBody?.includes('摄像头权限被拒绝了，已切回鼠标跟随。') &&
			s4.ac17PermissionDenied.toastActions.includes('重试') &&
			s4.ac17PermissionDenied.uncaught.length === 0,
		`body=${s4.ac17PermissionDenied.toastBody}`,
	);
	push(
		'AC-17_insecure_context',
		s4.ac17InsecureContext.cameraTracking.errorCode === 'INSECURE_CONTEXT' &&
			s4.ac17InsecureContext.inputMode === 'pointer' &&
			s4.ac17InsecureContext.switchChecked === false &&
			s4.ac17InsecureContext.toastBody?.includes('不是 https 或 localhost') &&
			!s4.ac17InsecureContext.toastActions.includes('重试') &&
			s4.ac17InsecureContext.toastActions.includes('关闭') &&
			s4.ac17InsecureContext.uncaught.length === 0,
		`actions=${JSON.stringify(s4.ac17InsecureContext.toastActions)}`,
	);
	push(
		'AC-18b_virtual_stream_mediapipe',
		s4.ac18b.activeReached &&
			s4.ac18b.noFaceState.cameraTracking.phase === 'active' &&
			s4.ac18b.noFaceState.cameraTracking.faceDetected === false &&
			s4.ac18b.noFaceState.pillText === '未检测到人脸' &&
			s4.ac18b.afterStop.inputMode === 'manual' &&
			s4.ac18b.afterStop.cameraTracking.phase === 'off' &&
			s4.ac18b.afterStop.trackStates.length > 0 &&
			s4.ac18b.afterStop.trackStates.every((s) => s === 'ended') &&
			s4.ac18b.afterStop.mediapipePerfUrls.length >= 2 &&
			s4.ac18b.afterStop.uncaught.length === 0 &&
			s4.ac18b.afterStop.unexpectedConsoleErrors.length === 0,
		`initMs=${s4.ac18b.mpInitMs}, pill=${s4.ac18b.noFaceState.pillText}, tracks=${JSON.stringify(s4.ac18b.afterStop.trackStates)}, unexpectedErrs=${s4.ac18b.afterStop.unexpectedConsoleErrors.length}`,
	);

	push(
		'AC-19_desktop_1440_zero_shift',
		!s5.ac19Desktop.hasHorizontalOverflow &&
			s5.ac19Desktop.maxShiftPx === 0 &&
			s5.ac19Desktop.foldBtnShiftPx === 0 &&
			s5.ac19Desktop.foldExpandedAfterCollapse === 'false',
		`maxShift=${s5.ac19Desktop.maxShiftPx}px, foldShift=${s5.ac19Desktop.foldBtnShiftPx}px`,
	);
	push(
		'AC-19_narrow_390_zero_shift',
		!s5.ac19Narrow.hasHorizontalOverflow && s5.ac19Narrow.maxShiftPx === 0,
		`maxShift=${s5.ac19Narrow.maxShiftPx}px`,
	);
	push(
		'AC-20_context_loss_and_10x_destroy',
		s5.ac20ContextRecovery.lostFired &&
			s5.ac20ContextRecovery.restoredFired &&
			s5.ac20ContextRecovery.glObjectCountAfterRestore > 0 &&
			s5.ac20TenCycles.count === 10 &&
			s5.ac20TenCycles.allReady &&
			s5.ac20TenCycles.allZeroAfterDestroy &&
			s5.ac20TenCycles.webglLeakWarnings.length === 0,
		`restoredGl=${s5.ac20ContextRecovery.glObjectCountAfterRestore}, 10xZero=${s5.ac20TenCycles.allZeroAfterDestroy}, leakWarnings=${s5.ac20TenCycles.webglLeakWarnings.length}`,
	);
	push(
		'AC-20_error_states_and_retry',
		s5.ac20NoWebgl2.loadStatus === 'unsupported_webgl2' &&
			s5.ac20NoWebgl2.heading === '这个浏览器打不开 WebGL2' &&
			s5.ac20NoWebgl2.buttonCount === 0 &&
			s5.ac20NoWebgl2.badgeHidden &&
			s5.ac20BadRig.beforeRetry.load.status === 'error' &&
			s5.ac20BadRig.beforeRetry.heading === '模型没加载出来' &&
			s5.ac20BadRig.beforeRetry.retryButtonText === '重试' &&
			s5.ac20BadRig.afterRetry.loadStatus === 'ready' &&
			s5.ac20BadRig.afterRetry.alertGone,
		`noGl=${s5.ac20NoWebgl2.heading}, badRigRetry=${s5.ac20BadRig.afterRetry.loadStatus}`,
	);

	return checks;
}

async function main() {
	const { port, outDir } = parseArgs(process.argv.slice(2));
	const baseUrl = `http://127.0.0.1:${port}`;
	fs.mkdirSync(outDir, { recursive: true });

	console.log(`[verify-runtime] stage 0: static gates & asset check...`);
	const staticGates = runStaticGates();
	if (!staticGates.partsPassed || staticGates.missingDistFiles.length > 0) {
		throw new Error(`Static gate failed before preview launch: ${JSON.stringify(staticGates)}`);
	}

	console.log(`[verify-runtime] launching pnpm preview on ${baseUrl}...`);
	const server = startPreviewServer(port);
	let spaceId = null;

	try {
		await waitForServer(baseUrl, 12000);
		const baseConfig = { baseUrl, outDir, spaceName: SPACE_NAME, spaceId: null };

		console.log(`[verify-runtime] stage 1/5: AC-02/04/05/16 perf (2x30s) & zero-external...`);
		const s1 = runEgoStage('01-perf-and-zero-external.ego.js', baseConfig, 150000);
		spaceId = s1.spaceId;
		const sharedConfig = { baseUrl, outDir, spaceName: SPACE_NAME, spaceId };

		console.log(`[verify-runtime] stage 2/5: AC-07 48-combo iris mask & AC-03/06/10 pose captures...`);
		const s2 = runEgoStage('02-iris-mask-48.ego.js', sharedConfig, 60000);

		console.log(`[verify-runtime] stage 3/5: AC-08/09/11/12/13/14/15 physics, camera, idle15, showcase20, locks...`);
		const s3 = runEgoStage('03-interactions-physics-showcase.ego.js', sharedConfig, 120000);

		console.log(`[verify-runtime] stage 4/5: AC-17 3-path errors & AC-18b local MediaPipe virtual stream...`);
		const s4 = runEgoStage('04-camera-and-errors.ego.js', sharedConfig, 90000);

		console.log(`[verify-runtime] stage 5/5: AC-19 0px stability (1440/390) & AC-20 resilience...`);
		const s5 = runEgoStage('05-layout-and-resilience.ego.js', sharedConfig, 90000);

		const allScreenshots = [
			s1.screenshot,
			...s2.screenshots,
			...s3.screenshots,
			...s4.screenshots,
			...s5.screenshots,
		];
		const contactSheet = buildContactSheet(outDir, allScreenshots);
		const checks = evaluateAssertions(staticGates, s1, s2, s3, s4, s5);
		const failed = checks.filter((c) => !c.pass);

		const report = {
			timestamp: new Date().toISOString(),
			baseUrl,
			outDir,
			overall: failed.length === 0 ? 'PASS' : 'FAIL',
			passedCount: checks.length - failed.length,
			totalCount: checks.length,
			checks,
			contactSheet,
			screenshots: allScreenshots,
			raw: { staticGates, s1, s2, s3, s4, s5 },
		};

		const reportPath = path.join(outDir, 'report.json');
		fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

		for (const c of checks) {
			console.log(`[${c.pass ? 'PASS' : 'FAIL'}] ${c.id}: ${c.detail}`);
		}
		console.log(`[verify-runtime] report: ${reportPath}`);
		if (contactSheet) console.log(`[verify-runtime] contact sheet: ${contactSheet}`);
		console.log(`OVERALL: ${report.overall} (${report.passedCount}/${report.totalCount})`);

		if (failed.length > 0) {
			process.exitCode = 1;
		}
	} finally {
		try {
			runEgoStage(
				'99-cleanup.ego.js',
				{ baseUrl, outDir, spaceName: SPACE_NAME, spaceId },
				30000,
			);
		} catch (cleanupErr) {
			console.error(`[verify-runtime] cleanup warning: ${cleanupErr.message}`);
		}
		await stopPreviewServer(server.child);
	}
}

main().catch((err) => {
	console.error('[verify-runtime] FATAL:', err);
	process.exit(1);
});
