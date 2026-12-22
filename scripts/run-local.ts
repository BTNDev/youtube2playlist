/**
 * Plain Node runner for the rewritten pipeline — no Cloudflare tooling.
 *
 * Usage:
 *   npm run local                 # dry run: read YouTube/Spotify, add nothing
 *   npm run local -- --limit 3    # process only the first 3 videos
 *   npm run local -- --position 12 # insert new tracks at playlist index 12
 *   npm run local -- --write      # actually add matched tracks to the playlist
 *
 * Loads the real .env through `tsx --env-file=.env`; no dotenv package or
 * Wrangler is involved. Without a Workers AI binding, matching uses the
 * existing string-based fallback.
 */

import { matchTrack } from '../lib/match.ts';
import { DEFAULT_CHANNEL, parseInsertPosition, runPipeline } from '../lib/pipeline.ts';
import type { PlaylistInsertionPoint } from '../lib/spotify.ts';

interface Options {
	write: boolean;
	limit: number;
	position?: number;
	before?: string;
	after?: string;
}

function parseArgs(argv: string[]): Options {
	let write = false;
	let limit = Number.POSITIVE_INFINITY;
	let position: number | undefined;
	let before: string | undefined;
	let after: string | undefined;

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
		} else if (arg === '--position') {
			position = parseInsertPosition(argv[++i]);
		} else if (arg === '--before' || arg === '--after') {
			const value = argv[++i];
			if (!value) throw new Error(`${arg} requires an existing playlist track`);
			if (arg === '--before') before = value;
			else after = value;
		} else {
			throw new Error(
				`Unknown argument: ${arg}\nUsage: npm run local -- [--limit N] [--position P | --before TRACK | --after TRACK] [--write]`,
			);
		}
	}

	const anchors = [position !== undefined, before !== undefined, after !== undefined].filter(Boolean);
	if (anchors.length > 1) throw new Error('Use only one of --position, --before, or --after');

	return { write, limit, position, before, after };
}

function requiredEnv(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`Missing ${name} in .env`);
	return value;
}

async function main(): Promise<void> {
	const { write, limit, position, before, after } = parseArgs(process.argv.slice(2));
	const insertPosition = parseInsertPosition(position ?? process.env.PLAYLIST_INSERT_POSITION);
	const insertionPoint: PlaylistInsertionPoint | undefined =
		position !== undefined || before || after
			? { position, before, after }
			: process.env.PLAYLIST_INSERT_BEFORE
				? { before: process.env.PLAYLIST_INSERT_BEFORE }
				: process.env.PLAYLIST_INSERT_AFTER
					? { after: process.env.PLAYLIST_INSERT_AFTER }
					: undefined;
	const explicitInsertion =
		position !== undefined ||
		before !== undefined ||
		after !== undefined ||
		process.env.PLAYLIST_INSERT_POSITION !== undefined ||
		process.env.PLAYLIST_INSERT_BEFORE !== undefined ||
		process.env.PLAYLIST_INSERT_AFTER !== undefined;
	const channel = process.env.YOUTUBE_CHANNEL ?? DEFAULT_CHANNEL;
	const pages = Number(process.env.YOUTUBE_PAGES ?? 1);
	if (!Number.isInteger(pages) || pages < 1) {
		throw new Error('YOUTUBE_PAGES must be a positive integer');
	}

	console.log(`Mode: ${write ? 'WRITE — matched tracks will be added' : 'dry run — no playlist writes'}`);
	console.log(`Channel: ${channel} (${pages} page(s))`);
	if (explicitInsertion) {
		console.log(`Insert position: ${insertPosition}`);
		if (insertionPoint?.before) console.log(`Insert before: ${insertionPoint.before}`);
		if (insertionPoint?.after) console.log(`Insert after: ${insertionPoint.after}`);
	} else {
		console.log('Insert mode: fill gaps between existing playlist tracks');
	}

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
		insertPosition,
		insertionPoint,
		explicitInsertion,
	});
}

main().catch((err: unknown) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
});