export interface GracefulShutdownOptions {
	shutdownRooms: (reason: string) => Promise<void>;
	flushSentry: (timeoutMs: number) => Promise<boolean | undefined>;
	exit: (code: number) => void;
	hardTimeoutMs?: number;
	sentryFlushTimeoutMs?: number;
	onError?: (error: unknown) => void;
}

export const DEFAULT_HARD_SHUTDOWN_TIMEOUT_MS = 25_000;
export const DEFAULT_SENTRY_FLUSH_TIMEOUT_MS = 2_000;

export function createGracefulShutdown(options: GracefulShutdownOptions) {
	const hardTimeoutMs =
		options.hardTimeoutMs ?? DEFAULT_HARD_SHUTDOWN_TIMEOUT_MS;
	const sentryFlushTimeoutMs =
		options.sentryFlushTimeoutMs ?? DEFAULT_SENTRY_FLUSH_TIMEOUT_MS;

	let inFlight: Promise<void> | null = null;

	return function handleSignal(signal: NodeJS.Signals): Promise<void> {
		if (inFlight) {
			return inFlight;
		}

		inFlight = (async () => {
			let exited = false;
			const safeExit = (code: number) => {
				if (exited) return;
				exited = true;
				options.exit(code);
			};

			const hardTimer = setTimeout(() => {
				safeExit(0);
			}, hardTimeoutMs);
			hardTimer.unref?.();

			try {
				await options.shutdownRooms(
					`Server shutting down for deploy maintenance (${signal})`,
				);
			} catch (error) {
				options.onError?.(error);
			} finally {
				try {
					await options.flushSentry(sentryFlushTimeoutMs);
				} catch (error) {
					options.onError?.(error);
				}
				clearTimeout(hardTimer);
				safeExit(0);
			}
		})();

		return inFlight;
	};
}

export function registerShutdownHandlers(
	options: GracefulShutdownOptions,
	target: Pick<NodeJS.Process, "on" | "off"> = process,
): () => void {
	const handler = createGracefulShutdown(options);
	const onSigTerm = () => {
		void handler("SIGTERM");
	};
	const onSigInt = () => {
		void handler("SIGINT");
	};

	target.on("SIGTERM", onSigTerm);
	target.on("SIGINT", onSigInt);

	return () => {
		target.off("SIGTERM", onSigTerm);
		target.off("SIGINT", onSigInt);
	};
}
