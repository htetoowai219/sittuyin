/**
 * Deterministic Mulberry32 PRNG for reproducible bot setup and move variety.
 */
export function createSeededRng(seed?: number): () => number {
	let state =
		(seed !== undefined ? seed : Math.floor(Math.random() * 0x1_0000_0000)) >>>
		0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export function pickRandomIndex(length: number, rng: () => number): number {
	if (length <= 1) {
		return 0;
	}
	return Math.min(length - 1, Math.floor(rng() * length));
}
