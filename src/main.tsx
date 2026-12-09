import { CameraController } from './engine/camera.ts';
import { createDefaultParams, evaluateRigMeshes } from './engine/deformer.ts';
import { WebGL2RigRenderer, type IrisMaskSampleResult } from './engine/renderer.ts';
import type { ModelParamId } from './engine/types.ts';

interface T03SmokeHandle {
	readonly ready: Promise<void>;
	readonly setDebugIrisMask: (enabled: boolean) => void;
	readonly setEyeOpen: (left: number, right: number) => void;
	readonly sampleIrisMask: () => IrisMaskSampleResult;
	readonly getStats: () => {
		readonly textureBytes: number;
		readonly glObjectCount: number;
		readonly cameraZoom: number;
		readonly dpr: number;
		readonly partCount: number;
	};
	readonly triggerContextLossAndRestore: () => Promise<{ readonly lost: boolean; readonly restored: boolean }>;
	readonly destroy: () => { readonly glObjectCount: number };
}

declare global {
	interface Window {
		__T03_SMOKE__?: T03SmokeHandle;
	}
}

const root = document.getElementById('root');
if (root) {
	document.documentElement.style.height = '100%';
	document.body.style.margin = '0';
	document.body.style.height = '100%';
	document.body.style.background = '#110e1b';
	root.style.width = '100%';
	root.style.height = '100%';
	root.style.background =
		'radial-gradient(ellipse 70% 60% at 92% -6%, rgba(246, 234, 208, 0.07), transparent 70%), #110e1b';

	const canvas = document.createElement('canvas');
	canvas.style.width = '100%';
	canvas.style.height = '100%';
	canvas.style.display = 'block';
	root.replaceChildren(canvas);

	const renderer = new WebGL2RigRenderer();
	const supported = renderer.attach(canvas);
	let camera: CameraController | null = null;
	let params: Record<ModelParamId, number> = createDefaultParams();
	let debugIrisMask = false;
	let loadedTemplates: Awaited<ReturnType<WebGL2RigRenderer['loadAssets']>>['templates'] | null = null;

	const renderOnce = (): void => {
		if (!loadedTemplates || !camera) return;
		renderer.syncCanvasSize();
		const { width, height } = renderer.getViewportCssSize();
		camera.step(performance.now());
		const xform = camera.computeTransform(width, height);
		const frame = evaluateRigMeshes(loadedTemplates, params, {});
		renderer.renderFrame(
			frame,
			xform,
			{ left: params.ParamEyeLOpen, right: params.ParamEyeROpen },
			debugIrisMask,
		);
		camera.markFirstFrameRendered();
	};

	renderer.setOnContextRestored(() => {
		renderOnce();
	});

	const ready = supported
		? renderer.loadAssets('/assets/rig/shin.rig.json').then((loaded) => {
				loadedTemplates = loaded.templates;
				camera = new CameraController(loaded.manifest.cameras);
				renderOnce();
			})
		: Promise.reject(new Error('unsupported_webgl2'));

	window.__T03_SMOKE__ = {
		ready,
		setDebugIrisMask(enabled: boolean) {
			debugIrisMask = enabled;
			renderOnce();
		},
		setEyeOpen(left: number, right: number) {
			params = { ...params, ParamEyeLOpen: left, ParamEyeROpen: right };
			renderOnce();
		},
		sampleIrisMask() {
			if (!loadedTemplates || !camera) {
				return { magentaInside: 0, magentaOutside: 0, width: 0, height: 0 };
			}
			renderer.syncCanvasSize();
			const { width, height } = renderer.getViewportCssSize();
			const xform = camera.computeTransform(width, height);
			const frame = evaluateRigMeshes(loadedTemplates, params, {});
			const result = renderer.sampleIrisMask(frame, xform, {
				left: params.ParamEyeLOpen,
				right: params.ParamEyeROpen,
			});
			renderOnce();
			return result;
		},
		getStats() {
			return {
				textureBytes: renderer.getTextureBytes(),
				glObjectCount: renderer.getGlObjectCount(),
				cameraZoom: camera?.getZoom() ?? 1,
				dpr: renderer.getDpr(),
				partCount: loadedTemplates?.orderedParts.length ?? 0,
			};
		},
		async triggerContextLossAndRestore() {
			const gl = canvas.getContext('webgl2');
			const ext = gl?.getExtension('WEBGL_lose_context');
			if (!ext) return { lost: false, restored: false };
			let lost = false;
			let restored = false;
			const onLost = (): void => {
				lost = true;
			};
			const restoredPromise = new Promise<void>((resolve) => {
				renderer.setOnContextRestored(() => {
					restored = true;
					renderOnce();
					resolve();
				});
			});
			canvas.addEventListener('webglcontextlost', onLost, { once: true });
			ext.loseContext();
			await new Promise((r) => setTimeout(r, 80));
			ext.restoreContext();
			await restoredPromise;
			return { lost, restored };
		},
		destroy() {
			renderer.destroy();
			return { glObjectCount: renderer.getGlObjectCount() };
		},
	};
}
