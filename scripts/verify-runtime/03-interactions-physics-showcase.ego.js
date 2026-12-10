const path = await import('node:path');

const { baseUrl, outDir, spaceId } = __VERIFY_CONFIG__;
const task = await taskSpace(spaceId);
const page = task.page('p1');

await page.cdp('Emulation.setDeviceMetricsOverride', {
	width: 1440,
	height: 900,
	deviceScaleFactor: 2,
	mobile: false,
});
await page.waitForTimeout(150);

const screenshots = [];

// ======================== AC-11: 半身 ↔ 全身连切 5 次 & 清零缩放 ========================
await page.evaluate(() => {
	const h = window.__KUON_SHIN_ENGINE__;
	h.engine.setInputMode('manual');
	h.engine.resetParams();
	h.engine.setCameraPreset('bust');
});
await page.waitForTimeout(450);

// 先滚轮放大再切全身，确认切换预设会清零用户叠加缩放
await page.cdp('Input.dispatchMouseEvent', {
	type: 'mouseWheel',
	x: 520,
	y: 420,
	deltaX: 0,
	deltaY: -450,
});
await page.waitForTimeout(120);
const zoomBeforePresetSwitch = await page.evaluate(
	() => window.__KUON_SHIN_ENGINE__.engine.stats.cameraZoom,
);

const presetSeq = ['全身', '半身', '全身', '半身', '全身'];
const presetHistory = [];
for (let i = 0; i < presetSeq.length; i += 1) {
	const label = presetSeq[i];
	await page.evaluate((text) => {
		const group = document.querySelector('[aria-label="镜头"]');
		const btn = Array.from(group?.querySelectorAll('button') || []).find(
			(b) => b.textContent?.trim() === text,
		);
		if (!btn) throw new Error(`camera preset button not found: ${text}`);
		btn.click();
	}, label);
	await page.waitForTimeout(460);
	const st = await page.evaluate(() => ({
		preset: window.__KUON_SHIN_ENGINE__.engine.getState().cameraPreset,
		zoom: Number(window.__KUON_SHIN_ENGINE__.engine.stats.cameraZoom.toFixed(3)),
	}));
	presetHistory.push(st);
	if (i === 0) {
		const p = path.join(outDir, 'ac11-full-body.png');
		await page.screenshot({ path: p });
		screenshots.push(p);
	}
}
await page.evaluate(() => {
	const group = document.querySelector('[aria-label="镜头"]');
	Array.from(group?.querySelectorAll('button') || [])
		.find((b) => b.textContent?.trim() === '半身')
		?.click();
});
await page.waitForTimeout(460);
const bustRetShot = path.join(outDir, 'ac11-bust-return.png');
await page.screenshot({ path: bustRetShot });
screenshots.push(bustRetShot);

// ======================== AC-12: 滚轮缩放范围、安全拖拽不误触点击、重置镜头 ========================
for (let i = 0; i < 10; i += 1) {
	await page.cdp('Input.dispatchMouseEvent', {
		type: 'mouseWheel',
		x: 520,
		y: 420,
		deltaX: 0,
		deltaY: -600,
	});
}
const zoomMax = await page.evaluate(() => window.__KUON_SHIN_ENGINE__.engine.stats.cameraZoom);
for (let i = 0; i < 20; i += 1) {
	await page.cdp('Input.dispatchMouseEvent', {
		type: 'mouseWheel',
		x: 520,
		y: 420,
		deltaX: 0,
		deltaY: 600,
	});
}
const zoomMin = await page.evaluate(() => window.__KUON_SHIN_ENGINE__.engine.stats.cameraZoom);

