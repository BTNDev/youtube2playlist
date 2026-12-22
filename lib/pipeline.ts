/**
 * Runtime-agnostic pipeline shared by the Worker and the local Node runner.
 *
 * The caller supplies credentials, the matching strategy, and whether writes
 * are enabled. Everything else — fetching, Spotify auth, playlist dedupe,
 * search, matching, and reporting — lives here so the two entry points cannot
 * drift apart.
 */

import { fetchChannelVideos } from './fetch.ts';
import { cleanTitle, type MatchResult, type SpotifyCandidate } from './match.ts';
import {
	addTracksToPlaylist,
	getAppToken,
	getPlaylistTracks,
	refreshUserToken,
	searchTracks,
	type SpotifyConfig,
} from './spotify.ts';

export const DEFAULT_CHANNEL = 'UCXuqSBlHAE6Xw-yeJA0Tunw';
const SEARCH_RESULT_LIMIT = 20;

export interface PipelineOptions {
	channel: string;
	pages: number;
	spotify: SpotifyConfig;
	refreshToken: string;
	playlistId: string;
	/** Runtime-specific matcher: Clef in the Worker, string matching locally. */
	match: (videoTitle: string, candidates: SpotifyCandidate[]) => Promise<MatchResult | null>;
	/** Report additions without writing to Spotify (local default). */
	dryRun?: boolean;
	/** Maximum videos to process after fetching. */
	limit?: number;
	log?: (message: string) => void;
}

export interface PipelineResult {
	fetched: number;
	processed: number;
	added: number;
	skipped: number;
	alreadyPresent: number;
}

export async function runPipeline(options: PipelineOptions): Promise<PipelineResult> {
	const {
		channel,
		pages,
		spotify,
		refreshToken,
		playlistId,
		match,
		dryRun = false,
		limit = Number.POSITIVE_INFINITY,
		log = console.log,
	} = options;

	const result = await fetchChannelVideos(channel, pages);
	const videos = result.videos.slice(0, limit);
	log(`Channel: ${result.channelTitle} (${result.channelId}) — ${result.videos.length} videos`);
	log(`Processing ${videos.length} video(s)\n`);

	// App token for search; user token for playlist reads/writes.
	const appToken = await getAppToken(spotify);
	const userTokens = await refreshUserToken(spotify, refreshToken);
	const knownUris = new Set(await getPlaylistTracks(userTokens.accessToken, playlistId));
	log(`Playlist currently has ${knownUris.size} tracks\n`);

	let added = 0;
	let skipped = 0;
	let alreadyPresent = 0;

	for (const video of videos) {
		const query = cleanTitle(video.title);
		const candidates = query ? await searchTracks(appToken, query, SEARCH_RESULT_LIMIT) : [];
		if (candidates.length === 0) {
			log(`∅ no search results: "${video.title}"`);
			skipped++;
			continue;
		}

		const candidate = await match(video.title, candidates);
		if (!candidate) {
			log(`∅ not on Spotify: "${video.title}"`);
			skipped++;
			continue;
		}

		const label = `${candidate.track.artists.join(', ')} — ${candidate.track.name}`;
		if (knownUris.has(candidate.track.uri)) {
			log(`= already in playlist: ${label}`);
			alreadyPresent++;
			continue;
		}

		if (dryRun) {
			log(`+ would add (${candidate.score.toFixed(2)}): ${label}  ← "${video.title}"`);
		} else {
			await addTracksToPlaylist(userTokens.accessToken, playlistId, [candidate.track.uri]);
			log(`+ added (${candidate.score.toFixed(2)}): ${label}  ← "${video.title}"`);
		}
		knownUris.add(candidate.track.uri);
		added++;
	}

	const verb = dryRun ? 'would be added' : 'added';
	log(`\nDone: ${added} ${verb}, ${skipped} not found, ${alreadyPresent} already present`);
	if (dryRun) log('Run `npm run local -- --write` to apply these additions.');

	return { fetched: result.videos.length, processed: videos.length, added, skipped, alreadyPresent };
}