import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const PART_URL_RE = /^\/assets\/parts-v2\/([A-Za-z0-9_]+\.png)$/;
const RIG_URL_RE = /^\/assets\/rig\/(shin\.rig\.json)$/;
const WASM_URL_RE = /^\/mediapipe\/wasm\/([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)$/;
const PART_FILE_RE = /^[A-Za-z0-9_]+\.png$/;

function getWasmContentType(filename: string): string {
	if (filename.endsWith('.wasm')) return 'application/wasm';
	if (filename.endsWith('.js') || filename.endsWith('.mjs')) {
		return 'text/javascript; charset=utf-8';
	}
	return 'application/octet-stream';
}

function resolveInside(baseDir: string, filename: string): string | null {
	const resolvedBase = path.resolve(baseDir);
	const resolvedTarget = path.resolve(resolvedBase, filename);
	if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
		return null;
	}
	return resolvedTarget;
}

function serveFile(
	req: IncomingMessage,
	res: ServerResponse,
	filePath: string,
	contentType: string,
): boolean {
	if (req.method !== 'GET' && req.method !== 'HEAD') return false;
	if (!fs.existsSync(filePath)) return false;
	const stat = fs.statSync(filePath);
	if (!stat.isFile()) return false;
	res.statusCode = 200;
	res.setHeader('Content-Type', contentType);
	res.setHeader('Content-Length', String(stat.size));
	res.setHeader('Cache-Control', 'no-cache');
	if (req.method === 'HEAD') {
		res.end();
		return true;
	}
	fs.createReadStream(filePath).pipe(res);
	return true;
}

function copyDirFiles(
	srcDir: string,
	destDir: string,
	filter?: (name: string) => boolean,
): void {
	if (!fs.existsSync(srcDir)) {
		throw new Error(`Required static asset directory missing: ${srcDir}`);
	}
	fs.mkdirSync(destDir, { recursive: true });
	for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
		if (!entry.isFile()) continue;
		if (filter && !filter(entry.name)) continue;
		fs.copyFileSync(
			path.join(srcDir, entry.name),
			path.join(destDir, entry.name),
		);
	}
}

function kuonShinStaticAssetsPlugin(): Plugin {
	let rootDir = process.cwd();
	let outDir = 'dist';

	return {
		name: 'kuon-shin-static-assets',
		configResolved(config) {
			rootDir = config.root;
			outDir = config.build.outDir;
		},
		configureServer(server) {
			const partsDir = path.join(rootDir, 'assets/parts-v2');
			const rigDir = path.join(rootDir, 'assets/rig');
			const wasmDir = path.join(
				rootDir,
				'node_modules/@mediapipe/tasks-vision/wasm',
			);

			server.middlewares.use(
				(req: IncomingMessage, res: ServerResponse, next: () => void) => {
					const pathname = (req.url ?? '').split('?', 1)[0] ?? '';

					const partMatch = PART_URL_RE.exec(pathname);
					if (partMatch?.[1]) {
						const file = resolveInside(partsDir, partMatch[1]);
						if (file && serveFile(req, res, file, 'image/png')) return;
					}

					const rigMatch = RIG_URL_RE.exec(pathname);
					if (rigMatch?.[1]) {
						const file = resolveInside(rigDir, rigMatch[1]);
						if (
							file &&
							serveFile(req, res, file, 'application/json; charset=utf-8')
						) {
							return;
						}
					}

					const wasmMatch = WASM_URL_RE.exec(pathname);
					if (wasmMatch?.[1]) {
						const file = resolveInside(wasmDir, wasmMatch[1]);
						if (file && serveFile(req, res, file, getWasmContentType(wasmMatch[1]))) {
							return;
						}
					}

					next();
				},
			);
		},
		closeBundle() {
			const absOut = path.resolve(rootDir, outDir);
			copyDirFiles(
				path.join(rootDir, 'assets/parts-v2'),
				path.join(absOut, 'assets/parts-v2'),
				(name) => PART_FILE_RE.test(name),
			);

			const rigSrc = path.join(rootDir, 'assets/rig/shin.rig.json');
			const rigDestDir = path.join(absOut, 'assets/rig');
			fs.mkdirSync(rigDestDir, { recursive: true });
			fs.copyFileSync(rigSrc, path.join(rigDestDir, 'shin.rig.json'));

			copyDirFiles(
				path.join(rootDir, 'node_modules/@mediapipe/tasks-vision/wasm'),
				path.join(absOut, 'mediapipe/wasm'),
			);
		},
	};
}

const MEDIAPIPE_BUNDLE_RE = /@mediapipe\/tasks-vision\/vision_bundle\.mjs(?:\?.*)?$/;
const MEDIAPIPE_TELEMETRY_URL = 'https://odml.pa.googleapis.com/v1/log';

function stripMediaPipeTelemetryClass(code: string): string {
	const urlIdx = code.indexOf(MEDIAPIPE_TELEMETRY_URL);
	if (urlIdx < 0) {
		throw new Error(
			'MediaPipe telemetry URL not found in vision_bundle.mjs; refusing to emit unverified bundle',
		);
	}
	const classStart = code.lastIndexOf('=class{constructor(', urlIdx);
	if (classStart < 0) {
		throw new Error(
			'MediaPipe telemetry class start not found; refusing to emit unpatched vision_bundle.mjs',
		);
	}
	const openBraceIdx = classStart + '=class'.length;
	let depth = 0;
	let quote: string | null = null;
	let classEnd = -1;

	for (let i = openBraceIdx; i < code.length; i += 1) {
		const ch = code[i]!;
		if (quote !== null) {
			if (ch === '\\') {
				i += 1;
			} else if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'" || ch === '`') {
			quote = ch;
			continue;
		}
		if (ch === '{') {
			depth += 1;
		} else if (ch === '}') {
			depth -= 1;
			if (depth === 0) {
				classEnd = i + 1;
				break;
			}
		}
	}

	if (classEnd <= urlIdx) {
		throw new Error(
			'MediaPipe telemetry class end not balanced; refusing to emit unpatched vision_bundle.mjs',
		);
	}
	const targetSlice = code.slice(classStart, classEnd);
	if (!targetSlice.includes('close(){') || !targetSlice.includes('flush(')) {
		throw new Error(
			'MediaPipe telemetry class shape mismatch; refusing to emit unpatched vision_bundle.mjs',
		);
	}
	const patched =
		code.slice(0, classStart) +
		'=class{constructor(){this.i=[];this.error=true}close(){this.i=[]}flush(t){this.i=[];t?.()}}' +
		code.slice(classEnd);

	if (patched.includes('odml.pa.googleapis.com')) {
		throw new Error(
			'MediaPipe telemetry URL still present after transform; refusing to emit vision_bundle.mjs',
		);
	}
	return patched;
}

function disableMediaPipeTelemetryPlugin(): Plugin {
	return {
		name: 'kuon-shin-disable-mediapipe-telemetry',
		enforce: 'pre',
		transform(code, id) {
			const normalizedId = id.replaceAll('\\', '/');
			if (!MEDIAPIPE_BUNDLE_RE.test(normalizedId)) {
				return null;
			}
			return { code: stripMediaPipeTelemetryClass(code), map: null };
		},
	};
}

export default defineConfig({
	optimizeDeps: {
		exclude: ['@mediapipe/tasks-vision'],
	},
	plugins: [
		react(),
		tailwindcss(),
		kuonShinStaticAssetsPlugin(),
		disableMediaPipeTelemetryPlugin(),
	],
});
