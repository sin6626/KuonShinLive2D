import type { CameraTransform2D } from './camera.ts';
import {
	createRigMeshTemplates,
	type EvaluatedPartMesh,
	type EvaluatedRigFrame,
	type RigMeshTemplates,
} from './deformer.ts';
import { validateRigManifest } from './rig-validator.ts';
import type { RigManifest } from './types.ts';

const VERTEX_SHADER_SRC = `#version 300 es
in vec2 aPos;
in vec2 aUv;
uniform vec4 uCameraTransform;
out vec2 vUv;
void main() {
	vUv = aUv;
	gl_Position = vec4(
		aPos.x * uCameraTransform.x + uCameraTransform.y,
		aPos.y * uCameraTransform.z + uCameraTransform.w,
		0.0,
		1.0
	);
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform float uOpacity;
uniform int uRenderMode;
out vec4 outColor;
void main() {
	vec4 texel = texture(uTex, vUv);
	if (uRenderMode == 1) {
		if (texel.a < 0.05) discard;
		outColor = texel * uOpacity;
		return;
	}
	if (uRenderMode == 2) {
		if (texel.a < 0.5) discard;
		outColor = vec4(1.0, 0.0, 1.0, 1.0);
		return;
	}
	if (uRenderMode == 3) {
		if (texel.a < 0.05) discard;
		outColor = vec4(1.0, 1.0, 1.0, 1.0);
		return;
	}
	outColor = texel * uOpacity;
}
`;

const EYE_OPEN_SKIP_THRESHOLD = 0.01;
const STENCIL_REF_BY_MASK_ID: Readonly<Record<string, number>> = {
	eye_left_sclera: 1,
	eye_right_sclera: 2,
};

export interface EyeOpenLevels {
	readonly left: number;
	readonly right: number;
}

export interface IrisMaskSampleResult {
	readonly magentaInside: number;
	readonly magentaOutside: number;
	readonly width: number;
	readonly height: number;
}

export interface LoadedRigAssets {
	readonly manifest: RigManifest;
	readonly templates: RigMeshTemplates;
}

interface PartGpuResources {
	readonly vao: WebGLVertexArrayObject;
	readonly posBuffer: WebGLBuffer;
	readonly uvBuffer: WebGLBuffer;
	readonly idxBuffer: WebGLBuffer;
	readonly indexCount: number;
	readonly texture: WebGLTexture;
	readonly textureBytes: number;
}

interface DecodedTextureSource {
	readonly blob: Blob;
	readonly width: number;
	readonly height: number;
}

function computeMipmappedRgbaBytes(width: number, height: number): number {
	let w = Math.max(1, width);
	let h = Math.max(1, height);
	let total = 0;
	while (true) {
		total += w * h * 4;
		if (w === 1 && h === 1) break;
		w = Math.max(1, w >> 1);
		h = Math.max(1, h >> 1);
	}
	return total;
}

function resolveTextureUrl(texturePath: string): string {
	if (texturePath.startsWith('/') || texturePath.startsWith('http://') || texturePath.startsWith('https://')) {
		return texturePath;
	}
	return `/${texturePath}`;
}

export class WebGL2RigRenderer {
	private canvas: HTMLCanvasElement | null = null;
	private gl: WebGL2RenderingContext | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private contextLost = false;
	private destroyed = false;

	private cssWidth = 1;
	private cssHeight = 1;
	private dpr = 1;

	private program: WebGLProgram | null = null;
	private uCameraLoc: WebGLUniformLocation | null = null;
	private uTexLoc: WebGLUniformLocation | null = null;
	private uOpacityLoc: WebGLUniformLocation | null = null;
	private uRenderModeLoc: WebGLUniformLocation | null = null;

	private readonly glObjects = new Set<object>();
	private readonly partGpu = new Map<string, PartGpuResources>();
	private readonly textureSources = new Map<string, DecodedTextureSource>();

	private scleraFbo: WebGLFramebuffer | null = null;
	private scleraTex: WebGLTexture | null = null;
	private scleraFboWidth = 0;
	private scleraFboHeight = 0;

