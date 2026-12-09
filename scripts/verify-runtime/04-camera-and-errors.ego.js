const path = await import('node:path');

const { baseUrl, outDir, spaceId } = __VERIFY_CONFIG__;
const task = await taskSpace(spaceId);
const screenshots = [];

const ERROR_CAPTURE_SNIPPET = `
	window.__CAP_CONSOLE__ = [];
	window.__CAP_UNCAUGHT__ = [];
	for (const level of ['log', 'info', 'warn', 'error']) {
		const orig = console[level].bind(console);
		console[level] = (...args) => {
			window.__CAP_CONSOLE__.push({
				level,
				text: args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '),
			});
			return orig(...args);
		};
	}
	window.addEventListener('error', (ev) => {
		window.__CAP_UNCAUGHT__.push({ kind: 'error', message: ev.message || String(ev.error) });
	});
	window.addEventListener('unhandledrejection', (ev) => {
		window.__CAP_UNCAUGHT__.push({ kind: 'unhandledrejection', message: String(ev.reason) });
	});
`;

async function clickCameraSwitch(page) {
	await page.evaluate(() => {
		const rows = Array.from(document.querySelectorAll('label.sw-row'));
		const row = rows.find((el) => el.textContent?.includes('摄像头面捕'));
		const sw = row?.querySelector('[role="switch"]');
		if (!sw) throw new Error('camera switch not found');
		sw.click();
	});
}

async function readToastState(page) {
	return await page.evaluate(() => {
		const h = window.__KUON_SHIN_ENGINE__;
		const st = h.engine.getState();
		const rows = Array.from(document.querySelectorAll('label.sw-row'));
		const camSw = rows.find((el) => el.textContent?.includes('摄像头面捕'))?.querySelector('[role="switch"]');
		const toast = document.querySelector('.stage-toast');
		const actions = Array.from(toast?.querySelectorAll('.toast-actions button') || []).map((b) =>
			b.textContent?.trim(),
		);
		return {
			inputMode: st.inputMode,
			cameraTracking: st.cameraTracking,
			switchChecked: camSw?.getAttribute('aria-checked') === 'true',
			toastTitle: toast?.querySelector('.toast-title')?.textContent?.trim() ?? null,
			toastBody: toast?.querySelector('.toast-body')?.textContent?.trim() ?? null,
			toastActions: actions,
			uncaught: window.__CAP_UNCAUGHT__ || [],
		};
	});
}

// ======================== AC-17a: 真机 NO_CAMERA（有设备则记 SKIP 并转桩） ========================
const pReal = await task.newPage();
await pReal.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await pReal.cdp('Page.enable');
await pReal.cdp('Runtime.enable');
await pReal.cdp('Log.enable');
await pReal.cdp('Page.addScriptToEvaluateOnNewDocument', {
	source: `(() => { if (window.__V4_REAL__) return; window.__V4_REAL__ = true; ${ERROR_CAPTURE_SNIPPET} })();`,
});
await pReal.goto(`${baseUrl}/?seed=ac17-real`);
await pReal.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready',
	undefined,
	{ timeout: 10000 },
);

const realVideoCount = await pReal.evaluate(async () => {
	const devs = navigator.mediaDevices?.enumerateDevices
		? await navigator.mediaDevices.enumerateDevices()
		: [];
	return devs.filter((d) => d.kind === 'videoinput').length;
});

let ac17NoCamera;
if (realVideoCount === 0) {
	await clickCameraSwitch(pReal);
	await pReal.waitForFunction(
		() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.cameraTracking?.phase === 'degraded',
		undefined,
		{ timeout: 5000 },
	);
	await pReal.waitForTimeout(180);
	const toast = await readToastState(pReal);
	const mediapipeRequested = await pReal.evaluate(() =>
		performance.getEntriesByType('resource').some((r) => r.name.includes('/mediapipe/')),
	);
	const shot = path.join(outDir, 'ac17-no-camera-toast.png');
	await pReal.screenshot({ path: shot });
	screenshots.push(shot);
	ac17NoCamera = { mode: 'real-hardware', skipped: false, realVideoCount: 0, mediapipeRequested, ...toast };
} else {
	await pReal.close();
	const pStubNoCam = await task.newPage();
	await pStubNoCam.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
	await pStubNoCam.cdp('Page.enable');
	await pStubNoCam.cdp('Page.addScriptToEvaluateOnNewDocument', {
		source: `(() => {
			if (window.__V4_NOCAM_STUB__) return;
			window.__V4_NOCAM_STUB__ = true;
			${ERROR_CAPTURE_SNIPPET}
			Object.defineProperty(navigator, 'mediaDevices', {
				configurable: true,
				value: { enumerateDevices: async () => [], getUserMedia: async () => { throw new Error('unused'); } },
			});
		})();`,
	});
	await pStubNoCam.goto(`${baseUrl}/?seed=ac17-nocam-stub`);
	await pStubNoCam.waitForFunction(
		() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready',
		undefined,
		{ timeout: 10000 },
	);
	await clickCameraSwitch(pStubNoCam);
	await pStubNoCam.waitForFunction(
		() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.cameraTracking?.phase === 'degraded',
		undefined,
		{ timeout: 5000 },
	);
	await pStubNoCam.waitForTimeout(180);
	const toast = await readToastState(pStubNoCam);
	const shot = path.join(outDir, 'ac17-no-camera-toast.png');
	await pStubNoCam.screenshot({ path: shot });
	screenshots.push(shot);
	ac17NoCamera = { mode: 'stub-fallback', skipped: true, realVideoCount, mediapipeRequested: false, ...toast };
	await pStubNoCam.close();
}
if (realVideoCount === 0) await pReal.close();

