#!/usr/bin/env node

import { pathToFileURL } from "node:url";

const DEFAULT_TIMEOUT_S = 60;
const DEFAULT_INTERVAL_S = 3;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_REASON = "Pre-deploy maintenance drain";

export function parseArgs(argv, env = process.env) {
	const args = {
		url: env.FLY_SERVER_URL ?? "",
		secret: env.MONITOR_AUTH_SECRET ?? "",
		timeout: Number.parseInt(env.DRAIN_TIMEOUT_S ?? `${DEFAULT_TIMEOUT_S}`, 10),
		interval: DEFAULT_INTERVAL_S,
		reason: DEFAULT_REASON,
		unlock: false,
	};

	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i];
		if (token === "--unlock") {
			args.unlock = true;
			continue;
		}
		if (token === "--url" && argv[i + 1]) {
			args.url = argv[++i];
			continue;
		}
		if (token === "--secret" && argv[i + 1]) {
			args.secret = argv[++i];
			continue;
		}
		if (token === "--timeout" && argv[i + 1]) {
			args.timeout = Number.parseInt(argv[++i], 10);
			continue;
		}
		if (token === "--interval" && argv[i + 1]) {
			args.interval = Number.parseInt(argv[++i], 10);
			continue;
		}
		if (token === "--reason" && argv[i + 1]) {
			args.reason = argv[++i];
		}
	}

	return args;
}

export function buildBasicAuthHeader(secret) {
	const token = Buffer.from(`admin:${secret}`, "utf8").toString("base64");
	return `Basic ${token}`;
}

export async function runDrain(options, deps = {}) {
	const fetchImpl = deps.fetch ?? globalThis.fetch;
	const sleep =
		deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	const now = deps.now ?? (() => Date.now());
	const log = deps.log ?? console.log;
	const warn = deps.warn ?? console.warn;

	const rawUrl = options.url?.trim();
	const secret = options.secret?.trim();
	if (!rawUrl) {
		throw new Error(
			"Missing server URL. Set FLY_SERVER_URL or pass --url <url>.",
		);
	}
	if (!secret) {
		throw new Error(
			"Missing monitor secret. Set MONITOR_AUTH_SECRET or pass --secret <secret>.",
		);
	}

	const timeoutS =
		Number.isFinite(options.timeout) && options.timeout >= 0
			? options.timeout
			: DEFAULT_TIMEOUT_S;
	const intervalS =
		Number.isFinite(options.interval) && options.interval > 0
			? options.interval
			: DEFAULT_INTERVAL_S;
	const reason = options.reason?.trim() || DEFAULT_REASON;
	const baseUrl = rawUrl.replace(/\/+$/, "");
	const authHeader = buildBasicAuthHeader(secret);

	const maintenanceRes = await fetchImpl(`${baseUrl}/admin/maintenance`, {
		method: "POST",
		headers: {
			Authorization: authHeader,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			locked: !options.unlock,
			reason,
		}),
		signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
	});

	if (!maintenanceRes.ok) {
		throw new Error(
			`POST ${baseUrl}/admin/maintenance failed with HTTP ${maintenanceRes.status}`,
		);
	}

	const maintenanceBody = await maintenanceRes.json();

	if (options.unlock) {
		log(
			`[deploy-drain] Maintenance lock lifted on ${baseUrl} (maintenanceLocked=${String(maintenanceBody.maintenanceLocked)}).`,
		);
		return {
			status: "unlocked",
			maintenanceLocked: Boolean(maintenanceBody.maintenanceLocked),
		};
	}

	log(
		`[deploy-drain] Maintenance lock enabled on ${baseUrl} (notifiedRooms=${String(maintenanceBody.notifiedRooms ?? 0)}). Polling /health up to ${timeoutS}s...`,
	);

	const deadline = now() + timeoutS * 1000;
	let lastActiveRooms = Number(maintenanceBody.notifiedRooms ?? 0);

	while (true) {
		try {
			const healthRes = await fetchImpl(`${baseUrl}/health`, {
				method: "GET",
				signal: AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS),
			});
			if (!healthRes.ok) {
				warn(
					`[deploy-drain] Transient GET /health HTTP ${healthRes.status}; retrying until deadline...`,
				);
			} else {
				const healthBody = await healthRes.json();
				const activeRooms = Number(healthBody.activeRooms ?? 0);
				lastActiveRooms = activeRooms;

				if (activeRooms === 0) {
					log(
						"[deploy-drain] All rooms drained (activeRooms=0). Ready to deploy.",
					);
					return { status: "drained", activeRooms: 0 };
				}
			}
		} catch (error) {
			warn(
				`[deploy-drain] Transient GET /health error (${error instanceof Error ? error.message : String(error)}); retrying until deadline...`,
			);
		}

		const remainingMs = deadline - now();
		if (remainingMs <= 0) {
			warn(
				`[deploy-drain] Drain timeout (${timeoutS}s) reached with ${lastActiveRooms} active room(s). Proceeding with graceful SIGTERM rollout.`,
			);
			return { status: "timeout", activeRooms: lastActiveRooms };
		}

		const waitMs = Math.min(intervalS * 1000, remainingMs);
		log(
			`[deploy-drain] Waiting for ${lastActiveRooms} active room(s) to finish (${Math.ceil(remainingMs / 1000)}s remaining)...`,
		);
		await sleep(waitMs);
	}
}

const isMain =
	process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
	const args = parseArgs(process.argv.slice(2), process.env);
	runDrain(args).catch((error) => {
		console.error(
			"[deploy-drain] Error:",
			error instanceof Error ? error.message : String(error),
		);
		process.exit(1);
	});
}