	private manifest: RigManifest | null = null;
	private templates: RigMeshTemplates | null = null;
	private textureBytes = 0;

	private frameTimestamps: number[] = [];
	private currentFps = 0;
	private onContextRestoredCb: (() => void) | null = null;

	private readonly handleContextLost = (event: Event): void => {
		event.preventDefault();
		this.contextLost = true;
		this.clearGpuTracking();
	};

	private readonly handleContextRestored = (): void => {
		this.contextLost = false;
		if (this.destroyed || !this.gl) return;
		void this.rebuildGpuResources().then(() => {
			if (!this.destroyed) {
				this.onContextRestoredCb?.();
			}
		});
	};

	attach(canvas: HTMLCanvasElement): boolean {
		this.canvas = canvas;
		canvas.style.touchAction = 'none';

		const gl = canvas.getContext('webgl2', {
			alpha: true,
			premultipliedAlpha: true,
			stencil: true,
			antialias: true,
		});
		if (!gl) {
			return false;
		}
		this.gl = gl;
		this.contextLost = false;

		canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
		canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);

		this.syncCanvasSize();
		if (typeof ResizeObserver !== 'undefined') {
			this.resizeObserver = new ResizeObserver(() => {
				this.syncCanvasSize();
			});
			this.resizeObserver.observe(canvas);
		}

