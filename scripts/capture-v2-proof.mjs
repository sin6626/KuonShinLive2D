#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(REPO_ROOT, '.workflow/v2-engine-proof');
const RAW_DIR = path.join(OUT_DIR, '_frames');
const PORT = 4173;
const BASE_URL = `http://127.0.0.1:${PORT}`;

async function waitForServer(url, timeoutMs = 12000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const res = await fetch(url);
			if (res.ok) return;
		} catch {}
		await new Promise((r) => setTimeout(r, 150));
	}
	throw new Error(`Preview server timeout: ${url}`);
}

function startPreview() {
	return spawn('pnpm', ['preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
		cwd: REPO_ROOT,
		detached: true,
		stdio: ['ignore', 'pipe', 'pipe'],
	});
}

async function stopPreview(child) {
	if (!child || child.exitCode !== null) return;
	const killGroup = (sig) => {
		try {
			process.kill(-child.pid, sig);
		} catch {
			try {
				child.kill(sig);
			} catch {}
		}
	};
	killGroup('SIGTERM');
	const deadline = Date.now() + 3000;
	while (child.exitCode === null && Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, 100));
	}
	if (child.exitCode === null) killGroup('SIGKILL');
}

const EGO_SCRIPT = `
const fs = await import('node:fs/promises');
const path = await import('node:path');
const { baseUrl, rawDir } = __PROOF_CFG__;
await fs.mkdir(rawDir, { recursive: true });

const profs = await profiles();
const sinProfile = profs.find((p) => p.name === 'Sin (Chrome)');
const task = await taskSpace('KuonShinLive2D v2-proof', sinProfile ? { profileId: sinProfile.id } : {});
try {
	const page = task.page('p1');
	await page.cdp('Emulation.setDeviceMetricsOverride', {
		width: 1440,
		height: 900,
		deviceScaleFactor: 2,
		mobile: false,
	});
	await page.goto(baseUrl + '/?seed=v2-proof');
	await page.waitForFunction(
		() => window.__KUON_SHIN_ENGINE__?.engine?.getState()?.load?.status === 'ready',
		undefined,
		{ timeout: 12000 },
	);
	await page.waitForTimeout(450);

	// 折叠右侧面板让角色画面最大化居中以便超清特写
	await page.evaluate(() => {
		const foldBtn = document.querySelector('.fold-btn[aria-expanded="true"]');
		if (foldBtn) foldBtn.click();
	});
	await page.waitForTimeout(450);

	const stats = await page.evaluate(() => window.__KUON_SHIN_ENGINE__.engine.stats);
	const files = {};
	const snap = async (key) => {
		const p = path.join(rawDir, key + '.png');
		await page.screenshot({ path: p });
		files[key] = p;
		return p;
	};

	const setManualPose = async (params, opts = {}) => {
		await page.evaluate(({ params, opts }) => {
			const h = window.__KUON_SHIN_ENGINE__;
			h.engine.setInputMode('manual');
			h.engine.resetParams();
			h.engine.setExpression(opts.expression || 'calm_truth');
			h.engine.setGlasses(Boolean(opts.glasses));
			h.engine.setParam('ParamEyeLOpen', params.ParamEyeLOpen ?? 1.0);
			h.engine.setParam('ParamEyeROpen', params.ParamEyeROpen ?? 1.0);
			for (const [k, v] of Object.entries(params)) {
				h.engine.setParam(k, v);
			}
		}, { params, opts });
		await page.waitForTimeout(opts.waitMs || 260);
	};

	// 1. 默认半身 & 全身
	await setManualPose({});
	await page.evaluate(() => {
		const h = window.__KUON_SHIN_ENGINE__;
		h.engine.setCameraPreset('bust');
		h.engine.resetCamera();
	});
	await page.waitForTimeout(450);
	await snap('01_bust');

	await page.evaluate(() => {
		const h = window.__KUON_SHIN_ENGINE__;
		h.engine.setCameraPreset('full');
	});
	await page.waitForTimeout(480);
	await snap('01_full');

	// 回到半身并滚轮放大至 ~1.85x 拍清晰 200% 面部特写
	const zoomInFace = async () => {
		await page.evaluate(() => {
			const h = window.__KUON_SHIN_ENGINE__;
			h.engine.setCameraPreset('bust');
			h.engine.resetCamera();
		});
		await page.waitForTimeout(420);
		for (let i = 0; i < 6; i += 1) {
			await page.cdp('Input.dispatchMouseEvent', {
				type: 'mouseWheel',
				x: 720,
				y: 380,
				deltaX: 0,
				deltaY: -120,
			});
		}
		await page.waitForTimeout(160);
	};

	await zoomInFace();
	await snap('01_bust_closeup');

	// 2. 日常鼠标跟随 6 方向 (真实 pointer 模式 + 真实鼠标移动)
	await page.evaluate(() => {
		const h = window.__KUON_SHIN_ENGINE__;
		h.engine.resetParams();
		h.engine.setGlasses(false);
		h.engine.setExpression('calm_truth');
		h.engine.setInputMode('pointer');
		// 锁住睁眼避免拍照瞬间正好眨眼
		h.engine.setParam('ParamEyeLOpen', 1.0);
		h.engine.setParam('ParamEyeROpen', 1.0);
	});
	await page.waitForTimeout(200);
	const gazeTargets = [
		{ key: '02_gaze_left', label: 'Mouse Left', x: 80, y: 450 },
		{ key: '02_gaze_right', label: 'Mouse Right', x: 1360, y: 450 },
		{ key: '02_gaze_up', label: 'Mouse Up', x: 720, y: 50 },
		{ key: '02_gaze_down', label: 'Mouse Down', x: 720, y: 860 },
		{ key: '02_gaze_ul', label: 'Mouse Up-Left', x: 110, y: 80 },
		{ key: '02_gaze_dr', label: 'Mouse Down-Right', x: 1330, y: 830 },
	];
	const gazeReadouts = {};
	for (const t of gazeTargets) {
		await page.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: t.x, y: t.y, pointerType: 'mouse' });
		await page.waitForTimeout(700);
		gazeReadouts[t.key] = await page.evaluate(() => {
			const buf = new Float32Array(17);
			window.__KUON_SHIN_ENGINE__.engine.readParams(buf);
			return {
				ax: Number(buf[0].toFixed(1)),
				ay: Number(buf[1].toFixed(1)),
				ex: Number(buf[7].toFixed(2)),
				ey: Number(buf[8].toFixed(2)),
			};
		});
		await snap(t.key);
	}

	// 3. 眨眼 & 闭眼 5 联
	const blinkPoses = [
		{ key: '03_open_100', params: { ParamEyeLOpen: 1.0, ParamEyeROpen: 1.0 } },
		{ key: '03_open_050', params: { ParamEyeLOpen: 0.5, ParamEyeROpen: 0.5 } },
		{ key: '03_open_020', params: { ParamEyeLOpen: 0.2, ParamEyeROpen: 0.2 } },
		{ key: '03_open_000', params: { ParamEyeLOpen: 0.0, ParamEyeROpen: 0.0 } },
		{ key: '03_smile_closed', params: { ParamEyeLOpen: 0.0, ParamEyeROpen: 0.0, ParamEyeLSmile: 1.0, ParamEyeRSmile: 1.0, ParamMouthForm: 0.65 } },
	];
	for (const bp of blinkPoses) {
		await setManualPose(bp.params);
		await snap(bp.key);
	}

	// 4. 5 层 AIUEO 口型与嘟嘴
	const mouthPoses = [
		{ key: '04_mouth_closed', params: { ParamMouthOpenY: 0.0, ParamMouthForm: 0.0 } },
		{ key: '04_mouth_smile', params: { ParamMouthOpenY: 0.0, ParamMouthForm: 0.85 } },
		{ key: '04_mouth_a', params: { ParamMouthOpenY: 0.88, ParamMouthForm: 0.35 } },
		{ key: '04_mouth_ie', params: { ParamMouthOpenY: 0.52, ParamMouthForm: 0.85 } },
		{ key: '04_mouth_pout', params: { ParamMouthOpenY: 0.48, ParamMouthForm: -0.78 } },
	];
	for (const mp of mouthPoses) {
		await setManualPose(mp.params);
		await snap(mp.key);
	}

	// 5. 眼镜极限 5 联
	const glassPoses = [
		{ key: '05_glass_rest', params: {} },
		{ key: '05_glass_left', params: { ParamAngleX: -30 } },
		{ key: '05_glass_right', params: { ParamAngleX: 30 } },
		{ key: '05_glass_up', params: { ParamAngleY: 25 } },
		{ key: '05_glass_down', params: { ParamAngleY: -25 } },
	];
	for (const gp of glassPoses) {
		await setManualPose(gp.params, { glasses: true, waitMs: 320 });
		await snap(gp.key);
	}

	// 6. 5 组表情预设
	const exprs = ['calm_truth', 'curious', 'focused', 'startled', 'sleepy'];
	for (const expr of exprs) {
		await page.evaluate((e) => {
			const h = window.__KUON_SHIN_ENGINE__;
			h.engine.setInputMode('manual');
			h.engine.resetParams();
			h.engine.setGlasses(false);
			h.engine.setExpression(e);
		}, expr);
		await page.waitForTimeout(480);
		await snap('06_expr_' + expr);
	}

	console.log('@@RESULT ' + JSON.stringify({ stats, files, gazeReadouts }));
} finally {
	await task.finish({ keep: [] });
}
`;

