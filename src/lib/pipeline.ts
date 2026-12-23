/**
 * Runtime-agnostic pipeline shared by the Worker and the local Node runner.
 *
 * The caller supplies credentials, the matching strategy, and whether writes
 * are enabled. Everything else — fetching, Spotify auth, playlist dedupe,
 * search, matching, and reporting — lives here so the two entry points cannot
 * drift apart.
 */

import { fetchChannelVideos } from './fetch.ts';
import {
	buildTrackIdentityMap,
	cleanTitle,
	matchTrack,
	normalizeText,
	parseTitle,
	trackIdentityKey,
	type MatchResult,
	type SpotifyCandidate,
} from './match.ts';
import {
	addTracksToPlaylist,
	getAppToken,
	getPlaylistTrackItems,
	refreshUserToken,
	searchTracks,
	type PlaylistInsertionPoint,
	type PlaylistTrack,
	type SpotifyConfig,
} from './spotify.ts';

export const DEFAULT_CHANNEL = 'UCXuqSBlHAE6Xw-yeJA0Tunw';
const SEARCH_RESULT_LIMIT = 10; // Spotify's maximum since 2026

export interface RetrievalResult {
	query: string;
	candidates: SpotifyCandidate[];
	/** Set only when the primary query produced no plausible candidate. */
	fallbackQuery?: string;
}

/** Build alternative Spotify queries for titles where a plain
 * dash-free query still doesn't find a plausible candidate. */
export function searchQueryVariants(query: string): string[] {
	const { artists, track } = parseTitle(query);
	const title = track.replace(/[([{【][^)\]}】]*[)\]}】]/g, ' ').replace(/\s{2,}/g, ' ').trim();
	if (artists.length === 0 || !title) return [];

	const artist = artists[0];
	// The plain form helps when the title has extra text or several artists.
	const plain = `${artist} ${title}`;
	const variants = [`artist:"${artist}" track:"${title}"`];
	if (plain !== searchQuery(query)) variants.push(plain);
	return variants;
}

/** Turn a cleaned "Artist - Title" string into the query sent to Spotify.
 * The dash is a title convention, not Spotify query syntax, and can make
 * Spotify's search return unrelated tracks. */
export function searchQuery(videoTitle: string): string {
	return cleanTitle(videoTitle)
		.replace(/\s+[-–—]\s+/g, ' ')
		.replace(/\s{2,}/g, ' ')
		.trim();
}

function hasPlausibleCandidate(videoTitle: string, candidates: SpotifyCandidate[]): boolean {
	// A same-named song by someone else must not stop the fallback searches.
	return matchTrack(videoTitle, candidates) !== null;
}

/** Find an exact "artist title" match in the playlist before spending Spotify
 * search and AI requests. Deliberately strict: a false hit would skip a new
 * song for good, while a miss only costs one search. */
export function findExistingPlaylistTrack(
	videoTitle: string,
	playlist: PlaylistTrack[],
): PlaylistTrack | undefined {
	const wanted = normalizeText(cleanTitle(videoTitle));
	if (!wanted) return undefined;
	return playlist.find((track) =>
		[track.artists.join(' '), track.artists[0] ?? ''].some(
			(artists) => artists !== '' && normalizeText(cleanTitle(`${artists} - ${track.name}`)) === wanted,
		),
	);
}

/** Search Spotify, falling back to dash-free/structured queries only when the
 * primary query has no candidate close enough to be worth matching. */
export async function retrieveCandidates(
	token: string,
	videoTitle: string,
	limit = SEARCH_RESULT_LIMIT,
): Promise<RetrievalResult> {
	const query = searchQuery(videoTitle);
	if (!query) return { query, candidates: [] };

	let candidates = await searchTracks(token, query, limit);
	if (hasPlausibleCandidate(videoTitle, candidates)) return { query, candidates };

	let fallbackQuery: string | undefined;
	for (const variant of searchQueryVariants(cleanTitle(videoTitle))) {
		const more = await searchTracks(token, variant, limit);
		fallbackQuery = variant;
		const seen = new Set(candidates.map((candidate) => candidate.uri));
		candidates = [...candidates, ...more.filter((candidate) => !seen.has(candidate.uri))];
		if (hasPlausibleCandidate(videoTitle, candidates)) break;
	}

	return { query, candidates, fallbackQuery };
}

export function parseInsertPosition(raw: string | number | undefined): number {
	const position = raw === undefined ? 0 : String(raw).trim() === '' ? NaN : Number(raw);
	if (!Number.isInteger(position) || position < 0) {
		throw new Error('Playlist insert position must be a non-negative integer');
	}
	return position;
}

export interface PlannedInsertion {
	uris: string[];
	position: number;
}

