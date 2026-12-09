const path = await import('node:path');

const { outDir, spaceId } = __VERIFY_CONFIG__;
const task = await taskSpace(spaceId);
const page = task.page('p1');

await page.cdp('Emulation.setDeviceMetricsOverride', {
	width: 1440,
	height: 900,
	deviceScaleFactor: 2,
	mobile: false,
});
await page.waitForTimeout(150);

// 切到 manual 模式稳定参数
await page.evaluate(() => {
	const h = window.__KUON_SHIN_ENGINE__;
	h.engine.setInputMode('manual');
	h.engine.resetParams();
	h.engine.setGlasses(false);
	h.engine.setExpression('calm_truth');
	h.engine.setCameraPreset('bust');
	h.engine.resetCamera();
});
await page.waitForTimeout(450);

// AC-07: 8 边界视线 × 3 眼开合 × 2 转头 = 48 组合
const iris48 = await page.evaluate(() => {
	const h = window.__KUON_SHIN_ENGINE__;
	const gazes = [
		[-1, 0],
		[1, 0],
		[0, -1],
		[0, 1],
		[-1, -1],
		[-1, 1],
		[1, -1],
		[1, 1],
	];
	const eyeOpens = [1.0, 0.4, 0.0];
	const yaws = [-30, 30];

	h.engine.setDebugIrisMask(true);
	const failures = [];
	let total = 0;
	let maxOutside = 0;
	let minOpenInside = Infinity;
	let maxClosedInside = 0;

	for (const yaw of yaws) {
		h.engine.setParam('ParamAngleX', yaw);
		for (const open of eyeOpens) {
			h.engine.setParam('ParamEyeLOpen', open);
			h.engine.setParam('ParamEyeROpen', open);
			for (const [gx, gy] of gazes) {
				h.engine.setParam('ParamEyeBallX', gx);
				h.engine.setParam('ParamEyeBallY', gy);
				const s = h.debug.sampleIrisMask();
				total += 1;
				if (s.magentaOutside > maxOutside) maxOutside = s.magentaOutside;
				if (open > 0) {
					if (s.magentaInside < minOpenInside) minOpenInside = s.magentaInside;
					if (s.magentaOutside !== 0 || s.magentaInside <= 0) {
						failures.push({ yaw, open, gx, gy, ...s });
					}
				} else {
					if (s.magentaInside > maxClosedInside) maxClosedInside = s.magentaInside;
					if (s.magentaOutside !== 0 || s.magentaInside !== 0) {
						failures.push({ yaw, open, gx, gy, ...s });
					}
				}
			}
		}
	}

	h.engine.setDebugIrisMask(false);
	h.engine.resetParams();
	return {
		total,
		passed: total - failures.length,
		maxOutside,
		minOpenInside: Number.isFinite(minOpenInside) ? minOpenInside : 0,
		maxClosedInside,
		failures,
	};
});

// AC-03 全部极值角度关键帧截屏 + AC-06 读数复验
const poses = [
	{ name: 'ac03-yaw-neg30.png', params: { ParamAngleX: -30 } },
	{ name: 'ac03-yaw-pos30.png', params: { ParamAngleX: 30 } },
	{ name: 'ac03-pitch-neg30.png', params: { ParamAngleY: -30 } },
	{ name: 'ac03-pitch-pos30.png', params: { ParamAngleY: 30 } },
	{ name: 'ac03-roll-neg30.png', params: { ParamAngleZ: -30 } },
	{ name: 'ac03-roll-pos30.png', params: { ParamAngleZ: 30 } },
	{ name: 'ac03-diag-nn.png', params: { ParamAngleX: -30, ParamAngleY: -30 } },
	{ name: 'ac03-diag-np.png', params: { ParamAngleX: -30, ParamAngleY: 30 } },
	{ name: 'ac03-diag-pn.png', params: { ParamAngleX: 30, ParamAngleY: -30 } },
	{ name: 'ac03-diag-pp.png', params: { ParamAngleX: 30, ParamAngleY: 30 } },
	{ name: 'ac03-body-neg10.png', params: { ParamBodyAngleX: -10 } },
	{ name: 'ac03-body-pos10.png', params: { ParamBodyAngleX: 10 } },
];

const screenshots = [];
let ac06Yaw30Param = null;

for (const pose of poses) {
	await page.evaluate((p) => {
		const h = window.__KUON_SHIN_ENGINE__;
		h.engine.resetParams();
		for (const [k, v] of Object.entries(p)) {
			h.engine.setParam(k, v);
		}
	}, pose.params);
	await page.waitForTimeout(160);
	if (pose.name === 'ac03-yaw-pos30.png') {
		ac06Yaw30Param = await page.evaluate(() => {
			const buf = new Float32Array(17);
			window.__KUON_SHIN_ENGINE__.engine.readParams(buf);
			return { angleX: buf[0], readoutText: document.querySelector('output[for="param-ParamAngleX"]')?.textContent ?? '' };
		});
	}
	const shotPath = path.join(outDir, pose.name);
	await page.screenshot({ path: shotPath });
	screenshots.push(shotPath);
}

// AC-10 戴镜默认与极值转头截屏
await page.evaluate(() => {
	window.__KUON_SHIN_ENGINE__.engine.resetParams();
	const rows = Array.from(document.querySelectorAll('label.sw-row'));
	const glassesRow = rows.find((el) => el.textContent?.includes('眼镜'));
	glassesRow?.querySelector('[role="switch"]')?.click();
});
await page.waitForTimeout(320);

const glassesVisibleOn = await page.evaluate(
	() => window.__KUON_SHIN_ENGINE__.engine.getState().glassesVisible,
);
const glassesPoses = [
	{ name: 'ac10-glasses-front.png', params: {} },
	{ name: 'ac10-glasses-yaw30.png', params: { ParamAngleX: 30, ParamAngleY: 12 } },
	{ name: 'ac10-glasses-yaw-neg30.png', params: { ParamAngleX: -30, ParamAngleY: -12 } },
];
for (const pose of glassesPoses) {
	await page.evaluate((p) => {
		const h = window.__KUON_SHIN_ENGINE__;
		h.engine.resetParams();
		for (const [k, v] of Object.entries(p)) {
			h.engine.setParam(k, v);
		}
	}, pose.params);
	await page.waitForTimeout(160);
	const shotPath = path.join(outDir, pose.name);
	await page.screenshot({ path: shotPath });
	screenshots.push(shotPath);
}

// 摘下眼镜复位
await page.evaluate(() => {
	window.__KUON_SHIN_ENGINE__.engine.resetParams();
	const rows = Array.from(document.querySelectorAll('label.sw-row'));
	const glassesRow = rows.find((el) => el.textContent?.includes('眼镜'));
	glassesRow?.querySelector('[role="switch"]')?.click();
});
await page.waitForTimeout(260);
const glassesVisibleOff = await page.evaluate(
	() => window.__KUON_SHIN_ENGINE__.engine.getState().glassesVisible,
);

console.log(
	'@@RESULT ' +
		JSON.stringify({
			iris48,
			ac06Yaw30Param,
			glassesToggle: { on: glassesVisibleOn, off: glassesVisibleOff },
			screenshotCount: screenshots.length,
			screenshots,
		}),
);