// ======================== AC-17b: PERMISSION_DENIED 注入桩 ========================
const pPerm = await task.newPage();
await pPerm.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await pPerm.cdp('Page.enable');
await pPerm.cdp('Page.addScriptToEvaluateOnNewDocument', {
	source: `(() => {
		if (window.__V4_PERM_STUB__) return;
		window.__V4_PERM_STUB__ = true;
		${ERROR_CAPTURE_SNIPPET}
		Object.defineProperty(navigator, 'mediaDevices', {
			configurable: true,
			value: {
				enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'cam-1', groupId: 'g1', label: 'Stub Cam' }],
				getUserMedia: async () => { throw new DOMException('Permission denied', 'NotAllowedError'); },
			},
		});
	})();`,
});
await pPerm.goto(`${baseUrl}/?seed=ac17-perm`);
await pPerm.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready',
	undefined,
	{ timeout: 10000 },
);
await clickCameraSwitch(pPerm);
await pPerm.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.cameraTracking?.phase === 'degraded',
	undefined,
	{ timeout: 5000 },
);
await pPerm.waitForTimeout(150);
const ac17PermissionDenied = await readToastState(pPerm);
await pPerm.close();

// ======================== AC-17c: INSECURE_CONTEXT 注入桩（无重试按钮） ========================
const pInsec = await task.newPage();
await pInsec.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await pInsec.cdp('Page.enable');
await pInsec.cdp('Page.addScriptToEvaluateOnNewDocument', {
	source: `(() => {
		if (window.__V4_INSEC_STUB__) return;
		window.__V4_INSEC_STUB__ = true;
		${ERROR_CAPTURE_SNIPPET}
		Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
	})();`,
});
await pInsec.goto(`${baseUrl}/?seed=ac17-insec`);
await pInsec.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready',
	undefined,
	{ timeout: 10000 },
);
await clickCameraSwitch(pInsec);
await pInsec.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.cameraTracking?.phase === 'degraded',
	undefined,
	{ timeout: 5000 },
);
await pInsec.waitForTimeout(150);
const ac17InsecureContext = await readToastState(pInsec);
await pInsec.close();

// ======================== AC-18b: 双桩动画虚拟流 + 本地 MediaPipe + 1s 无人脸 + 零外网 + 白名单 ========================
const pVirtual = await task.newPage();
await pVirtual.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await pVirtual.cdp('Page.enable');
await pVirtual.cdp('Network.enable');
await pVirtual.cdp('Runtime.enable');
await pVirtual.cdp('Log.enable');
await pVirtual.cdp('Page.addScriptToEvaluateOnNewDocument', {
	source: `(() => {
		if (window.__V4_VIRTUAL_STUB__) return;
		window.__V4_VIRTUAL_STUB__ = true;
		${ERROR_CAPTURE_SNIPPET}
		window.__VIRTUAL_TRACKS__ = [];
		Object.defineProperty(navigator, 'mediaDevices', {
			configurable: true,
			value: {
				enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'virtual-1', groupId: 'g1', label: 'Virtual Stream' }],
				getUserMedia: async () => {
					const canvas = document.createElement('canvas');
					canvas.width = 640;
					canvas.height = 480;
					const ctx = canvas.getContext('2d');
					let f = 0;
					let stopped = false;
					const draw = () => {
						if (stopped) return;
						f += 1;
						ctx.fillStyle = '#14111f';
						ctx.fillRect(0, 0, 640, 480);
						ctx.fillStyle = '#8b5cf6';
						ctx.beginPath();
						ctx.arc(320 + Math.sin(f * 0.08) * 120, 240 + Math.cos(f * 0.06) * 80, 42, 0, Math.PI * 2);
						ctx.fill();
						requestAnimationFrame(draw);
					};
					draw();
					const stream = canvas.captureStream(30);
					for (const track of stream.getTracks()) {
						window.__VIRTUAL_TRACKS__.push(track);
						const origStop = track.stop.bind(track);
						track.stop = () => { stopped = true; return origStop(); };
					}
					return stream;
				},
			},
		});
	})();`,
});
await pVirtual.events();

