/**
 * Title cleanup + matching logic: find the Spotify track that matches a
 * YouTube video title — or decide it doesn't exist on Spotify.
 *
 * Two matching strategies:
 * 1. stringScore() — token/character similarity, runs anywhere (Node, workerd)
 * 2. matchWithEmbeddings() — Cloudflare Workers AI (free tier, 10k neurons/day)
 *    embeddings for semantic similarity, used in the Worker
 */

export interface SpotifyCandidate {
	uri: string;
	name: string;
	artists: string[];
}

export interface MatchResult {
	track: SpotifyCandidate;
	score: number;
}

/** Normalize an artist/title identity so different Spotify releases of the
 * same track (single vs album vs deluxe) compare equal. URI-only dedupe is
 * not enough because Spotify assigns different URIs per release. */
export function trackIdentityKey(track: Pick<SpotifyCandidate, 'name' | 'artists'>): string {
	const normalize = (value: string) =>
		value
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[\u0300-\u036f]/g, '')
			.replace(/[^a-z0-9]+/g, ' ')
			.trim();
	return `${normalize(track.name)}\u0000${normalize([...track.artists].sort().join(' '))}`;
}

/** Map each artist/title identity to the first URI already in the playlist.
 * That URI becomes the canonical anchor for gap-filling and future dedupe. */
export function buildTrackIdentityMap(
	tracks: Pick<SpotifyCandidate, 'uri' | 'name' | 'artists'>[],
): Map<string, string> {
	const identities = new Map<string, string>();
	for (const track of tracks) {
		const key = trackIdentityKey(track);
		if (!identities.has(key)) identities.set(key, track.uri);
	}
	return identities;
}

const EMBEDDING_MODEL = '@cf/baai/bge-base-en-v1.5';

// --- Title cleanup ---

const REMOVED_BRACKET_WORDS =
	/(?:official\s+)?(?:music\s+)?(?:lyric[s]?\s+)?(?:video|audio|mv|visualizer|visualiser|lyrics?)/i;

const NOISE_WORDS =
	/\b(?:4k|8k|hd|hq|mv|m\/v|lyric\s*video|full\s+album|remaster(?:ed)?(?:\s+\d{4})?|audio\s+only|high\s+quality|video\s+official|new\s+official)\b/gi;

/** Remove emoji and most non-text symbols (keep accents). */
function stripEmoji(str: string): string {
	return str.replace(
		/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{1F1E6}-\u{1F1FF}\u{2B00}-\u{2BFF}\u{200D}]/gu,
		'',
	);
}

/**
 * Clean a YouTube video title for Spotify searching.
 * "Artist - Song Name (Official Music Video) [4K]" → "Artist - Song Name"
 */
export function cleanTitle(rawTitle: string): string {
	let t = rawTitle;

	// Normalize unicode lookalikes (smart quotes, dashes)
	t = t.replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019\u02BC]/g, "'").replace(/[\u201C\u201D]/g, '"');

	// Remove bracketed noise: (Official Music Video), [4K], {MV}, (Audio)...
	t = t.replace(/[([{][^)\]}]*[)\]}]/g, (bracket) => {
		return REMOVED_BRACKET_WORDS.test(bracket) || /\d{3,4}p|[34]k|hd|hq/i.test(bracket) ? '' : bracket;
	});

	// Remove bracketed featuring credits that were kept above:
	// "Song (feat. Artist)" → "Song"
	t = t.replace(/\s*[([{]\s*(?:ft|feat|featuring|w\/|with)\.?\s+[^)\]}]*[)\]}]/gi, '');

	// Remove unbracketed featuring credits: "Song feat. Artist" → "Song"
	t = t.replace(/\s+(?:ft|feat|featuring|w\/|with)\.?\s+.*$/i, '');

	// Remove pipe-separated noise segments: "Song | Official Audio"
	// (only when the title actually has multiple segments)
	if (t.includes('|')) {
		t = t
			.split('|')
			.filter((seg) => seg.trim() !== '' && !/^(?:official\s+)?(?:audio|video|mv)$/i.test(seg.trim()))
			.join('|');
	}

	// Remove standalone noise words
	t = t.replace(NOISE_WORDS, '');

	// Trailing separators / pipes and their leftovers: "Song |" , "Song -"
	t = t.replace(/\s*[|–]\s*$/g, '').replace(/\s+-\s*$/g, '');

	t = stripEmoji(t);

	// Collapse whitespace and trim
	t = t.replace(/\s{2,}/g, ' ').trim().replace(/^[-–|:\s]+|[-–|:\s]+$/g, '');

	return t;
}

