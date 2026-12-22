/**
 * Plain Node runner for the rewritten pipeline — no Cloudflare tooling.
 *
 * Usage:
 *   npm run local                 # dry run: read YouTube/Spotify, add nothing
 *   npm run local -- --limit 3    # process only the first 3 videos
 *   npm run local -- --write      # actually add matched tracks to the playlist
 *
 * Loads the real .env through `tsx --env-file=.env`; no dotenv package or
 * Wrangler is involved. Without a Workers AI binding, matching uses the
 * existing string-based fallback.
 */

import { matchTrack } from '../lib/match.ts';
import { DEFAULT_CHANNEL, runPipeline } from '../lib/pipeline.ts';

interface Options {
	write: boolean;
	limit: number;
}

function parseArgs(argv: string[]): Options {
	let write = false;
	let limit = Number.POSITIVE_INFINITY;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--write') {
			write = true;
		} else if (arg === '--limit') {
			const value = Number(argv[++i]);
			if (!Number.isInteger(value) || value < 1) {
				throw new Error('--limit requires a positive integer');
			}
			limit = value;
		} else {
			throw new Error(`Unknown argument: ${arg}\nUsage: npm run local -- [--limit N] [--write]`);
		}
	}

	return { write, limit };
}

function requiredEnv(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`Missing ${name} in .env`);
	return value;
}

async function main(): Promise<void> {
	const { write, limit } = parseArgs(process.argv.slice(2));
	const channel = process.env.YOUTUBE_CHANNEL ?? DEFAULT_CHANNEL;
	const pages = Number(process.env.YOUTUBE_PAGES ?? 1);
	if (!Number.isInteger(pages) || pages < 1) {
		throw new Error('YOUTUBE_PAGES must be a positive integer');
	}

	console.log(`Mode: ${write ? 'WRITE — matched tracks will be added' : 'dry run — no playlist writes'}`);
	console.log(`Channel: ${channel} (${pages} page(s))`);

	await runPipeline({
		channel,
		pages,
		spotify: {
			clientId: requiredEnv('SPOTIFY_CLIENT_ID'),
			clientSecret: requiredEnv('SPOTIFY_CLIENT_SECRET'),
		},
		refreshToken: requiredEnv('SPOTIFY_REFRESH_TOKEN'),
		playlistId: requiredEnv('SPOTIFY_PLAYLIST_ID'),
		match: async (title, candidates) => matchTrack(title, candidates),
		dryRun: !write,
		limit,
	});
}

main().catch((err: unknown) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
});