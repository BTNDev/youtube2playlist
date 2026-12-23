/**
 * Throwaway debug helper for a single YouTube title.
 *
 * Usage:
 *   npm run debug:match -- "Saving Face - Dependence (feat. Chris Gallagher)"
 *
 * Prints the exact Spotify query, structured fallback (if used), every
 * candidate with its score, and the final match decision. Loads the real .env via --env-file.
 */
import { stringScore, matchTrack } from '../src/lib/match.ts';
import { retrieveCandidates, searchQuery } from '../src/lib/pipeline.ts';
import { getAppToken } from '../src/lib/spotify.ts';

async function main(): Promise<void> {
	const title = process.argv[2] ?? 'Saving Face - Dependence (feat. Chris Gallagher of DXWNSIDES)';
	const query = searchQuery(title);
	const token = await getAppToken({
		clientId: process.env.SPOTIFY_CLIENT_ID!,
		clientSecret: process.env.SPOTIFY_CLIENT_SECRET!,
	});
	console.log({ title, query });

	const retrieval = await retrieveCandidates(token, title);
	console.log({
		candidateCount: retrieval.candidates.length,
		fallbackQuery: retrieval.fallbackQuery ?? null,
	});
	for (const [i, candidate] of retrieval.candidates.entries()) {
		console.log(
			`${i + 1}. score=${stringScore(title, candidate).toFixed(3)} | ${candidate.artists.join(', ')} — ${candidate.name} | ${candidate.uri}`,
		);
	}
	console.log('match:', matchTrack(title, retrieval.candidates));
}

main().catch((err: unknown) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
});