// 拖拽 70px 跨过 face 热区，断言不误触发点击冲量
await page.waitForTimeout(500);
const facePt = await page.evaluate(() =>
	window.__KUON_SHIN_ENGINE__.debug.hitAreaClientPoint('face'),
);
const anglesBeforeDrag = await page.evaluate(() =>
	window.__KUON_SHIN_ENGINE__.debug.readPhysicsAngles(),
);
if (facePt) {
	await page.cdp('Input.dispatchMouseEvent', {
		type: 'mouseMoved',
		x: facePt.x,
		y: facePt.y,
		pointerType: 'mouse',
	});
	await page.cdp('Input.dispatchMouseEvent', {
		type: 'mousePressed',
		x: facePt.x,
		y: facePt.y,
		button: 'left',
		buttons: 1,
		clickCount: 1,
		pointerType: 'mouse',
	});
	for (let s = 1; s <= 7; s += 1) {
		await page.cdp('Input.dispatchMouseEvent', {
			type: 'mouseMoved',
			x: facePt.x + s * 10,
			y: facePt.y + s * 4,
			buttons: 1,
			pointerType: 'mouse',
		});
		await page.waitForTimeout(16);
	}
	await page.cdp('Input.dispatchMouseEvent', {
		type: 'mouseReleased',
		x: facePt.x + 70,
		y: facePt.y + 28,
		button: 'left',
		buttons: 0,
		clickCount: 1,
		pointerType: 'mouse',
	});
}
await page.waitForTimeout(100);
const anglesAfterDrag = await page.evaluate(() =>
	window.__KUON_SHIN_ENGINE__.debug.readPhysicsAngles(),
);
const dragHairDelta = Math.abs((anglesAfterDrag.hair_bangs || 0) - (anglesBeforeDrag.hair_bangs || 0));

// BUG-06 回归：按下拖动后不发 pointerup，直接以 buttons=0 移回画布断言零粘连拖拽
await page.cdp('Input.dispatchMouseEvent', {
	type: 'mouseMoved',
	x: 520,
	y: 450,
	pointerType: 'mouse',
});
await page.cdp('Input.dispatchMouseEvent', {
	type: 'mousePressed',
	x: 520,
	y: 450,
	button: 'left',
	buttons: 1,
	clickCount: 1,
	pointerType: 'mouse',
});
await page.cdp('Input.dispatchMouseEvent', {
	type: 'mouseMoved',
	x: 570,
	y: 470,
	buttons: 1,
	pointerType: 'mouse',
});
await page.waitForTimeout(40);
const faceBeforeNoBtnHover = await page.evaluate(() =>
	window.__KUON_SHIN_ENGINE__.debug.hitAreaClientPoint('face'),
);
await page.cdp('Input.dispatchMouseEvent', {
	type: 'mouseMoved',
	x: 260,
	y: 200,
	buttons: 0,
	pointerType: 'mouse',
});
await page.waitForTimeout(40);
const faceAfterNoBtnHover = await page.evaluate(() =>
	window.__KUON_SHIN_ENGINE__.debug.hitAreaClientPoint('face'),
);
const stickyDragShiftPx =
	faceBeforeNoBtnHover && faceAfterNoBtnHover
		? Math.hypot(
				faceAfterNoBtnHover.x - faceBeforeNoBtnHover.x,
				faceAfterNoBtnHover.y - faceBeforeNoBtnHover.y,
		  )
		: -1;

await page.evaluate(() => {
	document.querySelector('button[aria-label="重置镜头"]')?.click();
});
await page.waitForTimeout(450);
const zoomAfterReset = await page.evaluate(() =>
	Number(window.__KUON_SHIN_ENGINE__.engine.stats.cameraZoom.toFixed(3)),
);

// ======================== AC-08 & AC-09: 物理滞后收敛 + 0/1/2 三档零 NaN ========================
await page.evaluate(() => {
	const h = window.__KUON_SHIN_ENGINE__;
	h.engine.setInputMode('manual');
	h.engine.resetParams();
	h.engine.setPhysicsScale(1.0);
});
await page.waitForTimeout(200);

