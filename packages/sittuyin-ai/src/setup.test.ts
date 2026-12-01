import {
	applySetupAction,
	createGame,
	OPENING_PRESETS,
	type Side,
} from "@sittuyin/engine";
import { describe, expect, it } from "vitest";
import { selectBotSetup, validateSetupPlacements } from "./setup.js";

const PRESET_IDS = new Set(OPENING_PRESETS.map((p) => p.id));
const MASTER_PRESET_IDS = new Set([
	"sin_cha",
	"khan_tat",
	"sit_ke_cha",
	"yahhta_cha",
]);

describe("selectBotSetup", () => {
	it("generates valid random setups for beginner on both sides", () => {
		for (const side of ["red", "black"] as const satisfies readonly Side[]) {
			for (let seed = 1; seed <= 10; seed++) {
				const selection = selectBotSetup({
					side,
					difficulty: "beginner",
					seed,
				});
				expect(selection.strategy).toBe("random");
				expect(selection.presetId).toBeNull();
				expect(Object.keys(selection.placements)).toHaveLength(8);
				expect(validateSetupPlacements(side, selection.placements)).toBe(true);
			}
		}
	});

	it("selects valid OPENING_PRESETS for intermediate on both sides", () => {
		const seenPresets = new Set<string>();
		for (const side of ["red", "black"] as const satisfies readonly Side[]) {
			for (let seed = 1; seed <= 20; seed++) {
				const selection = selectBotSetup({
					side,
					difficulty: "intermediate",
					seed,
				});
				expect(selection.strategy).toBe("preset");
				expect(selection.presetId).not.toBeNull();
				if (selection.presetId !== null) {
					expect(PRESET_IDS.has(selection.presetId)).toBe(true);
					seenPresets.add(selection.presetId);
				}
				expect(validateSetupPlacements(side, selection.placements)).toBe(true);
			}
		}
		expect(seenPresets.size).toBeGreaterThanOrEqual(3);
	});

	it("selects curated strong presets and valid officer variations for master", () => {
		let sawVariation = false;
		let sawPreset = false;

		for (const side of ["red", "black"] as const satisfies readonly Side[]) {
			for (let seed = 1; seed <= 25; seed++) {
				const selection = selectBotSetup({ side, difficulty: "master", seed });
				expect(["preset", "master_variation"]).toContain(selection.strategy);
				expect(selection.presetId).not.toBeNull();
				if (selection.presetId !== null) {
					expect(MASTER_PRESET_IDS.has(selection.presetId)).toBe(true);
				}
				expect(validateSetupPlacements(side, selection.placements)).toBe(true);
				if (selection.strategy === "master_variation") sawVariation = true;
				if (selection.strategy === "preset") sawPreset = true;
			}
		}

		expect(sawVariation).toBe(true);
		expect(sawPreset).toBe(true);
	});

	it("transitions a full game from setup to playing when both sides apply selectBotSetup", () => {
		let state = createGame();
		const redSelection = selectBotSetup({
			side: "red",
			difficulty: "intermediate",
			seed: 42,
		});
		const blackSelection = selectBotSetup({
			side: "black",
			difficulty: "master",
			seed: 99,
		});

		for (const [sq, role] of Object.entries(redSelection.placements)) {
			if (!role) continue;
			const res = applySetupAction(state, "red", {
				kind: "place",
				role,
				to: sq as keyof typeof redSelection.placements,
			});
			expect(res.ok).toBe(true);
			if (res.ok) state = res.value;
		}
		const redConfirm = applySetupAction(state, "red", { kind: "lock" });
		expect(redConfirm.ok).toBe(true);
		if (redConfirm.ok) state = redConfirm.value;

		for (const [sq, role] of Object.entries(blackSelection.placements)) {
			if (!role) continue;
			const res = applySetupAction(state, "black", {
				kind: "place",
				role,
				to: sq as keyof typeof blackSelection.placements,
			});
			expect(res.ok).toBe(true);
			if (res.ok) state = res.value;
		}
		const blackConfirm = applySetupAction(state, "black", { kind: "lock" });
		expect(blackConfirm.ok).toBe(true);
		if (blackConfirm.ok) state = blackConfirm.value;

		expect(state.phase).toBe("playing");
		expect(state.turn).toBe("red");
	});
});
