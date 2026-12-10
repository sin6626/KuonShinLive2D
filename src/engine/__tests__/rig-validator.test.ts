import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validateRigManifest } from '../rig-validator.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const RIG_PATH = path.join(REPO_ROOT, 'assets/rig/shin.rig.json');

function loadRealRigRaw(): Record<string, unknown> {
	return JSON.parse(fs.readFileSync(RIG_PATH, 'utf-8')) as Record<string, unknown>;
}

describe('validateRigManifest', () => {
	it('accepts the real v2 42-part assets/rig/shin.rig.json without errors', () => {
		const raw = loadRealRigRaw();
		const result = validateRigManifest(raw);
		expect(result.ok).toBe(true);
		if (!result.ok) return;

		expect(result.manifest.meta.id).toBe('kuon-shin-v2');
		expect(result.manifest.meta.version).toBe(2);
		expect(result.manifest.parts).toHaveLength(42);
		expect(result.manifest.physicsChains).toHaveLength(11);
		expect(result.manifest.hitAreas).toHaveLength(3);
		expect(result.manifest.expressions).toHaveLength(5);

		const leftIris = result.manifest.parts.find((p) => p.id === 'eye_L_iris');
		expect(leftIris?.eyeCloseCurve).toBeUndefined();
		expect(leftIris?.clipMaskBy).toBe('eye_L_sclera');

		const tongue = result.manifest.parts.find((p) => p.id === 'mouth_tongue');
		expect(tongue?.clipMaskBy).toBe('mouth_cavity');

		const bangs = result.manifest.parts.find((p) => p.id === 'hair_bangs');
		expect(bangs?.castBangShadow).toBe(true);

		const browL = result.manifest.parts.find((p) => p.id === 'brow_L');
		expect(browL?.overBangsAlpha).toBeGreaterThan(0);
	});

	it('allows unknown optional keys on meta and parts', () => {
		const raw = loadRealRigRaw();
		(raw.meta as Record<string, unknown>).experimentalNote = 'ok';
		const parts = raw.parts as Record<string, unknown>[];
		const firstPart = parts[0];
		expect(firstPart).toBeDefined();
		if (firstPart) {
			firstPart.customTag = 'v2-stage-test';
		}

		const result = validateRigManifest(raw);
		expect(result.ok).toBe(true);
	});

	it('rejects missing top-level meta or camera preset', () => {
		const raw = loadRealRigRaw();
		delete raw.meta;
		delete (raw.cameras as Record<string, unknown>).bust;

		const result = validateRigManifest(raw);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.some((e) => e.includes('meta'))).toBe(true);
		expect(result.errors.some((e) => e.includes('cameras.bust'))).toBe(true);
	});

	it('rejects unsupported deformer type', () => {
		const raw = loadRealRigRaw();
		const parts = raw.parts as Record<string, unknown>[];
		const torso = parts.find((p) => p.id === 'torso');
		expect(torso).toBeDefined();
		if (torso) {
			(torso.deformers as unknown[]).push({ type: 'freeformWarp' });
		}

		const result = validateRigManifest(raw);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.some((e) => e.includes('unsupported deformer type "freeformWarp"'))).toBe(
			true,
		);
	});

	it('rejects duplicate part id', () => {
		const raw = loadRealRigRaw();
		const parts = raw.parts as Record<string, unknown>[];
		const copy = structuredClone(parts[0]);
		if (copy) parts.push(copy);

		const result = validateRigManifest(raw);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.some((e) => e.includes('duplicate part id'))).toBe(true);
	});

	it('rejects parentId cycles', () => {
		const raw = loadRealRigRaw();
		const parts = raw.parts as Record<string, unknown>[];
		const bangs = parts.find((p) => p.id === 'hair_bangs');
		const clip = parts.find((p) => p.id === 'hairclip_moon');
		expect(bangs && clip).toBeTruthy();
		if (bangs && clip) {
			bangs.parentId = 'hairclip_moon';
			clip.parentId = 'hair_bangs';
		}

		const result = validateRigManifest(raw);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.some((e) => e.includes('parentId cycle detected'))).toBe(true);
	});

	it('rejects dangling clipMaskBy and invalid zIndex order', () => {
		const raw = loadRealRigRaw();
		const parts = raw.parts as Record<string, unknown>[];
		const leftIris = parts.find((p) => p.id === 'eye_L_iris');
		const rightIris = parts.find((p) => p.id === 'eye_R_iris');
		if (leftIris) leftIris.clipMaskBy = 'non_existent_mask';
		if (rightIris) rightIris.clipMaskBy = 'glasses';

		const result = validateRigManifest(raw);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.some((e) => e.includes('unknown part "non_existent_mask"'))).toBe(true);
		expect(result.errors.some((e) => e.includes('zIndex'))).toBe(true);
	});

	it('rejects squashToCurve missing eyeCloseCurve or invalid v2 rendering/physics fields', () => {
		const raw = loadRealRigRaw();
		const parts = raw.parts as Record<string, unknown>[];
		const leftSclera = parts.find((p) => p.id === 'eye_L_sclera');
		const browL = parts.find((p) => p.id === 'brow_L');
		if (leftSclera) delete leftSclera.eyeCloseCurve;
		if (browL) browL.overBangsAlpha = 1.5;

		const chains = raw.physicsChains as Record<string, unknown>[];
		if (chains[0]) chains[0].segments = 9;

		const result = validateRigManifest(raw);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.some((e) => e.includes('eyeCloseCurve'))).toBe(true);
		expect(result.errors.some((e) => e.includes('overBangsAlpha'))).toBe(true);
		expect(result.errors.some((e) => e.includes('segments'))).toBe(true);
	});

	it('rejects physicsBend referencing unknown physicsChain', () => {
		const raw = loadRealRigRaw();
		const parts = raw.parts as Record<string, unknown>[];
		const ahoge = parts.find((p) => p.id === 'ahoge');
		if (ahoge) {
			(ahoge.deformers as Record<string, unknown>[]).push({
				type: 'physicsBend',
				chainId: 'missing_chain',
				uvAxis: 'v',
				maxShiftPx: 10,
			});
		}

		const result = validateRigManifest(raw);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.some((e) => e.includes('unknown chain "missing_chain"'))).toBe(true);
	});

	it('rejects part count below 20, missing required independent part, and unknown parentId', () => {
		const raw = loadRealRigRaw();
		const parts = raw.parts as Record<string, unknown>[];
		raw.parts = parts.slice(0, 18).filter((p) => String(p.id) !== 'neck');
		const first = (raw.parts as Record<string, unknown>[])[0];
		if (first) first.parentId = 'ghost_node';

		const result = validateRigManifest(raw);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.some((e) => e.includes('outside [20, 64]'))).toBe(true);
		expect(result.errors.some((e) => e.includes('required independent part missing: "neck"'))).toBe(
			true,
		);
		expect(result.errors.some((e) => e.includes('unknown node "ghost_node"'))).toBe(true);
	});

	it('rejects missing expression, invalid transitionMs, and non-object root', () => {
		expect(validateRigManifest(null).ok).toBe(false);
		expect(validateRigManifest([]).ok).toBe(false);

		const raw = loadRealRigRaw();
		const expressions = raw.expressions as Record<string, unknown>[];
		raw.expressions = expressions.filter((e) => e.id !== 'curious');
		const firstExpr = (raw.expressions as Record<string, unknown>[])[0];
		if (firstExpr) firstExpr.transitionMs = 120;

		const result = validateRigManifest(raw);
		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.errors.some((e) => e.includes('required expression missing: "curious"'))).toBe(
			true,
		);
		expect(result.errors.some((e) => e.includes('transitionMs'))).toBe(true);
	});
});