// 快速往复拨动头身，页内逐帧 rAF 连续捕获整段甩头窗口峰值并在停手满 2.0 秒时验收敛
await page.evaluate(() => {
	window.__AC08_REC__ = { active: true, maxPeakDeg: 0, frames: 0 };
	const sample = () => {
		const rec = window.__AC08_REC__;
		if (!rec || !rec.active) return;
		const angles = window.__KUON_SHIN_ENGINE__.debug.readPhysicsAngles();
		for (const x of Object.values(angles)) {
			const abs = Math.abs(x);
			if (abs > rec.maxPeakDeg) rec.maxPeakDeg = abs;
		}
		rec.frames += 1;
		requestAnimationFrame(sample);
	};
	requestAnimationFrame(sample);
});

const flickSeq = [-28, 28, -24, 24, 0];
for (const deg of flickSeq) {
	await page.evaluate((v) => {
		const h = window.__KUON_SHIN_ENGINE__;
		h.engine.setParam('ParamAngleX', v);
		h.engine.setParam('ParamBodyAngleX', (v / 30) * 9);
	}, deg);
	await page.waitForTimeout(80);
}
// 停手（deg = 0）已过 80ms，继续采集 120ms 捕获末段回弹峰值，再等 1800ms（合计停手满 2000ms）校验收敛
await page.waitForTimeout(120);
const ac08Capture = await page.evaluate(() => {
	const rec = window.__AC08_REC__;
	if (rec) rec.active = false;
	return {
		maxPeakDeg: rec ? rec.maxPeakDeg : 0,
		sampledFrames: rec ? rec.frames : 0,
	};
});
const maxPeakDeg = ac08Capture.maxPeakDeg;
await page.waitForTimeout(1800);
const convergedMaxDeg = await page.evaluate(() => {
	const a = window.__KUON_SHIN_ENGINE__.debug.readPhysicsAngles();
	return Number(Math.max(...Object.values(a).map((x) => Math.abs(x))).toFixed(4));
});

const physicsScales = {};
for (const sc of [0, 1.0, 2.0]) {
	await page.evaluate((s) => {
		window.__KUON_SHIN_ENGINE__.engine.setPhysicsScale(s);
	}, sc);
	for (const deg of [-30, 30, -30, 0]) {
		await page.evaluate((v) => {
			window.__KUON_SHIN_ENGINE__.engine.setParam('ParamAngleX', v);
		}, deg);
		await page.waitForTimeout(60);
	}
	await page.waitForTimeout(250);
	physicsScales[String(sc)] = await page.evaluate(() => {
		const a = window.__KUON_SHIN_ENGINE__.debug.readPhysicsAngles();
		const vals = Object.values(a);
		return {
			chainCount: vals.length,
			allFinite: vals.every((v) => Number.isFinite(v)),
			maxAbsDeg: Number(Math.max(...vals.map((v) => Math.abs(v))).toFixed(4)),
		};
	});
}
await page.evaluate(() => window.__KUON_SHIN_ENGINE__.engine.resetParams());

// ======================== AC-13: ?seed=sweep-check 静置 15s + 全视口跟随 + 1s 回中 + 三热区点击 ========================
await page.goto(`${baseUrl}/?seed=sweep-check`);
await page.waitForFunction(
	() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready',
	undefined,
	{ timeout: 10000 },
);

await page.evaluate(() => {
	window.__IDLE15__ = {
		breathMin: Infinity,
		breathMax: -Infinity,
		blinks: 0,
		inBlink: false,
		timer: null,
	};
	const buf = new Float32Array(17);
	const rec = window.__IDLE15__;
	rec.timer = setInterval(() => {
		window.__KUON_SHIN_ENGINE__.engine.readParams(buf);
		const eyeL = buf[3];
		const breath = buf[16];
		if (breath < rec.breathMin) rec.breathMin = breath;
		if (breath > rec.breathMax) rec.breathMax = breath;
		if (!rec.inBlink && eyeL < 0.35) {
			rec.inBlink = true;
			rec.blinks += 1;
		} else if (rec.inBlink && eyeL > 0.8) {
			rec.inBlink = false;
		}
	}, 40);
});
await page.waitForTimeout(7600);
await page.waitForTimeout(7600);
const idle15 = await page.evaluate(() => {
	const rec = window.__IDLE15__;
	if (rec.timer !== null) clearInterval(rec.timer);
	return {
		breathSpan: Number((rec.breathMax - rec.breathMin).toFixed(3)),
		blinks: rec.blinks,
	};
});

