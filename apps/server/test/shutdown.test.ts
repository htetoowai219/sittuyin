import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
	createGracefulShutdown,
	registerShutdownHandlers,
} from "../src/shutdown.js";

describe("graceful shutdown", () => {
	it("invokes shutdownRooms once even on duplicate SIGTERM/SIGINT signals", async () => {
		let resolveShutdown!: () => void;
		const shutdownRooms = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					resolveShutdown = resolve;
				}),
		);
		const flushSentry = vi.fn(async () => true);
		const exit = vi.fn();

		const handleSignal = createGracefulShutdown({
			shutdownRooms,
			flushSentry,
			exit,
			hardTimeoutMs: 5_000,
		});

		const p1 = handleSignal("SIGTERM");
		const p2 = handleSignal("SIGINT");
		const p3 = handleSignal("SIGTERM");

		expect(p2).toBe(p1);
		expect(p3).toBe(p1);
		expect(shutdownRooms).toHaveBeenCalledTimes(1);

		resolveShutdown();
		await p1;

		expect(flushSentry).toHaveBeenCalledTimes(1);
		expect(flushSentry).toHaveBeenCalledWith(2_000);
		expect(exit).toHaveBeenCalledTimes(1);
		expect(exit).toHaveBeenCalledWith(0);
	});

	it("still flushes Sentry and exits cleanly if shutdownRooms rejects", async () => {
		const onError = vi.fn();
		const shutdownRooms = vi.fn(async () => {
			throw new Error("DB pool close failed");
		});
		const flushSentry = vi.fn(async () => true);
		const exit = vi.fn();

		const handleSignal = createGracefulShutdown({
			shutdownRooms,
			flushSentry,
			exit,
			onError,
		});

		await handleSignal("SIGTERM");

		expect(onError).toHaveBeenCalledTimes(1);
		expect(flushSentry).toHaveBeenCalledTimes(1);
		expect(exit).toHaveBeenCalledWith(0);
	});

	it("forces exit via hard timeout when shutdown hangs", async () => {
		vi.useFakeTimers();
		try {
			const shutdownRooms = vi.fn(() => new Promise<void>(() => {}));
			const flushSentry = vi.fn(async () => true);
			const exit = vi.fn();

			const handleSignal = createGracefulShutdown({
				shutdownRooms,
				flushSentry,
				exit,
				hardTimeoutMs: 1_000,
			});

			void handleSignal("SIGTERM");
			expect(exit).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1_000);
			expect(exit).toHaveBeenCalledTimes(1);
			expect(exit).toHaveBeenCalledWith(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("wires SIGTERM and SIGINT listeners on target process", async () => {
		const emitter = new EventEmitter() as unknown as Pick<
			NodeJS.Process,
			"on" | "off"
		> &
			EventEmitter;
		const shutdownRooms = vi.fn(async () => {});
		const flushSentry = vi.fn(async () => true);
		const exit = vi.fn();

		const unregister = registerShutdownHandlers(
			{ shutdownRooms, flushSentry, exit },
			emitter,
		);

		emitter.emit("SIGTERM");
		emitter.emit("SIGINT");
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(shutdownRooms).toHaveBeenCalledTimes(1);
		expect(exit).toHaveBeenCalledTimes(1);

		unregister();
	});
});
