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
import { cleanTitle, matchWithClef, type SpotifyCandidate } from './lib/match.ts';

export default {
	async scheduled(controller: ScheduledController, env: any, ctx: ExecutionContext): Promise<void> {
		const channel = env.YOUTUBE_CHANNEL ?? 'UCXuqSBlHAE6Xw-yeJA0Tunw';
		const pages = Number(env.YOUTUBE_PAGES ?? 1);

		console.log(`[cron ${controller.cron}] fetching videos for ${channel} (${pages} page/s)`);
		const result = await fetchChannelVideos(channel, pages);
		console.log(`Channel: ${result.channelTitle} (${result.channelId}) — ${result.videos.length} videos`);

		// --- Matching demo (until Spotify search is wired up) ---
		// Simulated Spotify search results per video, to prove the pipeline:
		// one plausible candidate, one decoy, one video that exists nowhere on Spotify.
		for (const video of result.videos.slice(0, 3)) {
			const cleaned = cleanTitle(video.title);
			const title = cleaned.split(/\s+-\s+/).pop() ?? cleaned;
			const artist = cleaned.split(/\s+-\s+/).length > 1 ? cleaned.split(/\s+-\s+/)[0] : 'Unknown Artist';

			const candidates: SpotifyCandidate[] = [
				{ uri: `demo:${video.id}:match`, name: title, artists: [artist] },
				{ uri: `demo:${video.id}:decoy`, name: 'Never Gonna Give You Up', artists: ['Rick Astley'] },
			];

			// 4th demo: a title that should NOT match anything (not on Spotify)
			const probe = video === result.videos[2] ? 'zzzz qqqq xxxx not a song vvvv' : video.title;

			const match = await matchWithClef(env.AI, probe, candidates);
			console.log(
				`"${video.title}"\n  cleaned: "${cleaned}"\n  match: ${
					match ? `${match.track.artists.join(', ')} — ${match.track.name} (score ${match.score.toFixed(3)})` : 'NOT ON SPOTIFY'
				}`,
			);
		}

		// TODO (future): Spotify search + playlist add goes here.
	},

	async fetch(request: Request): Promise<Response> {
		return new Response('youtube2playlist worker — waiting for cron. See scheduled logs via `wrangler tail`.');
	},
};