		this.initProgram();
		return true;
	}

	setOnContextRestored(callback: (() => void) | null): void {
		this.onContextRestoredCb = callback;
	}

	getViewportCssSize(): { readonly width: number; readonly height: number } {
		return { width: this.cssWidth, height: this.cssHeight };
	}

	getTextureBytes(): number {
		return this.textureBytes;
	}

	getGlObjectCount(): number {
		return this.glObjects.size;
	}

	getFps(): number {
		return this.currentFps;
	}

	isContextLost(): boolean {
		return this.contextLost;
	}

	recordFrameTimestamp(nowMs: number): void {
		this.frameTimestamps.push(nowMs);
		const cutoff = nowMs - 1000;
		while (this.frameTimestamps.length > 0 && (this.frameTimestamps[0] ?? 0) < cutoff) {
			this.frameTimestamps.shift();
		}
		if (this.frameTimestamps.length >= 2) {
			const spanMs = nowMs - (this.frameTimestamps[0] ?? nowMs);
			if (spanMs > 0) {
				this.currentFps = Math.round(((this.frameTimestamps.length - 1) * 1000) / spanMs);
			}
		}
	}

	syncCanvasSize(): void {
		const canvas = this.canvas;
		if (!canvas) return;
		const rect = canvas.getBoundingClientRect();
		const width = Math.max(1, Math.round(rect.width || canvas.clientWidth || canvas.width || 1));
		const height = Math.max(1, Math.round(rect.height || canvas.clientHeight || canvas.height || 1));
		const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);

		this.cssWidth = width;
		this.cssHeight = height;
		this.dpr = dpr;

		const targetW = Math.max(1, Math.round(width * dpr));
		const targetH = Math.max(1, Math.round(height * dpr));
		if (canvas.width !== targetW || canvas.height !== targetH) {
			canvas.width = targetW;
			canvas.height = targetH;
		}
	}

	async loadAssets(rigUrl: string): Promise<LoadedRigAssets> {
		const rigResponse = await fetch(rigUrl);
		if (!rigResponse.ok) {
			throw new Error(`Failed to fetch rig manifest (${rigResponse.status}): ${rigUrl}`);
		}
		let rawJson: unknown;
		try {
			rawJson = await rigResponse.json();
		} catch (err) {
			throw new Error(`Invalid JSON in rig manifest ${rigUrl}: ${String(err)}`);
		}

		const validation = validateRigManifest(rawJson);
		if (!validation.ok) {
			throw new Error(`RigManifest validation failed: ${validation.errors.join('; ')}`);
		}

		const manifest = validation.manifest;
		const templates = createRigMeshTemplates(manifest);
		const decodedSources = new Map<string, DecodedTextureSource>();
		const bitmaps = new Map<string, ImageBitmap>();

		try {
			await Promise.all(
				manifest.parts.map(async (part) => {
					const texUrl = resolveTextureUrl(part.texture);
					const res = await fetch(texUrl);
					if (!res.ok) {
						throw new Error(`Failed to fetch part texture "${part.id}" (${res.status}): ${texUrl}`);
					}
					const blob = await res.blob();
					const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'premultiply' });
					decodedSources.set(part.id, { blob, width: bitmap.width, height: bitmap.height });
					bitmaps.set(part.id, bitmap);
				}),
			);

			if (this.destroyed) {
				return { manifest, templates };
			}

			this.manifest = manifest;
			this.templates = templates;
			this.textureSources.clear();
			for (const [id, src] of decodedSources) {
				this.textureSources.set(id, src);
			}

			this.uploadAllParts(templates, bitmaps);
			return { manifest, templates };
		} finally {
			for (const bitmap of bitmaps.values()) {
				bitmap.close();
			}
		}
	}

	private track<T extends object>(obj: T | null, label: string): T {
		if (!obj) {
			throw new Error(`WebGL2 failed to allocate ${label}`);
		}
		this.glObjects.add(obj);
		return obj;
	}

	private initProgram(): void {
		const gl = this.gl;
		if (!gl || this.contextLost) return;

		const vs = this.track(gl.createShader(gl.VERTEX_SHADER), 'vertex shader');
		gl.shaderSource(vs, VERTEX_SHADER_SRC);
		gl.compileShader(vs);
		if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
			const log = gl.getShaderInfoLog(vs) ?? 'unknown vertex shader error';
			gl.deleteShader(vs);
			this.glObjects.delete(vs);
			throw new Error(`Vertex shader compile error: ${log}`);
		}

		const fs = this.track(gl.createShader(gl.FRAGMENT_SHADER), 'fragment shader');
		gl.shaderSource(fs, FRAGMENT_SHADER_SRC);
		gl.compileShader(fs);
		if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
			const log = gl.getShaderInfoLog(fs) ?? 'unknown fragment shader error';
			gl.deleteShader(vs);
			gl.deleteShader(fs);
			this.glObjects.delete(vs);
			this.glObjects.delete(fs);
			throw new Error(`Fragment shader compile error: ${log}`);
		}

		const program = this.track(gl.createProgram(), 'shader program');
		gl.attachShader(program, vs);
		gl.attachShader(program, fs);
		gl.bindAttribLocation(program, 0, 'aPos');
		gl.bindAttribLocation(program, 1, 'aUv');
		gl.linkProgram(program);

		gl.detachShader(program, vs);
		gl.detachShader(program, fs);
		gl.deleteShader(vs);
		gl.deleteShader(fs);
		this.glObjects.delete(vs);
		this.glObjects.delete(fs);

		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
			const log = gl.getProgramInfoLog(program) ?? 'unknown program link error';
			gl.deleteProgram(program);
			this.glObjects.delete(program);
			throw new Error(`Program link error: ${log}`);
		}

		this.program = program;
		this.uCameraLoc = gl.getUniformLocation(program, 'uCameraTransform');
		this.uTexLoc = gl.getUniformLocation(program, 'uTex');
		this.uOpacityLoc = gl.getUniformLocation(program, 'uOpacity');
		this.uRenderModeLoc = gl.getUniformLocation(program, 'uRenderMode');
	}

	private uploadAllParts(
		templates: RigMeshTemplates,
		bitmaps: ReadonlyMap<string, ImageBitmap>,
	): void {
		const gl = this.gl;
		if (!gl || this.contextLost) return;

		this.disposePartResources();
		let totalBytes = 0;

		for (const tpl of templates.orderedParts) {
			const bitmap = bitmaps.get(tpl.part.id);
			if (!bitmap) continue;

			const vao = this.track(gl.createVertexArray(), `VAO(${tpl.part.id})`);
			gl.bindVertexArray(vao);

			const posBuffer = this.track(gl.createBuffer(), `posVBO(${tpl.part.id})`);
			gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
			gl.bufferData(gl.ARRAY_BUFFER, tpl.restPositions, gl.DYNAMIC_DRAW);
			gl.enableVertexAttribArray(0);
			gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

			const uvBuffer = this.track(gl.createBuffer(), `uvVBO(${tpl.part.id})`);
			gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
			gl.bufferData(gl.ARRAY_BUFFER, tpl.uvs, gl.STATIC_DRAW);
			gl.enableVertexAttribArray(1);
			gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);

			const idxBuffer = this.track(gl.createBuffer(), `IBO(${tpl.part.id})`);
			gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuffer);
			gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, tpl.indices, gl.STATIC_DRAW);

			gl.bindVertexArray(null);

			const texture = this.track(gl.createTexture(), `texture(${tpl.part.id})`);
			gl.bindTexture(gl.TEXTURE_2D, texture);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
			gl.generateMipmap(gl.TEXTURE_2D);
			gl.bindTexture(gl.TEXTURE_2D, null);

			const bytes = computeMipmappedRgbaBytes(bitmap.width, bitmap.height);
			totalBytes += bytes;
			this.partGpu.set(tpl.part.id, {
				vao,
				posBuffer,
				uvBuffer,
				idxBuffer,
				indexCount: tpl.indices.length,
				texture,
				textureBytes: bytes,
			});
		}

		this.textureBytes = totalBytes;
	}

	private async rebuildGpuResources(): Promise<void> {
		if (!this.gl || this.contextLost || !this.templates) return;
		this.initProgram();

		const bitmaps = new Map<string, ImageBitmap>();
		try {
			await Promise.all(
				Array.from(this.textureSources.entries()).map(async ([id, src]) => {
					const bmp = await createImageBitmap(src.blob, { premultiplyAlpha: 'premultiply' });
					bitmaps.set(id, bmp);
				}),
			);
			if (!this.destroyed && !this.contextLost && this.templates) {
				this.uploadAllParts(this.templates, bitmaps);
			}
		} finally {
			for (const bmp of bitmaps.values()) {
				bmp.close();
			}
		}
	}

	private ensureScleraFbo(width: number, height: number): boolean {
		const gl = this.gl;
		if (!gl || this.contextLost) return false;
		if (
			this.scleraFbo &&
			this.scleraTex &&
			this.scleraFboWidth === width &&
			this.scleraFboHeight === height
		) {
			return true;
		}
		this.disposeScleraFbo();

		const tex = this.track(gl.createTexture(), 'scleraFboTex');
		gl.bindTexture(gl.TEXTURE_2D, tex);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		gl.bindTexture(gl.TEXTURE_2D, null);

		const fbo = this.track(gl.createFramebuffer(), 'scleraFbo');
		gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
		const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);

		if (status !== gl.FRAMEBUFFER_COMPLETE) {
			gl.deleteFramebuffer(fbo);
			gl.deleteTexture(tex);
			this.glObjects.delete(fbo);
			this.glObjects.delete(tex);
			return false;
		}

		this.scleraFbo = fbo;
		this.scleraTex = tex;
		this.scleraFboWidth = width;
		this.scleraFboHeight = height;
		return true;
	}

	private drawPartMesh(
		mesh: EvaluatedPartMesh,
		gpu: PartGpuResources,
		renderMode: number,
	): void {
		const gl = this.gl;
		if (!gl) return;
		gl.bindVertexArray(gpu.vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, gpu.posBuffer);
		gl.bufferSubData(gl.ARRAY_BUFFER, 0, mesh.positions);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, gpu.texture);
		gl.uniform1f(this.uOpacityLoc, mesh.opacity);
		gl.uniform1i(this.uRenderModeLoc, renderMode);
		gl.drawElements(gl.TRIANGLES, gpu.indexCount, gl.UNSIGNED_SHORT, 0);
	}

	private isEyeClosedForPart(partId: string, eyeOpen: EyeOpenLevels): boolean {
		if (partId === 'eye_left_sclera' || partId === 'eye_left_iris') {
			return eyeOpen.left <= EYE_OPEN_SKIP_THRESHOLD;
		}
		if (partId === 'eye_right_sclera' || partId === 'eye_right_iris') {
			return eyeOpen.right <= EYE_OPEN_SKIP_THRESHOLD;
		}
		return false;
	}

	renderFrame(
		frame: EvaluatedRigFrame,
		cameraTransform: CameraTransform2D,
		eyeOpen: EyeOpenLevels,
		debugIrisMask: boolean,
	): void {
		const gl = this.gl;
		if (!gl || this.contextLost || this.destroyed || !this.program) return;

		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
		gl.disable(gl.DEPTH_TEST);
		gl.disable(gl.CULL_FACE);
		gl.enable(gl.BLEND);
		gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

		gl.stencilMask(0xff);
		gl.clearColor(0, 0, 0, 0);
		gl.clearStencil(0);
		gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
		gl.stencilMask(0x00);
		gl.disable(gl.STENCIL_TEST);

		gl.useProgram(this.program);
		gl.uniform4f(
			this.uCameraLoc,
			cameraTransform.scaleX,
			cameraTransform.offsetX,
			cameraTransform.scaleY,
			cameraTransform.offsetY,
		);
		gl.uniform1i(this.uTexLoc, 0);

		for (const mesh of frame.parts) {
			if (!mesh.visible) continue;
			const pid = mesh.part.id;
			const gpu = this.partGpu.get(pid);
			if (!gpu) continue;

			const maskWriteRef = STENCIL_REF_BY_MASK_ID[pid];
			if (maskWriteRef !== undefined) {
				if (this.isEyeClosedForPart(pid, eyeOpen)) {
					continue;
				}
				gl.enable(gl.STENCIL_TEST);
				gl.stencilMask(0xff);
				gl.stencilFunc(gl.ALWAYS, maskWriteRef, 0xff);
				gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
				this.drawPartMesh(mesh, gpu, 1);
				gl.stencilMask(0x00);
				gl.disable(gl.STENCIL_TEST);
				continue;
			}

			const clipMaskBy = mesh.part.clipMaskBy;
			if (clipMaskBy !== undefined) {
				if (this.isEyeClosedForPart(pid, eyeOpen)) {
					continue;
				}
				const maskReadRef = STENCIL_REF_BY_MASK_ID[clipMaskBy];
				if (maskReadRef !== undefined) {
					gl.enable(gl.STENCIL_TEST);
					gl.stencilMask(0x00);
					gl.stencilFunc(gl.EQUAL, maskReadRef, 0xff);
					gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
				}
				if (debugIrisMask) {
					gl.disable(gl.BLEND);
					this.drawPartMesh(mesh, gpu, 2);
					gl.enable(gl.BLEND);
				} else {
					this.drawPartMesh(mesh, gpu, 0);
				}
				gl.disable(gl.STENCIL_TEST);
				continue;
			}

			this.drawPartMesh(mesh, gpu, 0);
		}

		gl.bindVertexArray(null);
		gl.bindTexture(gl.TEXTURE_2D, null);
	}

	sampleIrisMask(
		frame: EvaluatedRigFrame,
		cameraTransform: CameraTransform2D,
		eyeOpen: EyeOpenLevels,
	): IrisMaskSampleResult {
		const gl = this.gl;
		if (!gl || this.contextLost || this.destroyed || !this.program) {
			return { magentaInside: 0, magentaOutside: 0, width: 0, height: 0 };
		}

		const width = gl.drawingBufferWidth;
		const height = gl.drawingBufferHeight;
		if (width <= 0 || height <= 0 || !this.ensureScleraFbo(width, height)) {
			return { magentaInside: 0, magentaOutside: 0, width: 0, height: 0 };
		}

		gl.bindFramebuffer(gl.FRAMEBUFFER, this.scleraFbo);
		gl.viewport(0, 0, width, height);
		gl.disable(gl.STENCIL_TEST);
		gl.disable(gl.BLEND);
		gl.clearColor(0, 0, 0, 0);
		gl.clear(gl.COLOR_BUFFER_BIT);

		gl.useProgram(this.program);
		gl.uniform4f(
			this.uCameraLoc,
			cameraTransform.scaleX,
			cameraTransform.offsetX,
			cameraTransform.scaleY,
			cameraTransform.offsetY,
		);
		gl.uniform1i(this.uTexLoc, 0);

		for (const scleraId of ['eye_left_sclera', 'eye_right_sclera']) {
			if (this.isEyeClosedForPart(scleraId, eyeOpen)) continue;
			const mesh = frame.byId.get(scleraId);
			const gpu = this.partGpu.get(scleraId);
			if (!mesh || !mesh.visible || !gpu) continue;
			this.drawPartMesh(mesh, gpu, 3);
		}

		const scleraPixels = new Uint8Array(width * height * 4);
		gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, scleraPixels);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);

		this.renderFrame(frame, cameraTransform, eyeOpen, true);
		const framePixels = new Uint8Array(width * height * 4);
		gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, framePixels);

		let magentaInside = 0;
		let magentaOutside = 0;
		for (let i = 0; i < framePixels.length; i += 4) {
			const r = framePixels[i] ?? 0;
			const g = framePixels[i + 1] ?? 0;
			const b = framePixels[i + 2] ?? 0;
			if (r > 200 && g < 60 && b > 200) {
				const inside = (scleraPixels[i + 3] ?? 0) > 127;
				if (inside) {
					magentaInside += 1;
				} else {
					magentaOutside += 1;
				}
			}
		}

		return { magentaInside, magentaOutside, width, height };
	}

	private disposePartResources(): void {
		const gl = this.gl;
		for (const gpu of this.partGpu.values()) {
			if (gl && !this.contextLost) {
				gl.deleteVertexArray(gpu.vao);
				gl.deleteBuffer(gpu.posBuffer);
				gl.deleteBuffer(gpu.uvBuffer);
				gl.deleteBuffer(gpu.idxBuffer);
				gl.deleteTexture(gpu.texture);
			}
			this.glObjects.delete(gpu.vao);
			this.glObjects.delete(gpu.posBuffer);
			this.glObjects.delete(gpu.uvBuffer);
			this.glObjects.delete(gpu.idxBuffer);
			this.glObjects.delete(gpu.texture);
		}
		this.partGpu.clear();
		this.textureBytes = 0;
	}

	private disposeScleraFbo(): void {
		const gl = this.gl;
		if (this.scleraFbo) {
			if (gl && !this.contextLost) gl.deleteFramebuffer(this.scleraFbo);
			this.glObjects.delete(this.scleraFbo);
			this.scleraFbo = null;
		}
		if (this.scleraTex) {
			if (gl && !this.contextLost) gl.deleteTexture(this.scleraTex);
			this.glObjects.delete(this.scleraTex);
			this.scleraTex = null;
		}
		this.scleraFboWidth = 0;
		this.scleraFboHeight = 0;
	}

	private clearGpuTracking(): void {
		this.partGpu.clear();
		this.program = null;
		this.scleraFbo = null;
		this.scleraTex = null;
		this.scleraFboWidth = 0;
		this.scleraFboHeight = 0;
		this.textureBytes = 0;
		this.glObjects.clear();
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;

		this.resizeObserver?.disconnect();
		this.resizeObserver = null;

		if (this.canvas) {
			this.canvas.removeEventListener('webglcontextlost', this.handleContextLost, false);
			this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored, false);
		}

		this.disposePartResources();
		this.disposeScleraFbo();

		const gl = this.gl;
		if (this.program) {
			if (gl && !this.contextLost) gl.deleteProgram(this.program);
			this.glObjects.delete(this.program);
			this.program = null;
		}

		this.glObjects.clear();
		this.textureSources.clear();
		this.manifest = null;
		this.templates = null;
		this.frameTimestamps = [];
		this.currentFps = 0;
		this.onContextRestoredCb = null;

		if (gl && !this.contextLost) {
			gl.getExtension('WEBGL_lose_context')?.loseContext();
		}
		this.gl = null;
		this.canvas = null;
	}

	getManifest(): RigManifest | null {
		return this.manifest;
	}

	getDpr(): number {
		return this.dpr;
	}
}