export interface GapInsertionPlan {
	insertions: PlannedInsertion[];
	/** New tracks whose surrounding playlist anchors conflict, so no safe
	 * insertion point exists. These are reported rather than guessed. */
	unplaced: string[];
}

/** Plan how to merge fetched tracks into the playlist using tracks already
 * present as anchors. For each run of missing tracks, the nearest existing
 * tracks before/after it in the fetched order provide the insertion point.
 *
 * Real playlists often contain a few manually reordered tracks, so one
 * inversion must not push the whole backfill to the top. Gaps with valid
 * neighbours are placed between them; gaps whose neighbouring anchors are
 * out of order are reported separately. Insertions are returned bottom-up so
 * earlier indices do not shift later planned insertions. */
export function planGapInsertionsDetailed(
	sequence: string[],
	playlist: PlaylistTrack[],
	fallbackPosition = 0,
): GapInsertionPlan {
	const positionByUri = new Map<string, number>();
	for (let i = 0; i < playlist.length; i++) {
		if (!positionByUri.has(playlist[i].uri)) positionByUri.set(playlist[i].uri, playlist[i].position ?? i);
	}

	// YouTube can contain the same track twice; only insert the first match.
	const seen = new Set<string>();
	const orderedUris = sequence.filter((uri) => {
		if (seen.has(uri)) return false;
		seen.add(uri);
		return true;
	});
	const newUris = orderedUris.filter((uri) => !positionByUri.has(uri));
	if (newUris.length === 0) return { insertions: [], unplaced: [] };

	const anchors = orderedUris.filter((uri) => positionByUri.has(uri));
	if (anchors.length === 0) {
		return { insertions: [{ uris: newUris, position: fallbackPosition }], unplaced: [] };
	}

	const insertions: (PlannedInsertion & { order: number })[] = [];
	const unplaced: string[] = [];
	let gap: string[] = [];
	let order = 0;
	let previousAnchor: string | undefined;

	const planGap = (nextAnchor: string | undefined) => {
		if (gap.length === 0) return;
		const previousPosition = previousAnchor !== undefined ? positionByUri.get(previousAnchor) : undefined;
		const nextPosition = nextAnchor !== undefined ? positionByUri.get(nextAnchor) : undefined;

		let position: number | undefined;
		if (previousPosition === undefined && nextPosition !== undefined) {
			position = nextPosition;
		} else if (previousPosition !== undefined && nextPosition === undefined) {
			position = previousPosition + 1;
		} else if (previousPosition !== undefined && nextPosition !== undefined && previousPosition < nextPosition) {
			position = previousPosition + 1;
		}

		if (position === undefined) {
			unplaced.push(...gap);
		} else {
			insertions.push({ uris: gap, position, order: order++ });
		}
		gap = [];
	};

	for (const uri of orderedUris) {
		if (positionByUri.has(uri)) {
			planGap(uri);
			previousAnchor = uri;
		} else {
			gap.push(uri);
		}
	}
	planGap(undefined);

	// Insert lower down first. For equal positions, later gaps go first so
	// the final left-to-right order still matches the fetched order.
	insertions.sort((a, b) => b.position - a.position || b.order - a.order);
	return {
		insertions: insertions.map(({ uris, position }) => ({ uris, position })),
		unplaced,
	};
}

export function planGapInsertions(
	sequence: string[],
	playlist: PlaylistTrack[],
	fallbackPosition = 0,
): PlannedInsertion[] {
	return planGapInsertionsDetailed(sequence, playlist, fallbackPosition).insertions;
}

function normalizeTrackKey(value: string): string {
	return normalizeText(value.replace(/[([{][^)\]}]*[)\]}]/g, ''));
}

/** Resolve a playlist anchor to a zero-based insertion index. Throws when the
 * anchor is missing or ambiguous — better to stop than silently move songs. */
export function resolveInsertionPoint(
	point: PlaylistInsertionPoint,
	tracks: PlaylistTrack[],
): number {
	if (point.position !== undefined) return parseInsertPosition(point.position);

	const query = point.after ?? point.before;
	if (!query) throw new Error('Specify --position, --before, or --after');

	const needle = normalizeTrackKey(query);
	const matches = tracks
		.map((track, index) => ({ track, index }))
		.filter(({ track }) => {
			const title = normalizeTrackKey(track.name);
			const artistTitle = normalizeTrackKey(`${track.artists.join(' ')} ${track.name}`);
			return title === needle || artistTitle === needle;
		});

	if (matches.length === 0) throw new Error(`Playlist anchor not found: "${query}"`);
	if (matches.length > 1) {
		const choices = matches
			.map(({ track }) => `${track.artists.join(', ')} — ${track.name} (${track.uri})`)
			.join('\n');
		throw new Error(`Playlist anchor is ambiguous: "${query}"\n${choices}`);
	}

	return (matches[0].track.position ?? matches[0].index) + (point.after ? 1 : 0);
}

