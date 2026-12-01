#!/usr/bin/env node

import { spawnSync } from "node:child_process";

const unpooledUrl = process.env.DATABASE_URL_UNPOOLED?.trim();

if (!unpooledUrl) {
	console.error(
		"[db:migrate:prod] Error: DATABASE_URL_UNPOOLED is required for production migrations.",
	);
	process.exit(1);
}

let parsed;
try {
	parsed = new URL(unpooledUrl);
} catch {
	console.error(
		"[db:migrate:prod] Error: DATABASE_URL_UNPOOLED is not a valid PostgreSQL connection URL.",
	);
	process.exit(1);
}

if (parsed.hostname.includes("-pooler")) {
	console.error(
		"[db:migrate:prod] Error: DATABASE_URL_UNPOOLED must not point to a pooled (-pooler) endpoint. Use the direct Neon connection string.",
	);
	process.exit(1);
}

if (
	parsed.hostname === "localhost" ||
	parsed.hostname === "127.0.0.1" ||
	parsed.hostname === "::1" ||
	parsed.hostname === "[::1]"
) {
	console.error(
		"[db:migrate:prod] Error: DATABASE_URL_UNPOOLED cannot target localhost in production migration mode.",
	);
	process.exit(1);
}

const result = spawnSync("pnpm", ["exec", "drizzle-kit", "migrate"], {
	stdio: "inherit",
	env: {
		...process.env,
		DATABASE_URL_UNPOOLED: unpooledUrl,
	},
});

if (result.error) {
	console.error(
		"[db:migrate:prod] Failed to invoke drizzle-kit:",
		result.error,
	);
	process.exit(1);
}

process.exit(result.status ?? 1);
