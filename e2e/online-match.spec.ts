import { expect, test } from "@playwright/test";

test.describe("Online Colyseus Match (2-tab)", () => {
	test("creates a private room, joins from a second tab, locks setup, and syncs a move", async ({
		browser,
	}) => {
		const contextA = await browser.newContext();
		const contextB = await browser.newContext();

		const pageA = await contextA.newPage();
		const pageB = await contextB.newPage();

		try {
			// Player A opens lobby and creates a private unrated room as Red
			await pageA.goto("/en/online");
			await expect(pageA.getByTestId("lobby-connection-badge")).toBeVisible();
			await pageA.getByTestId("open-create-room-dialog-btn").click();
			await expect(pageA.getByTestId("create-room-dialog")).toBeVisible();

			await pageA.getByTestId("create-mode-private").click();
			await pageA.getByTestId("create-side-red").click();
			await pageA.getByTestId("create-room-submit-btn").click();

			await expect(pageA).toHaveURL(/\/en\/room\//, { timeout: 15_000 });
			const inviteCodeEl = pageA.getByTestId("waiting-invite-code");
			await expect(inviteCodeEl).toBeVisible({ timeout: 15_000 });
			const inviteCode = (await inviteCodeEl.textContent())?.trim() ?? "";
			expect(inviteCode.length).toBeGreaterThanOrEqual(4);

			// Player B opens lobby in an isolated context and joins via invite code
			await pageB.goto("/en/online");
			await expect(pageB.getByTestId("invite-code-input")).toBeVisible();
			await pageB.getByTestId("invite-code-input").fill(inviteCode);
			await pageB.getByTestId("invite-code-join-btn").click();

			await expect(pageB).toHaveURL(/\/en\/room\//, { timeout: 15_000 });

			// Both players reach simultaneous setup phase
			const lockBtnA = pageA.getByTestId("setup-lock-btn");
			const lockBtnB = pageB.getByTestId("setup-lock-btn");
			await expect(lockBtnA).toBeVisible({ timeout: 15_000 });
			await expect(lockBtnB).toBeVisible({ timeout: 15_000 });

			await pageA.getByTestId("preset-myin_cha").click();
			await expect(lockBtnA).toBeEnabled();
			await lockBtnA.click();

			await pageB.getByTestId("preset-sin_cha").click();
			await expect(lockBtnB).toBeEnabled();
			await lockBtnB.click();

			// Both tabs transition to play phase
			await expect(lockBtnA).toBeHidden({ timeout: 15_000 });
			await expect(lockBtnB).toBeHidden({ timeout: 15_000 });

			// Player A (Red) makes opening move e4 -> e5
			await pageA.locator('[data-square="e4"]').click();
			await pageA.locator('[data-square="e5"]').click();

			// Live Colyseus state syncs ply 1 to both tabs
			await expect(pageA.getByTestId("ply-btn-1")).toBeVisible({
				timeout: 15_000,
			});
			await expect(pageB.getByTestId("ply-btn-1")).toBeVisible({
				timeout: 15_000,
			});
		} finally {
			await contextA.close();
			await contextB.close();
		}
	});
});
