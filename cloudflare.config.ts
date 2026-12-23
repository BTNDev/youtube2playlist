import { bindings, defineConfig, triggers } from "cf/config";
import { existsSync, readFileSync } from "node:fs";

// Written by `npm run setup` and gitignored, so it may not exist. `--mode <name>`
// deploys that channel as its own Worker; without a mode, the values below are used.
const channelsFile = new URL("./channels.json", import.meta.url);
const channels: Record<string, { channelId: string; cron: string }> = existsSync(channelsFile)
	? JSON.parse(readFileSync(channelsFile, "utf8"))
	: {};

export default defineConfig(({ mode }) => {
	const target = mode ? channels[mode] : undefined;
	if (mode && !target) throw new Error(`Unknown mode "${mode}": run \`npm run setup\``);

	return {
		worker: {
			name: mode ? `youtube2playlist-${mode}` : "youtube2playlist",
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
			// Daily at 06:00 UTC unless channels.json says otherwise.
			triggers: [
				triggers.scheduled({
					schedule: target?.cron ?? "0 6 * * *",
				}),
			],
			env: {
				YOUTUBE_CHANNEL: bindings.text(target?.channelId ?? "UCo9OXAWEwN6nnX5c3hL0OaA"),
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
	};
});
