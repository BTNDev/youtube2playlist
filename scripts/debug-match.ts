/**
 * Throwaway debug helper for a single YouTube title.
 *
 * Usage:
 *   npm run debug:match -- "Saving Face - Dependence (feat. Chris Gallagher)"
 *
 * Prints the cleaned Spotify search query, every candidate with its score,
 * and the final match decision. Loads the real .env via --env-file.
 */
import { getAppToken, searchTracks } from '../lib/spotify.ts';
import { cleanTitle, stringScore, matchTrack } from '../lib/match.ts';

async function main(): Promise<void> {
	const title = process.argv[2] ?? 'Saving Face - Dependence (feat. Chris Gallagher of DXWNSIDES)';
	const query = cleanTitle(title);
	const token = await getAppToken({
		clientId: process.env.SPOTIFY_CLIENT_ID!,
		clientSecret: process.env.SPOTIFY_CLIENT_SECRET!,
	});
	const candidates = await searchTracks(token, query, 20);
	console.log({ title, query, candidateCount: candidates.length });
	for (const [i, candidate] of candidates.entries()) {
		console.log(
			`${i + 1}. score=${stringScore(title, candidate).toFixed(3)} | ${candidate.artists.join(', ')} — ${candidate.name} | ${candidate.uri}`,
		);
	}
	console.log('match:', matchTrack(title, candidates));
}

main().catch((err: unknown) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
});