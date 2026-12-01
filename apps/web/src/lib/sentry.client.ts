import * as Sentry from "@sentry/react";

let clientInitialized = false;

export function initClientSentry(): boolean {
	if (clientInitialized || typeof window === "undefined") {
		return clientInitialized;
	}

	const dsn = import.meta.env.VITE_SENTRY_DSN?.trim();
	if (!dsn) {
		return false;
	}

	Sentry.init({
		dsn,
		environment: import.meta.env.MODE || "production",
		tracesSampleRate: 0.1,
		replaysSessionSampleRate: 0,
		replaysOnErrorSampleRate: 0,
	});

	clientInitialized = true;
	return true;
}

export function captureClientException(error: unknown): void {
	if (!initClientSentry()) {
		return;
	}
	Sentry.captureException(error);
}
