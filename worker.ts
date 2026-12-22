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
 *   SPOTIFY_REFRESH_TOKEN                   (secret — from one-time `node auth.ts` login)
 *   SPOTIFY_PLAYLIST_ID                     (var or secret)
 *
 * Without the Spotify credentials the worker still fetches videos and runs
 * the matching demo on mock candidates.
 */

import { fetchChannelVideos } from './lib/fetch.ts';
import { cleanTitle, matchWithClef, type SpotifyCandidate } from './lib/match.ts';
import { getAppToken, searchTracks, refreshUserToken, getPlaylistTracks, addTracksToPlaylist } from './lib/spotify.ts';

export default {
	async scheduled(controller: ScheduledController, env: any, ctx: ExecutionContext): Promise<void> {
		const channel = env.YOUTUBE_CHANNEL ?? 'UCXuqSBlHAE6Xw-yeJA0Tunw';
		const pages = Number(env.YOUTUBE_PAGES ?? 1);

		console.log(`[cron ${controller.cron}] fetching videos for ${channel} (${pages} page/s)`);
		const result = await fetchChannelVideos(channel, pages);
		console.log(`Channel: ${result.channelTitle} (${result.channelId}) — ${result.videos.length} videos`);

		const spotifyReady = Boolean(env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET && env.SPOTIFY_REFRESH_TOKEN && env.SPOTIFY_PLAYLIST_ID);
		if (!spotifyReady) {
			console.log('Spotify credentials not set — running matching demo with mock candidates.\n');
			await demoMatching(env, result.videos.slice(0, 3));
			return;
		}

		await runPipeline(env, result.videos);
	},

	async fetch(request: Request): Promise<Response> {
		return new Response('youtube2playlist worker — waiting for cron. See scheduled logs via `wrangler tail`.');
	},
};

/** Full pipeline: search each video title, match via Clef, add new tracks. */
async function runPipeline(env: any, videos: any[]): Promise<void> {
	const config = { clientId: env.SPOTIFY_CLIENT_ID, clientSecret: env.SPOTIFY_CLIENT_SECRET };
	const playlistId = env.SPOTIFY_PLAYLIST_ID;

	// Search with the app-only token (no user login needed)
	const appToken = await getAppToken(config);

	// User token for playlist edits (refreshed every run)
	const userTokens = await refreshUserToken(config, env.SPOTIFY_REFRESH_TOKEN);
	// NOTE: if Spotify rotates the refresh token, update the stored secret.
	// (For a confidential app it usually stays stable across refreshes.)

	const existing = new Set(await getPlaylistTracks(userTokens.accessToken, playlistId));
	console.log(`Playlist currently has ${existing.size} tracks\n`);

	let added = 0;
	let skipped = 0;

	for (const video of videos) {
		const query = cleanTitle(video.title);
		const candidates: SpotifyCandidate[] = await searchTracks(appToken, query, 10);
		if (candidates.length === 0) {
			console.log(`∅ no search results: "${video.title}"`);
			skipped++;
			continue;
		}

		const match = await matchWithClef(env.AI, video.title, candidates);
		if (!match) {
			console.log(`∅ not on Spotify: "${video.title}"`);
			skipped++;
			continue;
		}
		if (existing.has(match.track.uri)) {
			console.log(`= already in playlist: ${match.track.artists.join(', ')} — ${match.track.name}`);
			continue;
		}

		await addTracksToPlaylist(userTokens.accessToken, playlistId, [match.track.uri]);
		existing.add(match.track.uri);
		added++;
		console.log(`+ added (${match.score.toFixed(2)}): ${match.track.artists.join(', ')} — ${match.track.name}  ← "${video.title}"`);
	}

	console.log(`\nDone: ${added} added, ${skipped} not found, ${videos.length - added - skipped} already present`);
}

/** Demo without Spotify: mock candidates, proves the matching pipeline. */
async function demoMatching(env: any, videos: any[]): Promise<void> {
	for (const video of videos) {
		const cleaned = cleanTitle(video.title);
		const title = cleaned.split(/\s+-\s+/).pop() ?? cleaned;
		const artist = cleaned.split(/\s+-\s+/).length > 1 ? cleaned.split(/\s+-\s+/)[0] : 'Unknown Artist';

		const candidates: SpotifyCandidate[] = [
			{ uri: `demo:${video.id}:match`, name: title, artists: [artist] },
			{ uri: `demo:${video.id}:decoy`, name: 'Never Gonna Give You Up', artists: ['Rick Astley'] },
		];

		const probe = video === videos[2] ? 'zzzz qqqq xxxx not a song vvvv' : video.title;
		const match = await matchWithClef(env.AI, probe, candidates);
		console.log(
			`"${video.title}"\n  cleaned: "${cleaned}"\n  match: ${
				match ? `${match.track.artists.join(', ')} — ${match.track.name} (score ${match.score.toFixed(3)})` : 'NOT ON SPOTIFY'
			}`,
		);
	}
}
