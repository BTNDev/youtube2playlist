import { bindings, defineConfig, triggers } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .env, .env.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "youtube2playlist",
		compatibilityDate: "2026-11-01",
		compatibilityFlags: [
			"nodejs_compat",
		],
		entrypoint: "worker.ts",
		workersDev: false,
		previewUrls: false,
		observability: {
			logs: {
				enabled: true,
				invocationLogs: true,
			},
		},
		triggers: [
			triggers.scheduled({
				schedule: "0 6 * * *",
			}),
		],
		env: {
			YOUTUBE_CHANNEL: bindings.text("UCo9OXAWEwN6nnX5c3hL0OaA"),
			YOUTUBE_PAGES: bindings.text("1"),
			AI: bindings.ai({}),
		},
	},
});