// --- String similarity (no dependencies, runs everywhere) ---

function normalizeForCompare(s: string): string {
	return s
		.toLowerCase()
		.replace(/\(.*?\)|\[.*?\]/g, '')
		.replace(/[^a-z0-9\s&]/g, ' ')
		.replace(/\s{2,}/g, ' ')
		.trim();
}

function tokenize(s: string): Set<string> {
	return new Set(normalizeForCompare(s).split(' ').filter((w) => w.length > 1));
}

/** Jaccard-style token overlap, 0..1. Near-identical tokens count as equal
 * so small title/track spelling differences (Dependence/Dependance) do not
 * cause false negatives. */
function tokenScore(a: string, b: string): number {
	const ta = [...tokenize(a)];
	const tb = [...tokenize(b)];
	if (ta.length === 0 || tb.length === 0) return 0;

	const [small, large] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
	const used = new Set<number>();
	let common = 0;

	for (const token of small) {
		let bestScore = 0;
		let bestIndex = -1;
		for (let i = 0; i < large.length; i++) {
			if (used.has(i)) continue;
			const score = levenshteinScore(token, large[i]);
			if (score > bestScore) {
				bestScore = score;
				bestIndex = i;
			}
		}
		if (bestScore >= 0.8 && bestIndex >= 0) {
			used.add(bestIndex);
			common++;
		}
	}

	return common / Math.min(ta.length, tb.length);
}

/** Levenshtein distance normalized to 0..1 similarity. Small strings only. */
function levenshteinScore(a: string, b: string): number {
	const s = normalizeForCompare(a);
	const t = normalizeForCompare(b);
	if (!s || !t) return 0;
	const m = s.length;
	const n = t.length;
	const prev = new Array<number>(n + 1);
	const curr = new Array<number>(n + 1);
	for (let j = 0; j <= n; j++) prev[j] = j;
	for (let i = 1; i <= m; i++) {
		curr[0] = i;
		for (let j = 1; j <= n; j++) {
			curr[j] = Math.min(
				prev[j] + 1, // deletion
				curr[j - 1] + 1, // insertion
				prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1), // substitution
			);
		}
		for (let j = 0; j <= n; j++) prev[j] = curr[j];
	}
	return 1 - prev[n] / Math.max(m, n);
}

/** Compare a video title against a candidate "artists - track name" string. */
export function stringScore(videoTitle: string, candidate: SpotifyCandidate): number {
	const candidateStr = `${candidate.artists.join(' ')} ${candidate.name}`;
	return 0.6 * tokenScore(videoTitle, candidateStr) + 0.4 * levenshteinScore(videoTitle, candidateStr);
}

/**
 * Best-effort local match without AI. Returns the best candidate if its
 * score reaches the threshold, else null ("probably not on Spotify").
 */
export function matchTrack(
	videoTitle: string,
	candidates: SpotifyCandidate[],
	threshold = 0.65,
): MatchResult | null {
	let best: MatchResult | null = null;
	for (const c of candidates) {
		const score = stringScore(videoTitle, c);
		if (!best || score > best.score) best = { track: c, score };
	}
	if (!best || best.score < threshold) return null;
	return best;
}

// --- Cloudflare Clef decision-model matching (free Workers AI tier) ---

const CLEF_MODEL_ID = '@cf/cloudflare/clef';
const CLEF_NOT_FOUND = 'not_on_spotify';

interface ClefBinding {
	run(
		model: string,
		inputs: Record<string, unknown>,
	): Promise<Record<string, any>>;
}

/**
 * Match via Clef, Cloudflare's decision model (free Workers AI tier).
 * We hand it the cleaned video title + the Spotify candidates as the "state",
 * and ask one typed choice question: which result is the same track —
 * or "not_on_spotify" if none is. Clef returns a probability per option,
 * so "doesn't exist on Spotify" is a first-class answer, not a threshold guess.
 *
 * Falls back to string matching if the AI binding is unavailable or errors.
 */
