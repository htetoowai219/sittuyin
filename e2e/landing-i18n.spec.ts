import { expect, test } from "@playwright/test";

test.describe("Landing & Myanmar/English i18n", () => {
	test("renders Myanmar landing page and switches between /my and /en", async ({
		page,
	}) => {
		await page.goto("/my");

		await expect(page.locator("html")).toHaveAttribute("lang", "my");
		await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
		await expect(page.getByTestId("landing-cta-online")).toBeVisible();
		await expect(page.getByTestId("sittuyin-board")).toBeVisible();

		await page.getByTestId("locale-switch-btn").click();
		await expect(page).toHaveURL(/\/en\/?$/);
		await expect(page.locator("html")).toHaveAttribute("lang", "en");
		await expect(page.getByTestId("nav-online-link")).toBeVisible();
		await expect(page.getByTestId("nav-leaderboard-link")).toBeVisible();

		await page.getByTestId("locale-switch-btn").click();
		await expect(page).toHaveURL(/\/my\/?$/);
		await expect(page.locator("html")).toHaveAttribute("lang", "my");
	});
});