/** Remembers which track each video was matched to, so that a song the user
 * removes from the playlist is not added again. */
export interface StateStore {
	load(): Promise<Record<string, string>>;
	save(videos: Record<string, string>): Promise<void>;
}

// Large enough for a backfill of a whole channel.
const STATE_LIMIT = 10_000;

export function parsePages(raw: string | number | undefined): number {
	const pages = Number(raw ?? 1);
	if (!Number.isInteger(pages) || pages < 1) {
		throw new Error('YOUTUBE_PAGES must be a positive integer');
	}
	return pages;
}

export interface PipelineOptions {
	channel: string;
	pages: number;
	spotify: SpotifyConfig;
	refreshToken: string;
	playlistId: string;
	/** Runtime-specific matcher: Clef in the Worker, string matching locally. */
	match: (videoTitle: string, candidates: SpotifyCandidate[]) => Promise<MatchResult | null>;
	/** Zero-based playlist position for new tracks. Defaults to 0 (newest first). */
	insertPosition?: number;
	/** Insert before/after an existing track. Use "Artist - Title" (or the
	 * track title alone); resolved against the playlist at runtime.
	 * When omitted, the pipeline fills gaps between existing playlist tracks
	 * using the fetched order (the default for backfills). */
	insertionPoint?: PlaylistInsertionPoint;
	/** Explicit position/anchor supplied by the caller. When false (the
	 * default), tracks are inserted into gaps next to existing playlist
	 * neighbours rather than all at one position. */
	explicitInsertion?: boolean;
	/** Report additions without writing to Spotify (local default). */
	dryRun?: boolean;
	/** Maximum videos to process after fetching. */
	limit?: number;
	log?: (message: string) => void;
	/** Called for each video that got no Spotify track, as soon as it is known. */
	onUnmatched?: (video: { id: string; title: string }) => void;
	state?: StateStore;
	/** Replaceable for tests. */
	fetchVideos?: typeof fetchChannelVideos;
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
		insertPosition = 0,
		insertionPoint,
		explicitInsertion = false,
		limit = Number.POSITIVE_INFINITY,
		log = console.log,
		onUnmatched,
		state,
		fetchVideos = fetchChannelVideos,
	} = options;

	const position = parseInsertPosition(insertPosition);

	// Infinity means: go on until `limit` videos or the start of the channel.
	const maxPages = pages === Number.POSITIVE_INFINITY ? pages : parsePages(pages);
	const result = await fetchVideos(channel, maxPages, limit);
	if (result.videos.length === 0) {
		throw new Error(`No videos found for "${channel}" (empty channel, or YouTube changed its page format)`);
	}
	const videos = result.videos.slice(0, limit);
	log(`Channel: ${result.channelTitle} (${result.channelId}) — ${result.videos.length} videos`);
	log(`Processing ${videos.length} video(s)\n`);

	// App token for search; user token for playlist reads/writes.
	const appToken = await getAppToken(spotify);
	const userTokens = await refreshUserToken(spotify, refreshToken);
	const existingTracks = await getPlaylistTrackItems(userTokens.accessToken, playlistId);
	// Dedupe by artist/title, not just URI: Spotify has multiple releases (and
	// therefore multiple URIs) for the same song, which used to slip past the
	// URI check and get added again on a later run.
	const knownIdentities = buildTrackIdentityMap(existingTracks);
	log(`Fetched ${existingTracks.length} playlist track(s) for duplicate checks\n`);
	const known = state ? await state.load() : {};
	const playlistUris = new Set(existingTracks.map((track) => track.uri));
	const resolved: Record<string, string> = {};

	let insertionPosition = position;
	if (insertionPoint) {
		insertionPosition = resolveInsertionPoint(insertionPoint, existingTracks);
	}

	let added = 0;
	let skipped = 0;
	let alreadyPresent = 0;
	const matchedUris: string[] = [];
	// All matched tracks in channel order, including ones already in the
	// playlist. Existing tracks act as anchors for gap-filling backfills.
	const matchedSequence: string[] = [];
	const matchedTitles: string[] = [];

	let failed = 0;
	let firstError: unknown;

	for (const video of videos) {
		const knownUri = known[video.id];
		if (knownUri) {
			if (playlistUris.has(knownUri)) {
				matchedSequence.push(knownUri);
				matchedTitles.push(video.title);
				alreadyPresent++;
			} else {
				log(`- removed from playlist earlier, not re-adding: "${video.title}"`);
				skipped++;
			}
			continue;
		}

		// If the cleaned video title clearly matches a track in the fetched
		// playlist window, reuse that anchor and skip the Spotify search and
		// AI match entirely.
		const existing = findExistingPlaylistTrack(video.title, existingTracks);
		if (existing) {
			matchedSequence.push(existing.uri);
			matchedTitles.push(video.title);
			resolved[video.id] = existing.uri;
			log(`= already in playlist: ${existing.artists.join(', ')} — ${existing.name}`);
			alreadyPresent++;
			continue;
		}

		let retrieval: RetrievalResult;
		try {
			retrieval = await retrieveCandidates(appToken, video.title);
		} catch (error) {
			failed++;
			firstError ??= error;
			onUnmatched?.(video);
			log(`✗ search failed: "${video.title}": ${error instanceof Error ? error.message : String(error)}`);
			// Still rate limited after retries: write what we have and stop.
			if ((error as { status?: number }).status === 429) break;
			continue;
		}
		if (retrieval.fallbackQuery) {
			log(`↻ fallback query: "${retrieval.query}" → "${retrieval.fallbackQuery}"`);
		}
		const candidates = retrieval.candidates;
		if (candidates.length === 0) {
			log(`∅ no search results: "${video.title}"`);
			onUnmatched?.(video);
			skipped++;
			continue;
		}

		const candidate = await match(video.title, candidates);
		if (!candidate) {
			log(`∅ not on Spotify: "${video.title}"`);
			onUnmatched?.(video);
			skipped++;
			continue;
		}

		const label = `${candidate.track.artists.join(', ')} — ${candidate.track.name}`;
		const title = video.title;
		const identity = trackIdentityKey(candidate.track);
		const canonicalUri = knownIdentities.get(identity);
		if (canonicalUri) {
			matchedSequence.push(canonicalUri);
			matchedTitles.push(title);
			resolved[video.id] = canonicalUri;
			log(`= already in playlist: ${label}`);
			alreadyPresent++;
			continue;
		}

		// Remember this release as canonical so another Spotify release of the
		// same song later in this same run is skipped too.
		knownIdentities.set(identity, candidate.track.uri);
		matchedUris.push(candidate.track.uri);
		matchedSequence.push(candidate.track.uri);
		matchedTitles.push(title);
		resolved[video.id] = candidate.track.uri;
		if (dryRun) {
			log(`+ would add (${candidate.score.toFixed(2)}): ${label}  ← "${video.title}"`);
		} else {
			log(`+ queued (${candidate.score.toFixed(2)}): ${label}  ← "${video.title}"`);
		}
		added++;
	}

	const gapPlan: GapInsertionPlan = explicitInsertion
		? { insertions: matchedUris.length > 0 ? [{ uris: matchedUris, position: insertionPosition }] : [], unplaced: [] }
		: planGapInsertionsDetailed(matchedSequence, existingTracks, insertionPosition);
	const insertionPlans = gapPlan.insertions;

	if (dryRun) {
		for (const plan of insertionPlans) {
			log(`→ would insert ${plan.uris.length} track(s) at position ${plan.position}`);
		}
	} else {
		for (const plan of insertionPlans) {
			await addTracksToPlaylist(userTokens.accessToken, playlistId, plan.uris, plan.position);
		}
	}

	if (gapPlan.unplaced.length > 0) {
		const unplacedSet = new Set(gapPlan.unplaced);
		const labels = matchedSequence
			.map((uri, index) => ({ uri, index }))
			.filter(({ uri }) => unplacedSet.has(uri))
			.map(({ index }) => matchedTitles[index])
			.filter((title): title is string => Boolean(title));
		log(
			`\n⚠ could not place ${gapPlan.unplaced.length} track(s) because their neighbouring playlist anchors are out of order; use --position/--before/--after to place them manually.`,
		);
		for (const title of labels) log(`  - ${title}`);
	}

	if (state && !dryRun) {
		// Unplaced tracks were not added, so they must be tried again.
		const unplaced = new Set(gapPlan.unplaced);
		const entries = Object.entries({ ...known, ...resolved }).filter(
			([videoId, uri]) => known[videoId] !== undefined || !unplaced.has(uri),
		);
		await state.save(Object.fromEntries(entries.slice(-STATE_LIMIT)));
	}

	const verb = dryRun ? 'would be added' : 'added';
	log(`\nDone: ${added} ${verb}, ${skipped} not found, ${alreadyPresent} already present`);
	if (dryRun) log('Run again with --write to apply these additions.');
	if (failed > 0) {
		throw new Error(`${failed} video(s) could not be searched; the rest were processed`, { cause: firstError });
	}

	return { fetched: result.videos.length, processed: videos.length, added, skipped, alreadyPresent };
}