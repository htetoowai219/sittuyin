import * as Sentry from "@sentry/node";

let initialized = false;

export function initServerSentry(): boolean {
	if (initialized) {
		return true;
	}

	const dsn = process.env.SENTRY_DSN?.trim();
	if (!dsn) {
		return false;
	}

	const environment =
		process.env.SENTRY_ENVIRONMENT?.trim() ||
		process.env.NODE_ENV ||
		"development";
	const release = process.env.SENTRY_RELEASE?.trim() || undefined;

	Sentry.init({
		dsn,
		environment,
		release,
		tracesSampleRate: environment === "production" ? 0.1 : 0,
	});

	initialized = true;
	return true;
}

initServerSentry();