await pVirtual.goto(`${baseUrl}/?seed=ac18b`);
await pVirtual.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready',
	undefined,
	{ timeout: 10000 },
);
await pVirtual.events();

const mpStartMs = Date.now();
await clickCameraSwitch(pVirtual);

let activeReached = false;
for (let i = 0; i < 60; i += 1) {
	await pVirtual.waitForTimeout(200);
	const phase = await pVirtual.evaluate(
		() => window.__KUON_SHIN_ENGINE__.engine.getState().cameraTracking.phase,
	);
	if (phase === 'active') {
		activeReached = true;
		break;
	}
	if (phase === 'degraded') break;
}
const mpInitMs = Date.now() - mpStartMs;

// 等待 > 1.2s 触发墙钟 1 秒无人脸防抖与「未检测到人脸」浮层
await pVirtual.waitForTimeout(1400);
const noFaceState = await pVirtual.evaluate(() => {
	const st = window.__KUON_SHIN_ENGINE__.engine.getState();
	const pill = document.querySelector('.stage-float:not([data-hidden]) .pill');
	return {
		cameraTracking: st.cameraTracking,
		badgeText: document.querySelector('.stage-badge')?.textContent?.trim() ?? '',
		pillText: pill?.textContent?.trim() ?? null,
	};
});
const noFaceShot = path.join(outDir, 'ac18b-no-face-pill.png');
await pVirtual.screenshot({ path: noFaceShot });
screenshots.push(noFaceShot);

// 关闭面捕并等 600ms 确认无延迟外网请求与轨道 ended
await clickCameraSwitch(pVirtual);
await pVirtual.waitForTimeout(600);

const afterVirtualStop = await pVirtual.evaluate((origin) => {
	const st = window.__KUON_SHIN_ENGINE__.engine.getState();
	const perfUrls = performance.getEntriesByType('resource').map((r) => r.name);
	return {
		inputMode: st.inputMode,
		cameraTracking: st.cameraTracking,
		trackStates: (window.__VIRTUAL_TRACKS__ || []).map((t) => t.readyState),
		mediapipePerfUrls: perfUrls.filter((u) => u.includes('/mediapipe/')),
		externalPerfUrls: perfUrls.filter(
			(u) => !u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:'),
		),
		consoleEntries: window.__CAP_CONSOLE__ || [],
		uncaught: window.__CAP_UNCAUGHT__ || [],
	};
}, baseUrl);

const cdpEvs = await pVirtual.events();
const externalCdpUrls = cdpEvs
	.filter((e) => e.method === 'Network.requestWillBeSent')
	.map((e) => e.params.request.url)
	.filter((u) => /^https?:\/\//i.test(u) && !u.startsWith(baseUrl));

await pVirtual.close();

// 严格 T04b 实测 MediaPipe 控制台白名单
const MEDIAPIPE_ERROR_WHITELIST = [
	/^INFO: Created TensorFlow Lite XNNPACK delegate for CPU\.$/,
];
const unexpectedErrors = afterVirtualStop.consoleEntries
	.filter((c) => c.level === 'error')
	.filter((c) => !MEDIAPIPE_ERROR_WHITELIST.some((re) => re.test(c.text)));

console.log(
	'@@RESULT ' +
		JSON.stringify({
			ac17NoCamera,
			ac17PermissionDenied,
			ac17InsecureContext,
			ac18b: {
				activeReached,
				mpInitMs,
				noFaceState,
				afterStop: {
					inputMode: afterVirtualStop.inputMode,
					cameraTracking: afterVirtualStop.cameraTracking,
					trackStates: afterVirtualStop.trackStates,
					mediapipePerfUrls: afterVirtualStop.mediapipePerfUrls,
					externalPerfUrls: afterVirtualStop.externalPerfUrls,
					externalCdpUrls,
					uncaught: afterVirtualStop.uncaught,
					unexpectedConsoleErrors: unexpectedErrors,
					totalConsoleEntries: afterVirtualStop.consoleEntries.length,
				},
			},
			screenshots,
		}),
);
