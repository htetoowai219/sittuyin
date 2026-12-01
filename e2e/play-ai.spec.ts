import { expect, test } from "@playwright/test";

test.describe("Play vs AI", () => {
	test("completes setup with preset, makes a legal move, and receives AI reply", async ({
		page,
	}) => {
		await page.goto("/en/play?mode=vs_bot&difficulty=beginner&side=red");

		await expect(page.getByTestId("bot-setup-controls")).toBeVisible();
		await expect(page.getByTestId("sittuyin-board")).toBeVisible();

		// Apply a deterministic Red formation preset and lock setup
		await page.getByTestId("preset-myin_cha").click();
		const lockBtn = page.getByTestId("setup-lock-btn");
		await expect(lockBtn).toBeEnabled();
		await lockBtn.click();

		// Wait until setup lock disappears (match enters play phase)
		await expect(lockBtn).toBeHidden({ timeout: 15_000 });

		// Play legal opening pawn advance e4 -> e5 as Red
		await page.locator('[data-square="e4"]').click();
		await page.locator('[data-square="e5"]').click();

		// Verify human ply 1 and AI reply ply 2 are recorded in move history
		await expect(page.getByTestId("ply-btn-1")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByTestId("ply-btn-2")).toBeVisible({
			timeout: 20_000,
		});
	});
});
