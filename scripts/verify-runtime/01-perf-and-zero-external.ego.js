const fs = await import('node:fs/promises');
const path = await import('node:path');

const { baseUrl, outDir, spaceName } = __VERIFY_CONFIG__;
await fs.mkdir(outDir, { recursive: true });

const PROBE_SCRIPT = `(() => {
	if (window.__VERIFY_STAGE1_INSTALLED__) return;
	window.__VERIFY_STAGE1_INSTALLED__ = true;
	window.__VERIFY_GUM_CALLS__ = 0;
	window.__VERIFY_CONSOLE_ERRORS__ = [];
	window.__VERIFY_UNCAUGHT__ = [];
	const origError = console.error.bind(console);
	console.error = (...args) => {
		window.__VERIFY_CONSOLE_ERRORS__.push(
			args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '),
		);
		return origError(...args);
	};
	window.addEventListener('error', (ev) => {
		window.__VERIFY_UNCAUGHT__.push({ kind: 'error', message: ev.message || String(ev.error) });
	});
	window.addEventListener('unhandledrejection', (ev) => {
		window.__VERIFY_UNCAUGHT__.push({ kind: 'unhandledrejection', message: String(ev.reason) });
	});
	if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
		const origGum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
		navigator.mediaDevices.getUserMedia = (...args) => {
			window.__VERIFY_GUM_CALLS__ += 1;
			return origGum(...args);
		};
	}
})();`;

const profs = await profiles();
const sinProfile = profs.find((p) => p.name === 'Sin (Chrome)');
const task = await taskSpace(spaceName, sinProfile ? { profileId: sinProfile.id } : {});
const page = task.page('p1');

await page.cdp('Emulation.setDeviceMetricsOverride', {
	width: 1440,
	height: 900,
	deviceScaleFactor: 2,
	mobile: false,
});
await page.cdp('Page.enable');
await page.cdp('Network.enable');
await page.cdp('Runtime.enable');
await page.cdp('Log.enable');
await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: PROBE_SCRIPT });
await page.events();

await page.goto(`${baseUrl}/?seed=sweep-check`);
await page.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready',
	undefined,
	{ timeout: 10000 },
);
await page.waitForTimeout(400);

const defaultShot = path.join(outDir, 'ac02-default-bust.png');
await page.screenshot({ path: defaultShot });

const initialCheck = await page.evaluate((origin) => {
	const h = window.__KUON_SHIN_ENGINE__;
	const st = h.engine.getState();
	const stats = h.engine.stats;
	const urls = performance.getEntriesByType('resource').map((r) => r.name);
	const externalPerfUrls = urls.filter(
		(u) => !u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:'),
	);
	const mediapipeUrls = urls.filter((u) => u.includes('/mediapipe/'));
	const canvas = document.querySelector('canvas');
	return {
		visibilityState: document.visibilityState,
		loadStatus: st.load.status,
		glassesVisible: st.glassesVisible,
		cameraPreset: st.cameraPreset,
		inputMode: st.inputMode,
		hasWebGL2Canvas: Boolean(canvas && canvas.width > 0 && canvas.height > 0),
		glObjectCount: stats.glObjectCount,
		textureBytes: stats.textureBytes,
		getUserMediaCalls: window.__VERIFY_GUM_CALLS__,
		externalPerfUrls,
		mediapipeUrls,
	};
}, baseUrl);