// 全视口跟随 + 离窗 1s 平滑回中
await page.cdp('Input.dispatchMouseEvent', {
	type: 'mouseMoved',
	x: 1380,
	y: 90,
	pointerType: 'mouse',
});
await page.waitForTimeout(500);
const followPeak = await page.evaluate(() => {
	const buf = new Float32Array(17);
	window.__KUON_SHIN_ENGINE__.engine.readParams(buf);
	return { angleX: Number(buf[0].toFixed(2)), angleY: Number(buf[1].toFixed(2)) };
});
await page.evaluate(() => {
	document.documentElement.dispatchEvent(new PointerEvent('pointerleave'));
});
await page.waitForTimeout(1550);
const followReturned = await page.evaluate(() => {
	const buf = new Float32Array(17);
	window.__KUON_SHIN_ENGINE__.engine.readParams(buf);
	return { angleX: Number(buf[0].toFixed(2)), angleY: Number(buf[1].toFixed(2)) };
});

// 三热区真实点击
await page.evaluate(() => window.__KUON_SHIN_ENGINE__.engine.setInputMode('manual'));
await page.waitForTimeout(500);
const hitChecks = {};
for (const areaId of ['ahoge', 'face', 'badge_torso']) {
	const pt = await page.evaluate(
		(id) => window.__KUON_SHIN_ENGINE__.debug.hitAreaClientPoint(id),
		areaId,
	);
	const before = await page.evaluate(() => window.__KUON_SHIN_ENGINE__.debug.readPhysicsAngles());
	if (pt) {
		await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, pointerType: 'mouse' });
		await page.cdp('Input.dispatchMouseEvent', {
			type: 'mousePressed',
			x: pt.x,
			y: pt.y,
			button: 'left',
			buttons: 1,
			clickCount: 1,
			pointerType: 'mouse',
		});
		await page.waitForTimeout(30);
		await page.cdp('Input.dispatchMouseEvent', {
			type: 'mouseReleased',
			x: pt.x,
			y: pt.y,
			button: 'left',
			buttons: 0,
			clickCount: 1,
			pointerType: 'mouse',
		});
	}
	await page.waitForTimeout(90);
	const after = await page.evaluate(() => window.__KUON_SHIN_ENGINE__.debug.readPhysicsAngles());
	const delta = Math.max(
		...Object.keys(after).map((k) => Math.abs((after[k] || 0) - (before[k] || 0))),
	);
	hitChecks[areaId] = { point: pt ? { x: Math.round(pt.x), y: Math.round(pt.y) } : null, deltaDeg: Number(delta.toFixed(3)) };
	await page.waitForTimeout(360);
}

// ======================== AC-14: 5 组表情 + 20s 自动演示与快照规则 ========================
const exprLabels = ['平静求真', '好奇', '认真专注', '微愣', '困倦疲惫'];
const exprChecks = [];
for (const label of exprLabels) {
	await page.evaluate((txt) => {
		const grp = document.querySelector('[aria-label="表情"]');
		const btn = Array.from(grp?.querySelectorAll('button') || []).find((b) => b.textContent?.trim() === txt);
		if (!btn) throw new Error(`expression button not found: ${txt}`);
		btn.click();
	}, label);
	await page.waitForTimeout(360);
	const id = await page.evaluate(() => window.__KUON_SHIN_ENGINE__.engine.getState().expression);
	exprChecks.push({ label, expression: id });
}

