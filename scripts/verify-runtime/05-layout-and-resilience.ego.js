const path = await import('node:path');

const { baseUrl, outDir, spaceId } = __VERIFY_CONFIG__;
const task = await taskSpace(spaceId);
const page = task.page('p1');
const screenshots = [];

function compareRectMaps(before, after) {
	let maxShiftPx = 0;
	const shifted = [];
	for (const key of Object.keys(before)) {
		const a = before[key];
		const b = after[key];
		if (!a || !b) continue;
		const dx = Math.abs(b.x - a.x);
		const dy = Math.abs(b.y - a.y);
		const dw = Math.abs(b.w - a.w);
		const dh = Math.abs(b.h - a.h);
		const d = Math.max(dx, dy, dw, dh);
		if (d > maxShiftPx) maxShiftPx = d;
		if (d > 0.01) shifted.push({ key, dx, dy, dw, dh });
	}
	return { maxShiftPx: Number(maxShiftPx.toFixed(4)), shifted };
}

async function sampleControlRects(targetPage) {
	return await targetPage.evaluate(() => {
		const map = {};
		const record = (key, el) => {
			if (!el) return;
			const r = el.getBoundingClientRect();
			map[key] = { x: r.x, y: r.y, w: r.width, h: r.height };
		};
		document.querySelectorAll('.row').forEach((row, idx) => {
			record(`track-${idx}`, row.querySelector('.track'));
			record(`readout-${idx}`, row.querySelector('.readout'));
			const lockBtn = row.querySelector('button.lock');
			if (lockBtn) record(`lock-btn-${idx}`, lockBtn);
		});
		document.querySelectorAll('label.sw-row .switch').forEach((el, idx) => record(`switch-${idx}`, el));
		document.querySelectorAll('.chips .chip').forEach((el, idx) => record(`chip-${idx}`, el));
		document.querySelectorAll('.seg .seg-item').forEach((el, idx) => record(`cam-${idx}`, el));
		record('fold-btn', document.querySelector('button.fold-btn'));
		return {
			rects: map,
			hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
			scrollWidth: document.documentElement.scrollWidth,
			innerWidth: window.innerWidth,
		};
	});
}

// ======================== AC-19a: 桌面 1440×900 坐标 0px 稳态与面板折叠 ========================
await page.cdp('Emulation.setDeviceMetricsOverride', {
	width: 1440,
	height: 900,
	deviceScaleFactor: 2,
	mobile: false,
});
await page.goto(`${baseUrl}/?seed=ac19-desktop`);
await page.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready',
	undefined,
	{ timeout: 10000 },
);
await page.waitForTimeout(300);

const desktopBefore = await sampleControlRects(page);

// 先锁定正值，再跨负号小数位并触发 NO_CAMERA 浮层提示，全面验证所有轨道、读数、锁按钮、开关、表情与收起按钮 0px 偏移
await page.evaluate(() => {
	const h = window.__KUON_SHIN_ENGINE__;
	h.engine.setInputMode('manual');
	h.engine.setParam('ParamAngleX', 12.5);
	h.engine.setParam('ParamAngleY', 8.0);
	h.engine.setParam('ParamEyeLOpen', 0.95);
	h.engine.setParam('ParamMouthForm', 0.45);
	h.engine.setParam('ParamBodyAngleX', 5.0);
	h.engine.setPhysicsScale(1.0);
});
await page.waitForTimeout(180);
const desktopLockedPos = await sampleControlRects(page);

await page.evaluate(async () => {
	const h = window.__KUON_SHIN_ENGINE__;
	h.engine.setParam('ParamAngleX', -30);
	h.engine.setParam('ParamAngleY', -29.8);
	h.engine.setParam('ParamEyeLOpen', 0.05);
	h.engine.setParam('ParamMouthForm', -0.95);
	h.engine.setParam('ParamBodyAngleX', -10);
	h.engine.setPhysicsScale(1.85);
	await h.engine.toggleCameraTracking(true);
});
await page.waitForTimeout(220);
const desktopAfterSliders = await sampleControlRects(page);