const COMPOSE_PY = `
import json, os, sys
from PIL import Image, ImageDraw

raw_dir = sys.argv[1]
out_dir = sys.argv[2]
gaze = json.loads(sys.argv[3])

def crop_center(img, cx_ratio, cy_ratio, w_ratio, h_ratio):
    W, H = img.size
    cw, ch = int(W * w_ratio), int(H * h_ratio)
    x0 = max(0, min(W - cw, int(W * cx_ratio - cw / 2)))
    y0 = max(0, min(H - ch, int(H * cy_ratio - ch / 2)))
    return img.crop((x0, y0, x0 + cw, y0 + ch))

def make_grid(panels, cols, cell_w, cell_h, out_path, title):
    pad = 16
    hdr = 44
    lbl = 30
    rows = (len(panels) + cols - 1) // cols
    W = cols * (cell_w + pad) + pad
    H = hdr + rows * (cell_h + lbl + pad) + pad
    canvas = Image.new("RGB", (W, H), (17, 14, 27))
    draw = ImageDraw.Draw(canvas)
    draw.text((pad, 14), title, fill=(235, 229, 245))
    for i, (label, img) in enumerate(panels):
        r, c = divmod(i, cols)
        x0 = pad + c * (cell_w + pad)
        y0 = hdr + pad + r * (cell_h + lbl + pad)
        draw.rectangle([x0, y0, x0 + cell_w, y0 + lbl + cell_h], outline=(68, 58, 98), width=2)
        draw.text((x0 + 10, y0 + 8), label, fill=(216, 206, 240))
        im = img.copy()
        im.thumbnail((cell_w - 4, cell_h - 4), Image.Resampling.LANCZOS)
        ox = x0 + (cell_w - im.width) // 2
        oy = y0 + lbl + (cell_h - im.height) // 2
        canvas.paste(im, (ox, oy))
    canvas.save(out_path)

def load(k):
    return Image.open(os.path.join(raw_dir, k + ".png")).convert("RGB")

# 1. 默认半身 + 200% 面部特写 + 全身
p1 = [
    ("Default Bust (Rest)", crop_center(load("01_bust"), 0.50, 0.50, 0.56, 0.96)),
    ("200% Face Closeup (Rest)", crop_center(load("01_bust_closeup"), 0.50, 0.44, 0.42, 0.72)),
    ("Full Body (Rest)", crop_center(load("01_full"), 0.50, 0.50, 0.48, 0.98)),
]
make_grid(p1, 3, 560, 740, os.path.join(out_dir, "01-rest-bust-and-full.png"), "01 - KuonShin v2 Rest: Bust / 200% Face Closeup / Full Body")

# 2. 日常鼠标 6 方向 200% 面部特写
p2 = []
for key, name in [
    ("02_gaze_left", "Mouse Left"),
    ("02_gaze_right", "Mouse Right"),
    ("02_gaze_up", "Mouse Up"),
    ("02_gaze_down", "Mouse Down"),
    ("02_gaze_ul", "Mouse Up-Left"),
    ("02_gaze_dr", "Mouse Down-Right"),
]:
    g = gaze.get(key, {})
    lbl = f"{name} | ax={g.get('ax')} ay={g.get('ay')} ex={g.get('ex')} ey={g.get('ey')}"
    p2.append((lbl, crop_center(load(key), 0.50, 0.44, 0.40, 0.68)))
make_grid(p2, 3, 560, 560, os.path.join(out_dir, "02-everyday-mouse-gaze.png"), "02 - Everyday Pointer Gaze (6 Directions, 200% Face Closeup)")

# 3. 眨眼 & 闭眼 5 联
p3 = [
    ("eyeOpen = 1.0", crop_center(load("03_open_100"), 0.50, 0.42, 0.34, 0.50)),
    ("eyeOpen = 0.5", crop_center(load("03_open_050"), 0.50, 0.42, 0.34, 0.50)),
    ("eyeOpen = 0.2", crop_center(load("03_open_020"), 0.50, 0.42, 0.34, 0.50)),
    ("eyeOpen = 0.0 (Closed)", crop_center(load("03_open_000"), 0.50, 0.42, 0.34, 0.50)),
    ("eyeOpen = 0.0 + eyeSmile = 1.0", crop_center(load("03_smile_closed"), 0.50, 0.42, 0.34, 0.50)),
]
make_grid(p3, 5, 420, 420, os.path.join(out_dir, "03-blink-and-closed.png"), "03 - 7-Layer Jelly Eye Cross-Fade (1.0 / 0.5 / 0.2 / 0.0 / Smile Closed)")

# 4. 5 层 AIUEO 口型与嘟嘴
p4 = [
    ("Closed Neutral (open=0, form=0)", crop_center(load("04_mouth_closed"), 0.50, 0.46, 0.30, 0.44)),
    ("Closed Smile (open=0, form=+0.85)", crop_center(load("04_mouth_smile"), 0.50, 0.46, 0.30, 0.44)),
    ("Open A (open=0.88, form=+0.35)", crop_center(load("04_mouth_a"), 0.50, 0.46, 0.30, 0.44)),
    ("Open I/E (open=0.52, form=+0.85)", crop_center(load("04_mouth_ie"), 0.50, 0.46, 0.30, 0.44)),
    ("Pout O/U (open=0.48, form=-0.78)", crop_center(load("04_mouth_pout"), 0.50, 0.46, 0.30, 0.44)),
]
make_grid(p4, 5, 420, 420, os.path.join(out_dir, "04-mouth-aiueo-and-pout.png"), "04 - 5-Layer AIUEO Mouth & Pout (200% Closeup)")

# 5. 戴镜极限 5 联
p5 = [
    ("Glasses Rest", crop_center(load("05_glass_rest"), 0.50, 0.44, 0.40, 0.64)),
    ("Glasses Yaw -30", crop_center(load("05_glass_left"), 0.50, 0.44, 0.40, 0.64)),
    ("Glasses Yaw +30", crop_center(load("05_glass_right"), 0.50, 0.44, 0.40, 0.64)),
    ("Glasses Pitch +25 (Up)", crop_center(load("05_glass_up"), 0.50, 0.44, 0.40, 0.64)),
    ("Glasses Pitch -25 (Down)", crop_center(load("05_glass_down"), 0.50, 0.44, 0.40, 0.64)),
]
make_grid(p5, 5, 420, 500, os.path.join(out_dir, "05-glasses-extremes.png"), "05 - Glasses Extreme Pose Alignment (Rest / Yaw +-30 / Pitch +-25)")

# 6. 5 组表情预设
p6 = [
    ("calm_truth", crop_center(load("06_expr_calm_truth"), 0.50, 0.44, 0.40, 0.66)),
    ("curious", crop_center(load("06_expr_curious"), 0.50, 0.44, 0.40, 0.66)),
    ("focused", crop_center(load("06_expr_focused"), 0.50, 0.44, 0.40, 0.66)),
    ("startled", crop_center(load("06_expr_startled"), 0.50, 0.44, 0.40, 0.66)),
    ("sleepy", crop_center(load("06_expr_sleepy"), 0.50, 0.44, 0.40, 0.66)),
]
make_grid(p6, 5, 420, 520, os.path.join(out_dir, "06-expressions-5.png"), "06 - Frozen 5 Expression Presets (200% Face Closeup)")
print("COMPOSED_OK")
`;

