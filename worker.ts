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
 *
 * Required Worker secrets/vars:
 *   YOUTUBE_CHANNEL, YOUTUBE_PAGES          (vars, set in wrangler.toml)
 *   SPOTIFY_CLIENT_ID                       (var or secret)
 *   SPOTIFY_CLIENT_SECRET                   (secret)
 *   SPOTIFY_REFRESH_TOKEN                   (secret — from one-time `npm run auth` login)
 *   SPOTIFY_PLAYLIST_ID                     (var or secret)
 *
 * Without the Spotify credentials the worker still fetches videos and runs
 * the matching demo on mock candidates.
 */

import { fetchChannelVideos } from './lib/fetch.ts';
import { cleanTitle, matchWithClef, type SpotifyCandidate } from './lib/match.ts';
import { DEFAULT_CHANNEL, parseInsertPosition, runPipeline } from './lib/pipeline.ts';
import type { PlaylistInsertionPoint } from './lib/spotify.ts';

export default {
	async scheduled(controller: ScheduledController, env: any, _ctx: ExecutionContext): Promise<void> {
		const channel = env.YOUTUBE_CHANNEL ?? DEFAULT_CHANNEL;
		const pages = Number(env.YOUTUBE_PAGES ?? 1);

		console.log(`[cron ${controller.cron}] fetching videos for ${channel} (${pages} page/s)`);

		const spotifyReady = Boolean(
			env.SPOTIFY_CLIENT_ID &&
			env.SPOTIFY_CLIENT_SECRET &&
			env.SPOTIFY_REFRESH_TOKEN &&
			env.SPOTIFY_PLAYLIST_ID,
		);
		if (!spotifyReady) {
			console.log('Spotify credentials not set — running matching demo with mock candidates.\n');
			await demoMatching(env, channel, pages);
			return;
		}

		const insertionPoint: PlaylistInsertionPoint | undefined = env.PLAYLIST_INSERT_BEFORE
			? { before: env.PLAYLIST_INSERT_BEFORE }
			: env.PLAYLIST_INSERT_AFTER
				? { after: env.PLAYLIST_INSERT_AFTER }
				: undefined;
		const explicitInsertion =
			env.PLAYLIST_INSERT_POSITION !== undefined ||
			env.PLAYLIST_INSERT_BEFORE !== undefined ||
			env.PLAYLIST_INSERT_AFTER !== undefined;

		await runPipeline({
			channel,
			pages,
			spotify: {
				clientId: env.SPOTIFY_CLIENT_ID,
				clientSecret: env.SPOTIFY_CLIENT_SECRET,
			},
			refreshToken: env.SPOTIFY_REFRESH_TOKEN,
			playlistId: env.SPOTIFY_PLAYLIST_ID,
			insertPosition: parseInsertPosition(env.PLAYLIST_INSERT_POSITION),
			insertionPoint,
			explicitInsertion,
			match: (title, candidates) => matchWithClef(env.AI, title, candidates),
		});
	},

	async fetch(_request: Request): Promise<Response> {
		return new Response('youtube2playlist worker — waiting for cron. See scheduled logs via `wrangler tail`.');
	},
};

/** Demo without Spotify: mock candidates, proves the matching pipeline. */
async function demoMatching(env: any, channel: string, pages: number): Promise<void> {
	const result = await fetchChannelVideos(channel, pages);

	for (const video of result.videos.slice(0, 3)) {
		const cleaned = cleanTitle(video.title);
		const title = cleaned.split(/\s+-\s+/).pop() ?? cleaned;
		const artist = cleaned.split(/\s+-\s+/).length > 1 ? cleaned.split(/\s+-\s+/)[0] : 'Unknown Artist';

		const candidates: SpotifyCandidate[] = [
			{ uri: `demo:${video.id}:match`, name: title, artists: [artist] },
			{ uri: `demo:${video.id}:decoy`, name: 'Never Gonna Give You Up', artists: ['Rick Astley'] },
		];

		const probe = video === result.videos[2] ? 'zzzz qqqq xxxx not a song vvvv' : video.title;
		const match = await matchWithClef(env.AI, probe, candidates);
		console.log(
			`"${video.title}"\n  cleaned: "${cleaned}"\n  match: ${
				match ? `${match.track.artists.join(', ')} — ${match.track.name} (score ${match.score.toFixed(3)})` : 'NOT ON SPOTIFY'
			}`,
		);
	}
}