const desktopShot = path.join(outDir, 'ac19-desktop-1440.png');
await page.screenshot({ path: desktopShot });
screenshots.push(desktopShot);

await page.evaluate(() => window.__KUON_SHIN_ENGINE__.engine.dismissCameraTrackingError());
await page.waitForTimeout(150);

// 测试桌面面板收起与展开（fold-btn 自身坐标应 0px 偏移）
const foldBefore = desktopBefore.rects['fold-btn'];
await page.evaluate(() => document.querySelector('button.fold-btn')?.click());
await page.waitForTimeout(450);
const foldAfterCollapse = await page.evaluate(() => {
	const btn = document.querySelector('button.fold-btn');
	const r = btn?.getBoundingClientRect();
	return {
		expanded: btn?.getAttribute('aria-expanded'),
		rect: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
	};
});
const collapsedShot = path.join(outDir, 'ac19-desktop-collapsed.png');
await page.screenshot({ path: collapsedShot });
screenshots.push(collapsedShot);
await page.evaluate(() => document.querySelector('button.fold-btn')?.click());
await page.waitForTimeout(450);

const desktopDiff1 = compareRectMaps(desktopBefore.rects, desktopAfterSliders.rects);
const desktopDiff2 = compareRectMaps(desktopLockedPos.rects, desktopAfterSliders.rects);
const desktopDiff = {
	maxShiftPx: Math.max(desktopDiff1.maxShiftPx, desktopDiff2.maxShiftPx),
	shifted: [...desktopDiff1.shifted, ...desktopDiff2.shifted],
};
const foldBtnShift =
	foldBefore && foldAfterCollapse.rect
		? Math.max(
				Math.abs(foldAfterCollapse.rect.x - foldBefore.x),
				Math.abs(foldAfterCollapse.rect.y - foldBefore.y),
		  )
		: -1;

// ======================== AC-19b: 窄屏 390×844 三档抽屉与坐标 0px 稳态 ========================
await page.cdp('Emulation.setDeviceMetricsOverride', {
	width: 390,
	height: 844,
	deviceScaleFactor: 2,
	mobile: true,
});
await page.reload();
await page.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready',
	undefined,
	{ timeout: 10000 },
);
await page.waitForTimeout(350);

const narrowPeekShot = path.join(outDir, 'ac19-narrow-peek.png');
await page.screenshot({ path: narrowPeekShot });
screenshots.push(narrowPeekShot);

// 点击抽屉把手切至半屏档
await page.evaluate(() => document.querySelector('button.drawer-handle')?.click());
await page.waitForTimeout(480);

const narrowHalfShot = path.join(outDir, 'ac19-narrow-half.png');
await page.screenshot({ path: narrowHalfShot });
screenshots.push(narrowHalfShot);

const narrowBefore = await sampleControlRects(page);
await page.evaluate(() => {
	const h = window.__KUON_SHIN_ENGINE__;
	h.engine.setInputMode('manual');
	h.engine.setParam('ParamAngleX', 15.0);
	h.engine.setParam('ParamEyeLOpen', 0.9);
	h.engine.setParam('ParamMouthForm', 0.5);
	h.engine.setPhysicsScale(1.0);
});
await page.waitForTimeout(180);
const narrowLockedPos = await sampleControlRects(page);

await page.evaluate(async () => {
	const h = window.__KUON_SHIN_ENGINE__;
	h.engine.setParam('ParamAngleX', -28.5);
	h.engine.setParam('ParamEyeLOpen', 0.35);
	h.engine.setParam('ParamMouthForm', -0.88);
	h.engine.setPhysicsScale(0.25);
	await h.engine.toggleCameraTracking(true);
});
await page.waitForTimeout(220);
const narrowAfter = await sampleControlRects(page);
const narrowDiff1 = compareRectMaps(narrowBefore.rects, narrowAfter.rects);
const narrowDiff2 = compareRectMaps(narrowLockedPos.rects, narrowAfter.rects);
const narrowDiff = {
	maxShiftPx: Math.max(narrowDiff1.maxShiftPx, narrowDiff2.maxShiftPx),
	shifted: [...narrowDiff1.shifted, ...narrowDiff2.shifted],
};

