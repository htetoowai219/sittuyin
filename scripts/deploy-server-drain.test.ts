import { describe, expect, it, vi } from "vitest";
import {
	buildBasicAuthHeader,
	parseArgs,
	runDrain,
} from "./deploy-server-drain.mjs";

function jsonResponse(status, body) {
	return {
		ok: status >= 200 && status < 300,
		status,
		async json() {
			return body;
		},
	};
}

describe("deploy-server-drain", () => {
	it("parses CLI flags and falls back to environment variables", () => {
		const fromEnv = parseArgs([], {
			FLY_SERVER_URL: "https://sittuyin-server.fly.dev",
			MONITOR_AUTH_SECRET: "top-secret",
			DRAIN_TIMEOUT_S: "45",
		});
		expect(fromEnv).toMatchObject({
			url: "https://sittuyin-server.fly.dev",
			secret: "top-secret",
			timeout: 45,
			interval: 3,
			unlock: false,
		});

		const fromFlags = parseArgs([
			"--url",
			"https://custom.fly.dev/",
			"--secret",
			"flag-secret",
			"--timeout",
			"30",
			"--interval",
			"2",
			"--reason",
			"Release v1.0.0",
			"--unlock",
		]);
		expect(fromFlags).toMatchObject({
			url: "https://custom.fly.dev/",
			secret: "flag-secret",
			timeout: 30,
			interval: 2,
			reason: "Release v1.0.0",
			unlock: true,
		});
	});

	it("sends Basic Auth header and exits early when activeRooms reaches 0", async () => {
		const calls = [];
		let healthCalls = 0;
		const fetchMock = vi.fn(async (url, init) => {
			calls.push({ url, init });
			if (url.endsWith("/admin/maintenance")) {
				return jsonResponse(200, {
					ok: true,
					maintenanceLocked: true,
					notifiedRooms: 1,
				});
			}
			healthCalls += 1;
			return jsonResponse(200, {
				ok: true,
				maintenanceLocked: true,
				activeRooms: healthCalls >= 2 ? 0 : 1,
			});
		});

		let currentTime = 1_000;
		const sleepMock = vi.fn(async (ms) => {
			currentTime += ms;
		});

		const result = await runDrain(
			{
				url: "https://sittuyin-server.fly.dev/",
				secret: "super-secret",
				timeout: 60,
				interval: 3,
				reason: "Deploy",
				unlock: false,
			},
			{
				fetch: fetchMock,
				sleep: sleepMock,
				now: () => currentTime,
				log: vi.fn(),
				warn: vi.fn(),
			},
		);

		expect(result).toEqual({ status: "drained", activeRooms: 0 });
		expect(calls[0].url).toBe(
			"https://sittuyin-server.fly.dev/admin/maintenance",
		);
		expect(calls[0].init.headers.Authorization).toBe(
			buildBasicAuthHeader("super-secret"),
		);
		expect(JSON.parse(calls[0].init.body)).toEqual({
			locked: true,
			reason: "Deploy",
		});
		expect(sleepMock).toHaveBeenCalledTimes(1);
		expect(sleepMock).toHaveBeenCalledWith(3_000);
	});

	it("exits cleanly when drain timeout elapses with active rooms remaining", async () => {
		const fetchMock = vi.fn(async (url) => {
			if (url.endsWith("/admin/maintenance")) {
				return jsonResponse(200, {
					ok: true,
					maintenanceLocked: true,
					notifiedRooms: 2,
				});
			}
			return jsonResponse(200, {
				ok: true,
				maintenanceLocked: true,
				activeRooms: 2,
			});
		});

		let currentTime = 0;
		const sleepMock = vi.fn(async (ms) => {
			currentTime += ms;
		});

		const result = await runDrain(
			{
				url: "https://sittuyin-server.fly.dev",
				secret: "super-secret",
				timeout: 6,
				interval: 3,
				unlock: false,
			},
			{
				fetch: fetchMock,
				sleep: sleepMock,
				now: () => currentTime,
				log: vi.fn(),
				warn: vi.fn(),
			},
		);

		expect(result).toEqual({ status: "timeout", activeRooms: 2 });
		expect(sleepMock).toHaveBeenCalledTimes(2);
	});

	it("lifts maintenance lock in --unlock mode without polling /health", async () => {
		const fetchMock = vi.fn(async (url, init) => {
			expect(url).toBe("https://sittuyin-server.fly.dev/admin/maintenance");
			expect(JSON.parse(init.body)).toEqual({
				locked: false,
				reason: "Rollback",
			});
			return jsonResponse(200, {
				ok: true,
				maintenanceLocked: false,
				notifiedRooms: 0,
			});
		});

		const result = await runDrain(
			{
				url: "https://sittuyin-server.fly.dev",
				secret: "super-secret",
				reason: "Rollback",
				unlock: true,
			},
			{
				fetch: fetchMock,
				log: vi.fn(),
				warn: vi.fn(),
			},
		);

		expect(result).toEqual({ status: "unlocked", maintenanceLocked: false });
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("throws on missing credentials or 401 auth failure without leaking secret", async () => {
		await expect(
			runDrain({ url: "https://sittuyin-server.fly.dev", secret: "" }),
		).rejects.toThrow(/Missing monitor secret/);

		const fetchMock = vi.fn(async () => jsonResponse(401, {}));
		await expect(
			runDrain(
				{
					url: "https://sittuyin-server.fly.dev",
					secret: "do-not-leak-me",
				},
				{ fetch: fetchMock, log: vi.fn(), warn: vi.fn() },
			),
		).rejects.toThrow(/HTTP 401/);
	});

	it("retries transient /health errors without aborting a locked drain", async () => {
		let healthAttempts = 0;
		const fetchMock = vi.fn(async (url) => {
			if (url.endsWith("/admin/maintenance")) {
				return jsonResponse(200, {
					ok: true,
					maintenanceLocked: true,
					notifiedRooms: 1,
				});
			}
			healthAttempts += 1;
			if (healthAttempts === 1) {
				throw new Error("ECONNRESET");
			}
			if (healthAttempts === 2) {
				return jsonResponse(502, {});
			}
			return jsonResponse(200, {
				ok: true,
				maintenanceLocked: true,
				activeRooms: 0,
			});
		});

		let currentTime = 0;
		const sleepMock = vi.fn(async (ms) => {
			currentTime += ms;
		});
		const warnMock = vi.fn();

		const result = await runDrain(
			{
				url: "https://sittuyin-server.fly.dev",
				secret: "super-secret",
				timeout: 30,
				interval: 3,
				unlock: false,
			},
			{
				fetch: fetchMock,
				sleep: sleepMock,
				now: () => currentTime,
				log: vi.fn(),
				warn: warnMock,
			},
		);

		expect(result).toEqual({ status: "drained", activeRooms: 0 });
		expect(warnMock).toHaveBeenCalledTimes(2);
		expect(sleepMock).toHaveBeenCalledTimes(2);
	});
});