export async function matchWithClef(
	ai: ClefBinding | undefined,
	videoTitle: string,
	candidates: SpotifyCandidate[],
	threshold = 0.5,
): Promise<MatchResult | null> {
	if (!ai || candidates.length === 0) {
		return matchTrack(videoTitle, candidates);
	}

	const cleaned = cleanTitle(videoTitle);

	const state =
		`YouTube video title: "${cleaned}"\n\nSpotify search results:\n` +
		candidates.map((c, i) => `${i}: ${c.artists.join(', ')} — ${c.name}`).join('\n');

	const criteria: Record<string, string> = {};
	candidates.forEach((c, i) => {
		criteria[String(i)] = `Result ${i}: ${c.artists.join(', ')} — ${c.name}`;
	});
	criteria[CLEF_NOT_FOUND] =
		'None of the results is the same song/track as the YouTube video (covers, different songs with similar titles, or the track not being on Spotify)';

	try {
		const res = await ai.run(CLEF_MODEL_ID, {
			model: 'clef',
			state,
			questions: {
				match: {
					type: 'choice',
					instructions: 'Which Spotify search result is the same track as the YouTube video title?',
					criteria,
				},
			},
		});

		const answer = res?.answers?.match;
		// Docs: chosen option with per-option probabilities. Handle both shapes.
		const probabilities: Record<string, number> | undefined =
			answer?.probabilities ?? answer?.options ?? undefined;

		if (probabilities) {
				let bestOption = '';
				let bestScore = -1;
				for (const [opt, p] of Object.entries(probabilities)) {
					if (typeof p === 'number' && p > bestScore) {
						bestScore = p;
						bestOption = opt;
				}
			}
			if (bestOption === CLEF_NOT_FOUND || bestScore < threshold) return null;
				const idx = Number(bestOption);
				if (Number.isInteger(idx) && candidates[idx]) {
						return { track: candidates[idx], score: bestScore };
				}
				return null;
		}

		// No probabilities shape — maybe a direct chosen option string
		const chosen: unknown = answer?.value ?? answer?.option ?? answer;
		if (typeof chosen === 'string') {
				if (chosen === CLEF_NOT_FOUND) return null;
				const idx = Number(chosen);
				if (Number.isInteger(idx) && candidates[idx]) {
					return { track: candidates[idx], score: 1 };
			}
		}

		console.error('Unexpected Clef answer shape, falling back:', JSON.stringify(answer));
	} catch (err) {
		console.error('Clef failed, falling back to string matching:', err);
	}
	return matchTrack(videoTitle, candidates);
}

// --- Cloudflare Workers AI embeddings matching ---

interface AIBinding {
	run(model: string, inputs: { text: string[] }): Promise<{ data: number[][] }>;
}

function cosine(a: number[], b: number[]): number {
	let dot = 0;
	let na = 0;
	let nb = 0;
	for (let i = 0; i < a.length; i++) {
		dot += a[i] * b[i];
		na += a[i] * a[i];
		nb += b[i] * b[i];
	}
	if (na === 0 || nb === 0) return 0;
	return dot / Math.sqrt(na * nb);
}

/**
 * Semantic match via Workers AI embeddings (free tier).
 * Embeds the cleaned video title and each candidate as "artists - track",
 * picks the highest cosine similarity. Below threshold → null (not on Spotify).
 * Falls back to string matching if the AI binding is unavailable.
 */
export async function matchWithEmbeddings(
	ai: AIBinding | undefined,
	videoTitle: string,
	candidates: SpotifyCandidate[],
	threshold = 0.75,
): Promise<MatchResult | null> {
	if (!ai || candidates.length === 0) {
		return matchTrack(videoTitle, candidates);
	}

	const query = cleanTitle(videoTitle);
	const candidateStrs = candidates.map((c) => cleanTitle(`${c.artists.join(' ')} - ${c.name}`));

	try {
		const [queryEmb, candEmb] = await Promise.all([
			ai.run(EMBEDDING_MODEL, { text: [query] }),
			ai.run(EMBEDDING_MODEL, { text: candidateStrs }),
		]);

		const q = queryEmb.data[0];
		let best: MatchResult | null = null;
		for (let i = 0; i < candidates.length; i++) {
			const score = cosine(q, candEmb.data[i]);
			if (!best || score > best.score) best = { track: candidates[i], score };
		}
		if (!best || best.score < threshold) return null;
		return best;
	} catch (err) {
		console.error('Workers AI embeddings failed, falling back to string matching:', err);
		return matchTrack(videoTitle, candidates);
	}
}