// ======================== AC-20a & AC-20b: WEBGL_lose_context 恢复 + 10 次创建销毁零泄漏 ========================
await page.cdp('Emulation.setDeviceMetricsOverride', {
	width: 1440,
	height: 900,
	deviceScaleFactor: 2,
	mobile: false,
});
await page.reload();
await page.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready',
	undefined,
	{ timeout: 10000 },
);
await page.waitForTimeout(250);
await page.events();

const contextRecovery = await page.evaluate(async () => {
	const canvas = document.querySelector('canvas');
	const gl = canvas?.getContext('webgl2');
	const ext = gl?.getExtension('WEBGL_lose_context');
	if (!canvas || !gl || !ext) return { supported: false };

	let lostFired = false;
	let restoredFired = false;
	const onLost = () => {
		lostFired = true;
	};
	const restoredPromise = new Promise((resolve) => {
		canvas.addEventListener(
			'webglcontextrestored',
			() => {
				restoredFired = true;
				resolve();
			},
			{ once: true },
		);
	});
	canvas.addEventListener('webglcontextlost', onLost, { once: true });
	ext.loseContext();
	await new Promise((r) => setTimeout(r, 80));
	ext.restoreContext();
	await restoredPromise;
	await new Promise((r) => setTimeout(r, 350));

	return {
		supported: true,
		lostFired,
		restoredFired,
		glObjectCountAfterRestore: window.__KUON_SHIN_ENGINE__.engine.stats.glObjectCount,
		textureBytesAfterRestore: window.__KUON_SHIN_ENGINE__.engine.stats.textureBytes,
	};
});

// 循环创建新 <canvas> 执行 10 次引擎创建与 destroy()
const tenCycleResults = [];
for (let i = 0; i < 10; i += 1) {
	const cycle = await page.evaluate(async () => {
		const c = document.createElement('canvas');
		c.width = 400;
		c.height = 400;
		c.style.width = '200px';
		c.style.height = '200px';
		document.body.appendChild(c);
		const eng = window.__KUON_SHIN_ENGINE__.createLive2DEngine({ seed: 'leak-check' });
		eng.attach(c);
		for (let w = 0; w < 60; w += 1) {
			const st = eng.getState().load.status;
			if (st === 'ready' || st === 'error' || st === 'unsupported_webgl2') break;
			await new Promise((r) => setTimeout(r, 50));
		}
		const readyStatus = eng.getState().load.status;
		const glBefore = eng.stats.glObjectCount;
		eng.destroy();
		const glAfter = eng.stats.glObjectCount;
		c.remove();
		return { readyStatus, glBefore, glAfter };
	});
	tenCycleResults.push(cycle);
}

const logEventsAfterCycles = (await page.events())
	.filter((e) => e.method === 'Log.entryAdded')
	.map((e) => ({ level: e.params.entry?.level, source: e.params.entry?.source, text: e.params.entry?.text }));
const webglLeakWarnings = logEventsAfterCycles.filter((l) =>
	/Too many active WebGL contexts|webgl|context.*lost|leak/i.test(l.text || ''),
);

// ======================== AC-20c: 无 WebGL2 中文错误态 ========================
const pNoGl = await task.newPage();
await pNoGl.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await pNoGl.cdp('Page.enable');
await pNoGl.cdp('Page.addScriptToEvaluateOnNewDocument', {
	source: `(() => {
		if (window.__V5_NOGL__) return;
		window.__V5_NOGL__ = true;
		const origGetContext = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function(type, ...rest) {
			if (type === 'webgl2') return null;
			return origGetContext.call(this, type, ...rest);
		};
	})();`,
});
await pNoGl.goto(`${baseUrl}/?seed=ac20-nogl`);
await pNoGl.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'unsupported_webgl2',
	undefined,
	{ timeout: 8000 },
);
await pNoGl.waitForTimeout(180);
const ac20NoWebgl2 = await pNoGl.evaluate(() => {
	const card = document.querySelector('.stage-card[role="alert"]');
	return {
		loadStatus: window.__KUON_SHIN_ENGINE__.engine.getState().load.status,
		heading: card?.querySelector('h2')?.textContent?.trim() ?? null,
		buttonCount: card?.querySelectorAll('button').length ?? -1,
		badgeHidden: document.querySelector('.stage-badge') === null,
	};
});
const noGlShot = path.join(outDir, 'ac20-no-webgl2.png');
await pNoGl.screenshot({ path: noGlShot });
screenshots.push(noGlShot);
await pNoGl.close();

