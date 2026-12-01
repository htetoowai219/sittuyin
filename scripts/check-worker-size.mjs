#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const MAX_GZIPPED_BYTES = 3 * 1024 * 1024; // 3 MB Cloudflare Workers free-tier limit
const WORKER_FILE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".wasm"]);

const targetDir = resolve(
	process.cwd(),
	process.argv[2] ?? "apps/web/dist/server",
);

if (!existsSync(targetDir)) {
	console.error(
		`[check-worker-size] Build output directory not found: ${targetDir}. Run 'pnpm --filter @sittuyin/web build' first.`,
	);
	process.exit(1);
}

function collectWorkerFiles(dir) {
	const files = [];
	for (const entry of readdirSync(dir)) {
		const fullPath = join(dir, entry);
		const stat = statSync(fullPath);
		if (stat.isDirectory()) {
			files.push(...collectWorkerFiles(fullPath));
		} else if (WORKER_FILE_EXTENSIONS.has(extname(entry))) {
			files.push(fullPath);
		}
	}
	return files;
}

const workerFiles = collectWorkerFiles(targetDir);
if (workerFiles.length === 0) {
	console.error(
		`[check-worker-size] No Worker bundle files (.js/.mjs/.cjs/.wasm) found in ${targetDir}.`,
	);
	process.exit(1);
}

let rawBytes = 0;
let gzippedBytes = 0;

for (const file of workerFiles) {
	const contents = readFileSync(file);
	rawBytes += contents.byteLength;
	gzippedBytes += gzipSync(contents, { level: 9 }).byteLength;
}

const rawMiB = (rawBytes / (1024 * 1024)).toFixed(2);
const gzipMiB = (gzippedBytes / (1024 * 1024)).toFixed(2);
const limitMiB = (MAX_GZIPPED_BYTES / (1024 * 1024)).toFixed(2);

console.log(
	`[check-worker-size] ${workerFiles.length} bundle file(s) in ${targetDir}: raw=${rawMiB} MiB, gzipped=${gzipMiB} MiB (limit < ${limitMiB} MiB)`,
);

if (gzippedBytes >= MAX_GZIPPED_BYTES) {
	console.error(
		`[check-worker-size] FAIL: gzipped Worker bundle (${gzipMiB} MiB) exceeds or equals the ${limitMiB} MiB limit.`,
	);
	process.exit(1);
}

console.log("[check-worker-size] PASS: Worker bundle is within budget.");