async function main() {
	fs.mkdirSync(RAW_DIR, { recursive: true });
	const server = startPreview();
	try {
		await waitForServer(BASE_URL);
		const script = `const __PROOF_CFG__ = ${JSON.stringify({ baseUrl: BASE_URL, rawDir: RAW_DIR })};\n${EGO_SCRIPT}`;
		const proc = spawnSync('ego-browser', ['nodejs'], {
			cwd: REPO_ROOT,
			input: script,
			encoding: 'utf8',
			timeout: 120000,
			maxBuffer: 20 * 1024 * 1024,
		});
		const combined = `${proc.stdout || ''}\n${proc.stderr || ''}`;
		if (proc.status !== 0) {
			throw new Error(`ego-browser capture failed (exit=${proc.status}):\n${combined}`);
		}
		const line = combined.split(/\r?\n/).reverse().find((l) => l.startsWith('@@RESULT '));
		if (!line) throw new Error(`Missing @@RESULT line:\n${combined}`);
		const result = JSON.parse(line.slice('@@RESULT '.length));

		const py = spawnSync('python3', ['-c', COMPOSE_PY, RAW_DIR, OUT_DIR, JSON.stringify(result.gazeReadouts)], {
			cwd: REPO_ROOT,
			encoding: 'utf8',
		});
		if (py.status !== 0) {
			throw new Error(`Compose failed:\n${py.stdout}\n${py.stderr}`);
		}
		console.log(
			JSON.stringify(
				{
					vramMB: Number((result.stats.textureBytes / 1048576).toFixed(2)),
					glObjectCount: result.stats.glObjectCount,
					gazeReadouts: result.gazeReadouts,
					outDir: OUT_DIR,
				},
				null,
				2,
			),
		);
	} finally {
		await stopPreview(server);
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