// ======================== AC-20d: 损坏 Rig 中文错误态与重试按钮 ========================
const pBadRig = await task.newPage();
await pBadRig.cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await pBadRig.cdp('Page.enable');
await pBadRig.cdp('Page.addScriptToEvaluateOnNewDocument', {
	source: `(() => {
		if (window.__V5_BADRIG__) return;
		window.__V5_BADRIG__ = true;
		window.__FAIL_RIG_ONCE__ = true;
		const origFetch = window.fetch.bind(window);
		window.fetch = (input, init) => {
			const url = typeof input === 'string' ? input : input?.url || '';
			if (window.__FAIL_RIG_ONCE__ && url.includes('/assets/rig/shin.rig.json')) {
				window.__FAIL_RIG_ONCE__ = false;
				return Promise.resolve(new Response('{corrupt json', { status: 200, headers: { 'content-type': 'application/json' } }));
			}
			return origFetch(input, init);
		};
	})();`,
});
await pBadRig.goto(`${baseUrl}/?seed=ac20-badrig`);
await pBadRig.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'error',
	undefined,
	{ timeout: 8000 },
);
await pBadRig.waitForTimeout(180);
const rigErrorBeforeRetry = await pBadRig.evaluate(() => {
	const card = document.querySelector('.stage-card[role="alert"]');
	const btn = card?.querySelector('button');
	return {
		load: window.__KUON_SHIN_ENGINE__.engine.getState().load,
		heading: card?.querySelector('h2')?.textContent?.trim() ?? null,
		codeText: card?.querySelector('code')?.textContent?.trim() ?? null,
		retryButtonText: btn?.textContent?.trim() ?? null,
	};
});
const badRigShot = path.join(outDir, 'ac20-rig-error.png');
await pBadRig.screenshot({ path: badRigShot });
screenshots.push(badRigShot);

// 点击重试按钮恢复加载
await pBadRig.evaluate(() => document.querySelector('.stage-card[role="alert"] button')?.click());
await pBadRig.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready',
	undefined,
	{ timeout: 10000 },
);
const rigAfterRetry = await pBadRig.evaluate(() => ({
	loadStatus: window.__KUON_SHIN_ENGINE__.engine.getState().load.status,
	alertGone: document.querySelector('.stage-card[role="alert"]') === null,
}));
await pBadRig.close();

console.log(
	'@@RESULT ' +
		JSON.stringify({
			ac19Desktop: {
				hasHorizontalOverflow: desktopBefore.hasHorizontalOverflow || desktopAfterSliders.hasHorizontalOverflow,
				maxShiftPx: desktopDiff.maxShiftPx,
				shifted: desktopDiff.shifted,
				foldBtnShiftPx: Number(foldBtnShift.toFixed(4)),
				foldExpandedAfterCollapse: foldAfterCollapse.expanded,
			},
			ac19Narrow: {
				hasHorizontalOverflow: narrowBefore.hasHorizontalOverflow || narrowAfter.hasHorizontalOverflow,
				maxShiftPx: narrowDiff.maxShiftPx,
				shifted: narrowDiff.shifted,
			},
			ac20ContextRecovery: contextRecovery,
			ac20TenCycles: {
				count: tenCycleResults.length,
				allReady: tenCycleResults.every((c) => c.readyStatus === 'ready'),
				allZeroAfterDestroy: tenCycleResults.every((c) => c.glAfter === 0),
				webglLeakWarnings,
			},
			ac20NoWebgl2,
			ac20BadRig: { beforeRetry: rigErrorBeforeRetry, afterRetry: rigAfterRetry },
			screenshots,
		}),
);
