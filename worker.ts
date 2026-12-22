/**
 * Cloudflare Worker entry — runs via Cron Triggers.
 *
 * Local testing:
 *   npx wrangler dev --test-scheduled
 *   curl "http://localhost:8787/__scheduled?cron=0+6+*+*+*"
 *
 * Deploy (when ready):
 *   npx wrangler deploy
 *   npx wrangler tail   (watch scheduled run logs)
 */

import { fetchChannelVideos } from './lib/fetch.ts';

export default {
	async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
		const channel = env.YOUTUBE_CHANNEL ?? 'UCXuqSBlHAE6Xw-yeJA0Tunw';
		const pages = Number(env.YOUTUBE_PAGES ?? 1);

		console.log(`[cron ${controller.cron}] fetching videos for ${channel} (${pages} page/s)`);
		const result = await fetchChannelVideos(channel, pages);
		console.log(`Channel: ${result.channelTitle} (${result.channelId}) — ${result.videos.length} videos`);

		// TODO (future): Spotify integration goes here.
		console.log(JSON.stringify(result, null, 2));
	},

	async fetch(request: Request): Promise<Response> {
		return new Response('youtube2playlist worker — waiting for cron. See scheduled logs via `wrangler tail`.');
	},
};
