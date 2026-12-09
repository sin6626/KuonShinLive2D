import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
	createDefaultParams,
	createRigMeshTemplates,
	evaluateRigMeshes,
} from '../deformer.ts';
import {
	getHitAreaCenter,
	hitTestAreas,
	PointerGestureTracker,
} from '../hit-test.ts';
import { validateRigManifest } from '../rig-validator.ts';
import type { RigManifest } from '../types.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const RIG_PATH = path.join(REPO_ROOT, 'assets/rig/shin.rig.json');

function loadRealRig(): RigManifest {
	const raw: unknown = JSON.parse(fs.readFileSync(RIG_PATH, 'utf-8'));
	const result = validateRigManifest(raw);
	if (!result.ok) {
		throw new Error(`Invalid real rig: ${result.errors.join('; ')}`);
	}
	return result.manifest;
}

describe('hit-test & PointerGestureTracker', () => {
	const manifest = loadRealRig();
	const templates = createRigMeshTemplates(manifest);

	it('respects priority ahoge (3) > face (2) > badge_torso (1) on deformed meshes', () => {
		const frame = evaluateRigMeshes(templates, createDefaultParams());

		const ahogePt = getHitAreaCenter(frame, manifest.hitAreas, 'ahoge')!;
		const facePt = getHitAreaCenter(frame, manifest.hitAreas, 'face')!;
		const badgePt = getHitAreaCenter(frame, manifest.hitAreas, 'badge_torso')!;

		expect(hitTestAreas(frame, manifest.hitAreas, ahogePt[0], ahogePt[1])).toBe('ahoge');
		expect(hitTestAreas(frame, manifest.hitAreas, facePt[0], facePt[1])).toBe('face');
		expect(hitTestAreas(frame, manifest.hitAreas, badgePt[0], badgePt[1])).toBe('badge_torso');
		expect(hitTestAreas(frame, manifest.hitAreas, 10, 10)).toBeNull();

		const ahogeBox = frame.byId.get('ahoge')!.part.bounds;
		const bangsBox = frame.byId.get('hair_bangs')!.part.bounds;
		const overlapY = Math.max(ahogeBox.y, bangsBox.y) + 2;
		const overlapX = (Math.max(ahogeBox.x, bangsBox.x) + Math.min(ahogeBox.x + ahogeBox.width, bangsBox.x + bangsBox.width)) * 0.5;
		expect(hitTestAreas(frame, manifest.hitAreas, overlapX, overlapY)).toBe('ahoge');
	});

	it('distinguishes click (<=5px & <=300ms) from drag (>5px) without firing click on release', () => {
		const tracker = new PointerGestureTracker();

		tracker.begin(1, 100, 100, 1000);
		expect(tracker.move(1, 103, 104).dragging).toBe(false);
		expect(tracker.end(1, 103, 104, 1250)).toBe('click');

		tracker.begin(2, 100, 100, 2000);
		expect(tracker.end(2, 101, 101, 2400)).toBe('none');

		tracker.begin(3, 100, 100, 3000);
		const mv1 = tracker.move(3, 112, 100);
		expect(mv1.dragging).toBe(true);
		expect(mv1.deltaX).toBe(12);
		const mv2 = tracker.move(3, 100, 100);
		expect(mv2.dragging).toBe(true);
		expect(tracker.end(3, 100, 100, 3100)).toBe('drag');
	});
});
