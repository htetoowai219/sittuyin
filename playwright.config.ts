import { defineConfig, devices } from "@playwright/test";

const isCI = Boolean(process.env.CI);
const matchTicketSecret =
	process.env.MATCH_TICKET_SECRET ??
	"sittuyin-local-dev-match-ticket-secret-min-32-bytes";
const monitorAuthSecret =
	process.env.MONITOR_AUTH_SECRET ?? "sittuyin-dev-monitor-secret";

export default defineConfig({
	testDir: "./e2e",
	fullyParallel: false,
	forbidOnly: isCI,
	retries: isCI ? 1 : 0,
	workers: 1,
	timeout: 60_000,
	reporter: isCI ? [["github"], ["html", { open: "never" }]] : "list",
	use: {
		baseURL: "http://localhost:3000",
		trace: "on-first-retry",
		screenshot: "only-on-failure",
	},
	projects: [
		{
			name: "chromium",
			use: { ...devices["Desktop Chrome"] },
		},
	],
	webServer: [
		{
			command: "pnpm --filter @sittuyin/server dev",
			url: "http://localhost:2567/health",
			reuseExistingServer: !isCI,
			timeout: 60_000,
			env: {
				...process.env,
				PORT: "2567",
				ALLOWED_ORIGINS: "http://localhost:3000",
				MATCH_TICKET_SECRET: matchTicketSecret,
				MONITOR_AUTH_SECRET: monitorAuthSecret,
			},
		},
		{
			command: "pnpm --filter @sittuyin/web dev",
			url: "http://localhost:3000/my",
			reuseExistingServer: !isCI,
			timeout: 120_000,
			env: {
				...process.env,
				DATABASE_URL: "",
				DATABASE_URL_UNPOOLED: "",
				VITE_GAME_SERVER_URL: "http://localhost:2567",
				MATCH_TICKET_SECRET: matchTicketSecret,
			},
		},
	],
});