// 准备快照状态：pointer + curious + glasses=true
await page.evaluate(() => {
	const h = window.__KUON_SHIN_ENGINE__;
	h.engine.setInputMode('pointer');
	h.engine.setExpression('curious');
	h.engine.setGlasses(true);
});
await page.waitForTimeout(260);

// 开启自动演示，连续观察 20 秒（分两段 wait）
await page.evaluate(() => {
	const rows = Array.from(document.querySelectorAll('label.sw-row'));
	rows.find((el) => el.textContent?.includes('自动演示'))?.querySelector('[role="switch"]')?.click();
	window.__SHOWCASE20__ = {
		expressions: new Set(),
		glassesValues: new Set(),
		maxAbsYaw: 0,
		timer: null,
	};
	const buf = new Float32Array(17);
	const rec = window.__SHOWCASE20__;
	rec.timer = setInterval(() => {
		const st = window.__KUON_SHIN_ENGINE__.engine.getState();
		rec.expressions.add(st.expression);
		rec.glassesValues.add(st.glassesVisible);
		window.__KUON_SHIN_ENGINE__.engine.readParams(buf);
		if (Math.abs(buf[0]) > rec.maxAbsYaw) rec.maxAbsYaw = Math.abs(buf[0]);
	}, 250);
});
await page.waitForTimeout(10100);
// 演示中测试不中断操作：调整 physicsScale 与点击呆毛热区
await page.evaluate(() => {
	window.__KUON_SHIN_ENGINE__.engine.setPhysicsScale(1.4);
});
const stillShowcaseAfterPhysics = await page.evaluate(
	() => window.__KUON_SHIN_ENGINE__.engine.getState().inputMode === 'showcase',
);
const showcaseShot = path.join(outDir, 'ac14-showcase-20s.png');
await page.screenshot({ path: showcaseShot });
screenshots.push(showcaseShot);
await page.waitForTimeout(10100);

const showcase20 = await page.evaluate(() => {
	const rec = window.__SHOWCASE20__;
	if (rec.timer !== null) clearInterval(rec.timer);
	return {
		expressionsSeen: Array.from(rec.expressions),
		glassesStatesSeen: Array.from(rec.glassesValues),
		maxAbsYaw: Number(rec.maxAbsYaw.toFixed(2)),
	};
});

// 关闭自动演示，验证恢复快照（pointer + curious + glasses=true）
await page.evaluate(() => {
	const rows = Array.from(document.querySelectorAll('label.sw-row'));
	rows.find((el) => el.textContent?.includes('自动演示'))?.querySelector('[role="switch"]')?.click();
});
await page.waitForTimeout(150);
const snapshotRestored = await page.evaluate(() => {
	const st = window.__KUON_SHIN_ENGINE__.engine.getState();
	return {
		inputMode: st.inputMode,
		expression: st.expression,
		glassesVisible: st.glassesVisible,
	};
});

// ======================== AC-15: 滑块锁、单解、单眼锁停双侧眨眼、重置参数范围 ========================
await page.evaluate(() => {
	const h = window.__KUON_SHIN_ENGINE__;
	h.engine.setInputMode('pointer');
	h.engine.setExpression('curious');
	h.engine.setGlasses(true);
	const input = document.getElementById('param-ParamAngleX');
	const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
	setter.call(input, '-22');
	input.dispatchEvent(new Event('input', { bubbles: true }));
	input.dispatchEvent(new Event('change', { bubbles: true }));
});
await page.waitForTimeout(150);
// 移动鼠标到右边，断言锁住的 ParamAngleX 保持 -22 不被抢回
await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1360, y: 120, pointerType: 'mouse' });
await page.waitForTimeout(350);
const lockHeld = await page.evaluate(() => {
	const buf = new Float32Array(17);
	window.__KUON_SHIN_ENGINE__.engine.readParams(buf);
	return {
		hasUnlockButton: Boolean(document.querySelector('button[aria-label="解锁转头"]')),
		angleXWhileLocked: Number(buf[0].toFixed(2)),
	};
});

