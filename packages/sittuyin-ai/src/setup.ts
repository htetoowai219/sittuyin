import {
	applySetupAction,
	createGame,
	generateRandomSetup,
	getPresetPlacements,
	OFFICER_SETUP_SQUARES,
	type OfficerRole,
	OPENING_PRESETS,
	type OpeningPresetId,
	ROOK_SETUP_SQUARES,
	type SetupPlacements,
	type Side,
	type Square,
} from "@sittuyin/engine";
import { createSeededRng, pickRandomIndex } from "./prng.js";
import type { BotSetupSelection, SelectBotSetupParams } from "./types.js";

const MASTER_PRESET_POOL: readonly OpeningPresetId[] = [
	"sin_cha",
	"khan_tat",
	"sit_ke_cha",
	"yahhta_cha",
];

/**
 * Validates that a candidate SetupPlacements record is 100% legal for `side`
 * by applying every placement and confirming setup through `@sittuyin/engine`.
 */
export function validateSetupPlacements(
	side: Side,
	placements: SetupPlacements,
): boolean {
	let state = createGame();
	const entries = Object.entries(placements) as [
		Square,
		OfficerRole | undefined,
	][];
	for (const [square, role] of entries) {
		if (!role) {
			continue;
		}
		const placed = applySetupAction(state, side, {
			kind: "place",
			role,
			to: square,
		});
		if (!placed.ok) {
			return false;
		}
		state = placed.value;
	}
	const locked = applySetupAction(state, side, { kind: "lock" });
	return locked.ok;
}

/**
 * Attempts a valid 1-swap variation on a preset's officer placements so Master
 * openings are varied while staying structurally sound and engine-legal.
 */
function createMasterVariation(
	side: Side,
	basePlacements: SetupPlacements,
	rng: () => number,
): SetupPlacements | null {
	const rookSquares = new Set<Square>(ROOK_SETUP_SQUARES[side]);
	const officerSquares = new Set<Square>(OFFICER_SETUP_SQUARES[side]);
	const entries = (
		Object.entries(basePlacements) as [Square, OfficerRole | undefined][]
	).filter((entry): entry is [Square, OfficerRole] => entry[1] !== undefined);

	// Collect candidate pairs of distinct roles that can legally swap squares
	const swapPairs: Array<[number, number]> = [];
	for (let i = 0; i < entries.length; i++) {
		const entryA = entries[i];
		if (!entryA) continue;
		for (let j = i + 1; j < entries.length; j++) {
			const entryB = entries[j];
			if (!entryB) continue;
			const [sqA, roleA] = entryA;
			const [sqB, roleB] = entryB;
			if (roleA === roleB) continue;
			// Keep king on back rank (rank 1 for red, rank 8 for black) for safety
			if (roleA === "king" && !rookSquares.has(sqB)) continue;
			if (roleB === "king" && !rookSquares.has(sqA)) continue;
			// Rooks must stay on back rank
			if (roleA === "rook" && !rookSquares.has(sqB)) continue;
			if (roleB === "rook" && !rookSquares.has(sqA)) continue;
			// All officers must stay on legal officer setup squares
			if (!officerSquares.has(sqA) || !officerSquares.has(sqB)) continue;
			swapPairs.push([i, j]);
		}
	}

	if (swapPairs.length === 0) {
		return null;
	}

	const pairIndex = pickRandomIndex(swapPairs.length, rng);
	const pair = swapPairs[pairIndex];
	if (!pair) {
		return null;
	}

	const [idxA, idxB] = pair;
	const entryA = entries[idxA];
	const entryB = entries[idxB];
	if (!entryA || !entryB) {
		return null;
	}

	const varied: Record<string, OfficerRole> = { ...basePlacements };
	varied[entryA[0]] = entryB[1];
	varied[entryB[0]] = entryA[1];

	const candidate = varied as SetupPlacements;
	return validateSetupPlacements(side, candidate) ? candidate : null;
}

/**
 * Selects a legal hidden setup formation for the bot based on difficulty.
 * Guaranteed to pass `@sittuyin/engine` setup validation.
 */
export function selectBotSetup(
	params: SelectBotSetupParams,
): BotSetupSelection {
	const { side, difficulty, seed } = params;
	const resolvedSeed =
		seed !== undefined ? seed : Math.floor(Math.random() * 0x7fff_ffff) + 1;
	const rng = createSeededRng(resolvedSeed);

	if (difficulty === "beginner") {
		const placements = generateRandomSetup(resolvedSeed, side);
		return {
			placements,
			strategy: "random",
			presetId: null,
		};
	}

	if (difficulty === "intermediate") {
		const preset =
			OPENING_PRESETS[pickRandomIndex(OPENING_PRESETS.length, rng)];
		if (preset) {
			const presetResult = getPresetPlacements(preset.id, side);
			if (
				presetResult.ok &&
				validateSetupPlacements(side, presetResult.value)
			) {
				return {
					placements: presetResult.value,
					strategy: "preset",
					presetId: preset.id,
				};
			}
		}
		return {
			placements: generateRandomSetup(resolvedSeed, side),
			strategy: "random",
			presetId: null,
		};
	}

	// Master: curated strong presets + 60% chance of a valid 1-swap variation
	const presetId =
		MASTER_PRESET_POOL[pickRandomIndex(MASTER_PRESET_POOL.length, rng)] ??
		"sin_cha";
	const baseResult = getPresetPlacements(presetId, side);

	if (baseResult.ok) {
		if (rng() < 0.6) {
			const varied = createMasterVariation(side, baseResult.value, rng);
			if (varied) {
				return {
					placements: varied,
					strategy: "master_variation",
					presetId,
				};
			}
		}

		if (validateSetupPlacements(side, baseResult.value)) {
			return {
				placements: baseResult.value,
				strategy: "preset",
				presetId,
			};
		}
	}

	return {
		placements: generateRandomSetup(resolvedSeed, side),
		strategy: "random",
		presetId: null,
	};
}
