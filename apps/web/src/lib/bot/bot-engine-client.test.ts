import { fromFen } from "@sittuyin/engine";
import { describe, expect, it, vi } from "vitest";
import {
	createBotEngineClient,
	DirectBotEngineClient,
	WorkerBotEngineClient,
	type WorkerLike,
} from "./bot-engine-client";
import type { BotWorkerRequest, BotWorkerResponse } from "./bot-protocol";

class FakeWorker implements WorkerLike {
	public terminated = false;
	public sent: BotWorkerRequest[] = [];
	private messageListeners: Array<
		(event: MessageEvent<BotWorkerResponse>) => void
	> = [];
	private errorListeners: Array<(event: ErrorEvent) => void> = [];

	postMessage(message: BotWorkerRequest): void {
		this.sent.push(message);
	}

	terminate(): void {
		this.terminated = true;
	}

	addEventListener(
		type: "message" | "error",
		listener:
			| ((event: MessageEvent<BotWorkerResponse>) => void)
			| ((event: ErrorEvent) => void),
	): void {
		if (type === "message") {
			this.messageListeners.push(
				listener as (event: MessageEvent<BotWorkerResponse>) => void,
			);
		} else {
			this.errorListeners.push(listener as (event: ErrorEvent) => void);
		}
	}

	emitMessage(data: BotWorkerResponse): void {
		const event = { data } as MessageEvent<BotWorkerResponse>;
		for (const listener of this.messageListeners) {
			listener(event);
		}
	}

	emitError(): void {
		const event = {} as ErrorEvent;
		for (const listener of this.errorListeners) {
			listener(event);
		}
	}
}

describe("BotEngineClient", () => {
	it("DirectBotEngineClient selects valid setup and searches legal moves", async () => {
		const client = new DirectBotEngineClient();
		const setup = await client.selectSetup({
			side: "black",
			difficulty: "intermediate",
			seed: 7,
		});
		expect(Object.keys(setup.placements)).toHaveLength(8);

		const fen = "7k/4r3/8/8/8/8/8/K3R3 w - - 0 1";
		const parsed = fromFen(fen);
		expect(parsed.ok).toBe(true);

		const result = await client.searchMove({
			fen,
			historyFens: [],
			difficulty: "master",
			timeBudgetMs: 150,
			seed: 1,
		});
		expect(result.uci).toBe("e1e7");
		client.dispose();
	});

	it("WorkerBotEngineClient correlates requestId, ignores stale responses, and returns worker results", async () => {
		const fake = new FakeWorker();
		const client = new WorkerBotEngineClient({ createWorker: () => fake });

		const promise = client.selectSetup({
			side: "red",
			difficulty: "beginner",
			seed: 12,
		});
		expect(fake.sent).toHaveLength(1);
		const req = fake.sent[0];
		expect(req).toBeDefined();
		if (!req) return;
		expect(req.type).toBe("select_setup");

		// Emit a stale response with a mismatched requestId (must be ignored)
		fake.emitMessage({
			type: "setup_result",
			requestId: req.requestId + 999,
			selection: {
				placements: { h1: "rook" },
				strategy: "preset",
				presetId: "sin_cha",
			},
		});

		fake.emitMessage({
			type: "setup_result",
			requestId: req.requestId,
			selection: {
				placements: { a1: "rook" },
				strategy: "random",
				presetId: null,
			},
		});

		const result = await promise;
		expect(result.strategy).toBe("random");
		client.dispose();
		expect(fake.terminated).toBe(true);

		// Post-dispose requests reject immediately
		await expect(
			client.selectSetup({ side: "red", difficulty: "beginner" }),
		).rejects.toThrow("BOT_CLIENT_DISPOSED");
	});

	it("falls back to DirectBotEngineClient when Worker constructor throws", async () => {
		const client = new WorkerBotEngineClient({
			createWorker: () => {
				throw new Error("Worker blocked");
			},
		});

		const setup = await client.selectSetup({
			side: "red",
			difficulty: "beginner",
			seed: 42,
		});
		expect(Object.keys(setup.placements)).toHaveLength(8);
		client.dispose();
	});

	it("recovers via fallback when worker emits an error event", async () => {
		const fake = new FakeWorker();
		const client = new WorkerBotEngineClient({ createWorker: () => fake });

		const fen = "7k/4r3/8/8/8/8/8/K3R3 w - - 0 1";
		const promise = client.searchMove({
			fen,
			historyFens: [],
			difficulty: "intermediate",
			timeBudgetMs: 120,
			seed: 2,
		});

		fake.emitError();
		const result = await promise;
		expect(fake.terminated).toBe(true);
		expect(result.uci.length).toBeGreaterThanOrEqual(4);
		client.dispose();
	});

	it("cancelPending terminates busy worker and rejects without running fallback", async () => {
		const fake = new FakeWorker();
		const client = new WorkerBotEngineClient({ createWorker: () => fake });

		const promise = client.searchMove({
			fen: "7k/4r3/8/8/8/8/8/K3R3 w - - 0 1",
			historyFens: [],
			difficulty: "master",
			timeBudgetMs: 2000,
			seed: 1,
		});

		client.cancelPending();
		await expect(promise).rejects.toThrow("BOT_REQUEST_CANCELLED");
		expect(fake.terminated).toBe(true);
		client.dispose();
	});

	it("terminates worker and falls back on hard timeout", async () => {
		const fake = new FakeWorker();
		const createWorker = vi.fn(() => fake);
		const client = new WorkerBotEngineClient({
			createWorker,
			hardTimeoutBufferMs: 50,
		});

		const fen = "7k/4r3/8/8/8/8/8/K3R3 w - - 0 1";
		const result = await client.searchMove({
			fen,
			historyFens: [],
			difficulty: "beginner",
			timeBudgetMs: 50,
			seed: 3,
		});

		expect(fake.terminated).toBe(true);
		expect(result.uci.length).toBeGreaterThanOrEqual(4);
		client.dispose();
	});

	it("createBotEngineClient returns DirectBotEngineClient in Node when Worker is undefined", () => {
		const client = createBotEngineClient();
		expect(client).toBeInstanceOf(DirectBotEngineClient);
		client.dispose();
	});
});