// 单独解锁 ParamAngleX，断言鼠标重新接管
await page.evaluate(() => {
	document.querySelector('button[aria-label="解锁转头"]')?.click();
});
await page.waitForTimeout(450);
const afterSingleUnlock = await page.evaluate(() => {
	const buf = new Float32Array(17);
	window.__KUON_SHIN_ENGINE__.engine.readParams(buf);
	return {
		hasUnlockButton: Boolean(document.querySelector('button[aria-label="解锁转头"]')),
		angleXAfterUnlock: Number(buf[0].toFixed(2)),
	};
});

// 锁住单侧左眼 ParamEyeLOpen = 0.6，观察 6.5 秒内右眼不眨眼（> 0.9）
await page.evaluate(() => {
	window.__KUON_SHIN_ENGINE__.engine.setExpression('calm_truth');
	window.__KUON_SHIN_ENGINE__.engine.setParam('ParamEyeLOpen', 0.6);
	window.__RIGHT_EYE_MIN__ = 1;
	const buf = new Float32Array(17);
	window.__EYE_LOCK_TIMER__ = setInterval(() => {
		window.__KUON_SHIN_ENGINE__.engine.readParams(buf);
		if (buf[4] < window.__RIGHT_EYE_MIN__) window.__RIGHT_EYE_MIN__ = buf[4];
	}, 40);
});
await page.waitForTimeout(6500);
const singleEyeLockPauseBlink = await page.evaluate(() => {
	clearInterval(window.__EYE_LOCK_TIMER__);
	return { rightEyeMinDuring6_5s: Number(window.__RIGHT_EYE_MIN__.toFixed(3)) };
});

// 点击「重置参数」，断言锁清空、physicsScale=1.0，但表情、眼镜、镜头、inputMode 不变
await page.evaluate(() => {
	const h = window.__KUON_SHIN_ENGINE__;
	h.engine.setExpression('focused');
	h.engine.setGlasses(true);
	h.engine.setCameraPreset('full');
	h.engine.setPhysicsScale(1.7);
	h.engine.setParam('ParamAngleY', 15);
});
await page.waitForTimeout(150);
await page.evaluate(() => {
	const btn = Array.from(document.querySelectorAll('button.text-btn')).find(
		(b) => b.textContent?.trim() === '重置参数',
	);
	if (!btn) throw new Error('reset params button not found');
	btn.click();
});
await page.waitForTimeout(150);
const afterResetParams = await page.evaluate(() => {
	const st = window.__KUON_SHIN_ENGINE__.engine.getState();
	return {
		lockedCount: st.lockedParams.size,
		physicsScale: st.physicsScale,
		expression: st.expression,
		glassesVisible: st.glassesVisible,
		cameraPreset: st.cameraPreset,
		inputMode: st.inputMode,
	};
});

console.log(
	'@@RESULT ' +
		JSON.stringify({
			ac11: { zoomBeforePresetSwitch: Number(zoomBeforePresetSwitch.toFixed(3)), presetHistory },
			ac12: {
				zoomMax: Number(zoomMax.toFixed(3)),
				zoomMin: Number(zoomMin.toFixed(3)),
				dragHairDelta: Number(dragHairDelta.toFixed(3)),
				stickyDragShiftPx: Number(stickyDragShiftPx.toFixed(3)),
				zoomAfterReset,
			},
			ac08: { maxPeakDeg: Number(maxPeakDeg.toFixed(3)), convergedMaxDeg },
			ac09: physicsScales,
			ac13: { idle15, followPeak, followReturned, hitChecks },
			ac14: { exprChecks, stillShowcaseAfterPhysics, showcase20, snapshotRestored },
			ac15: { lockHeld, afterSingleUnlock, singleEyeLockPauseBlink, afterResetParams },
			screenshots,
		}),
);
