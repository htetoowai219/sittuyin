import { cloudflare } from "@cloudflare/vite-plugin";
import { paraglideVitePlugin } from "@inlang/paraglide-js";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN?.trim();
const sentryOrg = process.env.SENTRY_ORG?.trim();
const sentryProject = process.env.SENTRY_PROJECT_WEB?.trim();
const sentryRelease = process.env.SENTRY_RELEASE?.trim();
const shouldUploadSourceMaps = Boolean(
	sentryAuthToken && sentryOrg && sentryProject,
);

const config = defineConfig({
	resolve: {
		tsconfigPaths: true,
		dedupe: ["react", "react-dom"],
	},
	build: {
		sourcemap: shouldUploadSourceMaps ? "hidden" : false,
	},
	plugins: [
		paraglideVitePlugin({
			project: "./project.inlang",
			outdir: "./src/paraglide",
			cookieName: "sittuyin_locale",
			strategy: ["url", "cookie", "baseLocale"],
			disableAsyncLocalStorage: false,
			emitTsDeclarations: true,
			urlPatterns: [
				{
					pattern: "/:path(.*)?",
					localized: [
						["my", "/my/:path(.*)?"],
						["en", "/en/:path(.*)?"],
					],
				},
			],
		}),
		devtools(),
		cloudflare({ viteEnvironment: { name: "ssr" } }),
		tailwindcss(),
		tanstackStart(),
		viteReact(),
		...(shouldUploadSourceMaps
			? [
					sentryVitePlugin({
						org: sentryOrg,
						project: sentryProject,
						authToken: sentryAuthToken,
						release: sentryRelease ? { name: sentryRelease } : undefined,
						sourcemaps: {
							filesToDeleteAfterUpload: ["./dist/**/*.map"],
						},
						telemetry: false,
					}),
				]
			: []),
	],
});

export default config;
