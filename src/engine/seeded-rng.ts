export interface SeededRng {
	next(): number;
	range(min: number, max: number): number;
	chance(probability: number): boolean;
}

function hashSeedString(seed: string): number {
	let h = 2166136261 >>> 0;
	for (let i = 0; i < seed.length; i += 1) {
		h ^= seed.charCodeAt(i);
		h = Math.imul(h, 16777619) >>> 0;
	}
	return h === 0 ? 0x9e3779b9 : h;
}

export function resolveSeedFromUrl(explicitSeed?: string): string | null {
	if (explicitSeed !== undefined && explicitSeed.length > 0) {
		return explicitSeed;
	}
	if (typeof window === 'undefined' || typeof window.location?.search !== 'string') {
		return null;
	}
	const params = new URLSearchParams(window.location.search);
	const fromUrl = params.get('seed');
	return fromUrl && fromUrl.length > 0 ? fromUrl : null;
}

export function createSeededRng(seed?: string | null): SeededRng {
	const initial =
		seed !== undefined && seed !== null && seed.length > 0
			? hashSeedString(seed)
			: ((Math.floor(Math.random() * 0xffffffff) >>> 0) || 0x6d2b79f5);

	let state = initial >>> 0;

	const next = (): number => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};

	return {
		next,
		range(min: number, max: number): number {
			return min + (max - min) * next();
		},
		chance(probability: number): boolean {
			return next() < probability;
		},
	};
}
