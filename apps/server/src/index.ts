/**
 * IMPORTANT:
 * ---------
 * Do not manually edit this file if you'd like to host your server on Colyseus Cloud
 *
 * If you're self-hosting, you can see "Raw usage" from the documentation.
 *
 * See: https://docs.colyseus.io/server
 */
import "./instrument.js";
import { listen } from "@colyseus/tools";
import * as Sentry from "@sentry/node";

// Import Colyseus config
import app from "./app.config.js";
import { maintenanceController } from "./maintenance.js";
import { registerShutdownHandlers } from "./shutdown.js";

registerShutdownHandlers({
	shutdownRooms: async (reason) => {
		await maintenanceController.shutdownAllRooms(reason);
		await app.gracefullyShutdown(false);
	},
	flushSentry: (timeoutMs) => Sentry.close(timeoutMs),
	exit: (code) => process.exit(code),
	onError: (error) => {
		console.error("[sittuyin-server] Graceful shutdown error:", error);
	},
});

// Create and listen on 2567 (or PORT environment variable.)
listen(app);
