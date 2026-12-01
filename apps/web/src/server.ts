import * as Sentry from "@sentry/cloudflare";
import handler from "@tanstack/react-start/server-entry";
import { paraglideMiddleware } from "./paraglide/server.js";

interface WorkerEnv {
	SENTRY_DSN_WEB?: string;
	NODE_ENV?: string;
	CF_VERSION_METADATA?: {
		id: string;
	};
}

export default Sentry.withSentry(
	(env: WorkerEnv) => {
		const dsn = env.SENTRY_DSN_WEB?.trim();
		return {
			dsn: dsn || undefined,
			enabled: Boolean(dsn),
			release: env.CF_VERSION_METADATA?.id,
			environment: env.NODE_ENV ?? "production",
			tracesSampleRate: 0.1,
		};
	},
	{
		fetch(req: Request): Promise<Response> {
			return paraglideMiddleware(req, () => handler.fetch(req));
		},
	},
);