const initialCdpEvents = await page.events();
const initialExternalCdpUrls = initialCdpEvents
	.filter((e) => e.method === 'Network.requestWillBeSent')
	.map((e) => e.params.request.url)
	.filter((u) => /^https?:\/\//i.test(u) && !u.startsWith(baseUrl));

// 2 秒预热 rAF 核验（环境满足 >= 55）
await page.evaluate(() => {
	window.__WARMUP_FRAMES__ = 0;
	window.__WARMUP_ACTIVE__ = true;
	window.__WARMUP_T0__ = performance.now();
	const step = () => {
		if (!window.__WARMUP_ACTIVE__) return;
		window.__WARMUP_FRAMES__ += 1;
		requestAnimationFrame(step);
	};
	requestAnimationFrame(step);
});
await page.waitForTimeout(2100);
const warmup = await page.evaluate(() => {
	window.__WARMUP_ACTIVE__ = false;
	const elapsedSec = Math.max(0.001, (performance.now() - window.__WARMUP_T0__) / 1000);
	return {
		visibilityState: document.visibilityState,
		rafFps: Number((window.__WARMUP_FRAMES__ / elapsedSec).toFixed(2)),
		engineFps: window.__KUON_SHIN_ENGINE__.engine.stats.fps,
	};
});

async function run30sWindow(modeName) {
	await page.evaluate(() => {
		window.__VERIFY_CONSOLE_ERRORS__.length = 0;
		window.__VERIFY_UNCAUGHT__.length = 0;
		window.__SAMPLE_WINDOW__ = {
			fpsSamples: [],
			maxTextureBytes: 0,
			timer: null,
		};
		const w = window.__SAMPLE_WINDOW__;
		const capture = () => {
			const stats = window.__KUON_SHIN_ENGINE__.engine.stats;
			if (stats.fps > 0) w.fpsSamples.push(stats.fps);
			if (stats.textureBytes > w.maxTextureBytes) w.maxTextureBytes = stats.textureBytes;
		};
		capture();
		w.timer = setInterval(capture, 1000);
	});

	await page.waitForTimeout(30200);

	const windowData = await page.evaluate(() => {
		const w = window.__SAMPLE_WINDOW__;
		if (w && w.timer !== null) clearInterval(w.timer);
		const samples = w ? w.fpsSamples : [];
		const avgFps =
			samples.length > 0 ? samples.reduce((a, b) => a + b, 0) / samples.length : 0;
		const minFps = samples.length > 0 ? Math.min(...samples) : 0;
		return {
			sampleCount: samples.length,
			avgFps: Number(avgFps.toFixed(2)),
			minFps,
			maxTextureBytes: w ? w.maxTextureBytes : 0,
			consoleErrors: window.__VERIFY_CONSOLE_ERRORS__.slice(),
			uncaught: window.__VERIFY_UNCAUGHT__.slice(),
		};
	});
	return { mode: modeName, ...windowData };
}

const default30s = await run30sWindow('default');

// 开启自动演示开关
await page.evaluate(() => {
	const rows = Array.from(document.querySelectorAll('label.sw-row'));
	const showcaseRow = rows.find((el) => el.textContent?.includes('自动演示'));
	const sw = showcaseRow?.querySelector('[role="switch"]');
	if (!sw) throw new Error('showcase switch not found');
	sw.click();
});
await page.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.inputMode === 'showcase',
	undefined,
	{ timeout: 3000 },
);

const showcase30s = await run30sWindow('showcase');

// 关闭自动演示开关恢复默认态
await page.evaluate(() => {
	const rows = Array.from(document.querySelectorAll('label.sw-row'));
	const showcaseRow = rows.find((el) => el.textContent?.includes('自动演示'));
	showcaseRow?.querySelector('[role="switch"]')?.click();
});

const postEvents = await page.events();
const postExternalCdpUrls = postEvents
	.filter((e) => e.method === 'Network.requestWillBeSent')
	.map((e) => e.params.request.url)
	.filter((u) => /^https?:\/\//i.test(u) && !u.startsWith(baseUrl));

const result = {
	spaceId: task.spaceId,
	profileId: sinProfile?.id ?? 'default',
	screenshot: defaultShot,
	initialCheck,
	initialExternalCdpUrls,
	postExternalCdpUrls,
	warmup,
	default30s,
	showcase30s,
};

console.log('@@RESULT ' + JSON.stringify(result));
