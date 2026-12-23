import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "youtube2playlist",
		compatibilityDate: "2026-11-01",
		compatibilityFlags: [
			"nodejs_compat",
		],
		entrypoint: "src/worker.ts",
		// This Worker is cron-only; no public Worker URL or preview/version URLs.
		workersDev: false,
		previewUrls: false,
		observability: {
			logs: {
				enabled: true,
				invocationLogs: true,
			},
		},
		// Daily at 06:00 UTC. Adjust freely.
		triggers: [
			triggers.scheduled({
				schedule: "0 6 * * *",
			}),
		],
		env: {
			YOUTUBE_CHANNEL: bindings.text("UCo9OXAWEwN6nnX5c3hL0OaA"),
			YOUTUBE_PAGES: bindings.text("1"),
			// Workers AI — free tier: 10,000 neurons/day
			AI: bindings.ai({}),
			SPOTIFY_CLIENT_ID: bindings.secret(),
			SPOTIFY_CLIENT_SECRET: bindings.secret(),
			SPOTIFY_REFRESH_TOKEN: bindings.secret(),
			SPOTIFY_PLAYLIST_ID: bindings.secret(),
			// Optional: remembers processed videos so songs you remove are not re-added.
			// Create with `npx cf kv namespaces create --title youtube2playlist-state`,
			// then uncomment and fill in the printed id.
			// STATE: bindings.kv({ id: "<id>" }),
		},
	},
});
