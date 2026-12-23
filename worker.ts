/**
 * Cloudflare Worker entry — runs via Cron Triggers.
 *
 * Local testing:
 *   npm run dev -- -- --test-scheduled
 *   curl "http://localhost:8787/__scheduled?cron=0+6+*+*+*"
 *
 * Deploy (see SETUP.md):
 *   npm run deploy
 *   npx cf observability tail --worker youtube2playlist   (watch scheduled run logs)
 *
 * Required Worker secrets/vars:
 *   YOUTUBE_CHANNEL, YOUTUBE_PAGES          (vars, set in cloudflare.config.ts)
 *   SPOTIFY_CLIENT_ID                       (secret)
 *   SPOTIFY_CLIENT_SECRET                   (secret)
 *   SPOTIFY_REFRESH_TOKEN                   (secret — from one-time `npm run auth` login)
 *   SPOTIFY_PLAYLIST_ID                     (secret)
 *
 * Optional: a KV namespace bound as STATE stops removed songs from being
 * added again (see cloudflare.config.ts).
 *
 * Set DEMO_MODE=1 to run the matching demo on mock candidates without Spotify.
 */

import { fetchChannelVideos } from './lib/fetch.ts';
import { cleanTitle, matchWithClef, type SpotifyCandidate } from './lib/match.ts';
import { DEFAULT_CHANNEL, parsePages, runPipeline, type StateStore } from './lib/pipeline.ts';

function kvState(kv: KVNamespace, playlistId: string): StateStore {
	const key = `videos:${playlistId}`;
	return {
		load: async () => (await kv.get<Record<string, string>>(key, 'json')) ?? {},
		save: (videos) => kv.put(key, JSON.stringify(videos)),
	};
}

export default {
	async scheduled(controller: ScheduledController, env: any, _ctx: ExecutionContext): Promise<void> {
		const channel = env.YOUTUBE_CHANNEL ?? DEFAULT_CHANNEL;
		const pages = parsePages(env.YOUTUBE_PAGES);

		console.log(`[cron ${controller.cron}] fetching videos for ${channel} (${pages} page/s)`);

		if (env.DEMO_MODE === '1') {
			console.log('DEMO_MODE — running matching demo with mock candidates.\n');
			await demoMatching(env, channel, pages);
			return;
		}

		const missing = [
			'SPOTIFY_CLIENT_ID',
			'SPOTIFY_CLIENT_SECRET',
			'SPOTIFY_REFRESH_TOKEN',
			'SPOTIFY_PLAYLIST_ID',
		].filter((name) => !env[name]);
		if (missing.length > 0) {
			// Throw so the cron run is recorded as failed.
			throw new Error(`Missing Worker secrets: ${missing.join(', ')}`);
		}

		await runPipeline({
			channel,
			pages,
			spotify: {
				clientId: env.SPOTIFY_CLIENT_ID,
				clientSecret: env.SPOTIFY_CLIENT_SECRET,
			},
			refreshToken: env.SPOTIFY_REFRESH_TOKEN,
			playlistId: env.SPOTIFY_PLAYLIST_ID,
			match: (title, candidates) => matchWithClef(env.AI, title, candidates),
			state: env.STATE ? kvState(env.STATE, env.SPOTIFY_PLAYLIST_ID) : undefined,
		});
	},

	async fetch(_request: Request): Promise<Response> {
		return new Response('youtube2playlist worker — waiting for cron. See scheduled logs via `cf observability tail`.');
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