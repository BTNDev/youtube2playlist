/**
 * Plain Node runner for the rewritten pipeline — no Cloudflare tooling.
 *
 * Usage:
 *   npm run local                 # dry run: read YouTube/Spotify, add nothing
 *   npm run local -- --videos 100 # process the newest 100 videos
 *   npm run local -- --all        # go back to the first upload
 *   npm run local -- --position 12 # insert new tracks at playlist index 12
 *   npm run local -- --write      # actually add matched tracks to the playlist
 *   npm run local -- --channel <name>  # a channel added by `npm run setup`
 *
 * Each run saves its output to logs/<channel>-<time>.log, and the videos with
 * no Spotify match to logs/<channel>-<time>-unmatched.txt.
 *
 * --write also records matched videos in .state.json, so songs you remove from
 * the playlist are not added again. Delete the file to forget them.
 *
 * Loads the real .env through `tsx --env-file=.env`; no dotenv package or
 * Wrangler is involved. Without a Workers AI binding, matching uses the
 * existing string-based fallback.
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { matchTrack } from '../src/lib/match.ts';
import { DEFAULT_CHANNEL, parseInsertPosition, parsePages, runPipeline, type StateStore } from '../src/lib/pipeline.ts';
import type { PlaylistInsertionPoint } from '../src/lib/spotify.ts';

function fileState(path: string, playlistId: string): StateStore {
	const readAll = async (): Promise<Record<string, Record<string, string>>> => {
		try {
			return JSON.parse(await readFile(path, 'utf8'));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
			throw error;
		}
	};
	return {
		load: async () => (await readAll())[playlistId] ?? {},
		save: async (videos) => {
			const all = await readAll();
			all[playlistId] = videos;
			await writeFile(path, JSON.stringify(all, null, 2) + '\n', 'utf8');
		},
	};
}

interface Options {
	write: boolean;
	limit: number;
	position?: number;
	before?: string;
	after?: string;
	channel?: string;
	all: boolean;
}

/** Point the run at a channel from channels.json and its playlist. The Spotify
 * login in .env is newer than the copy in .env.<name>, so it wins. */
async function useChannel(name: string): Promise<void> {
	const channels = JSON.parse(await readFile('channels.json', 'utf8').catch(() => '{}'));
	if (!channels[name]) {
		throw new Error(`Unknown channel "${name}". Saved: ${Object.keys(channels).join(', ') || 'none, run `npm run setup`'}`);
	}
	const env = parseEnv(await readFile(`.env.${name}`, 'utf8'));
	for (const [key, value] of Object.entries(env)) process.env[key] ||= value;
	process.env.SPOTIFY_PLAYLIST_ID = env.SPOTIFY_PLAYLIST_ID;
	process.env.YOUTUBE_CHANNEL = channels[name].channelId;
}

function parseArgs(argv: string[]): Options {
	let write = false;
	let limit = Number.POSITIVE_INFINITY;
	let position: number | undefined;
	let before: string | undefined;
	let after: string | undefined;
	let channel: string | undefined;
	let all = false;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--write') {
			write = true;
		} else if (arg === '--channel') {
			channel = argv[++i];
			if (!channel) throw new Error('--channel requires a name from channels.json');
		} else if (arg === '--all') {
			all = true;
		} else if (arg === '--videos' || arg === '--limit') {
			const value = Number(argv[++i]);
			if (!Number.isInteger(value) || value < 1) {
				throw new Error(`${arg} requires a positive integer`);
			}
			limit = value;
		} else if (arg === '--position') {
			const value = argv[++i];
			if (value === undefined) throw new Error('--position requires a number');
			position = parseInsertPosition(value);
		} else if (arg === '--before' || arg === '--after') {
			const value = argv[++i];
			if (!value) throw new Error(`${arg} requires an existing playlist track`);
			if (arg === '--before') before = value;
			else after = value;
		} else {
			throw new Error(
				`Unknown argument: ${arg}\nUsage: npm run local -- [--channel NAME] [--videos N | --all] [--position P | --before TRACK | --after TRACK] [--write]`,
			);
		}
	}

	const anchors = [position !== undefined, before !== undefined, after !== undefined].filter(Boolean);
	if (anchors.length > 1) throw new Error('Use only one of --position, --before, or --after');

	return { write, limit, position, before, after, channel, all };
}

function requiredEnv(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`Missing ${name} in .env`);
	return value;
}

/** Set once a run starts; written line by line so a stopped run keeps them. */
let logPath: string | undefined;

function log(message: string): void {
	console.log(message);
	if (logPath) appendFileSync(logPath, `${message}\n`);
}

async function main(): Promise<void> {
	const options = parseArgs(process.argv.slice(2));
	const { write, limit, position, before, after } = options;
	if (options.channel) await useChannel(options.channel);
	const insertPosition = parseInsertPosition(position);
	const insertionPoint: PlaylistInsertionPoint | undefined =
		position !== undefined || before || after ? { position, before, after } : undefined;
	const explicitInsertion = position !== undefined || before !== undefined || after !== undefined;
	const channel = process.env.YOUTUBE_CHANNEL ?? DEFAULT_CHANNEL;
	// A requested depth decides how many pages are needed.
	const pages = options.all || limit !== Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : parsePages(process.env.YOUTUBE_PAGES);
	if (options.all && limit !== Number.POSITIVE_INFINITY) throw new Error('Use only one of --videos or --all');

	mkdirSync('logs', { recursive: true });
	const time = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
	const base = `logs/${options.channel ?? 'default'}-${time}`;
	logPath = `${base}.log`;
	const unmatchedPath = `${base}-unmatched.txt`;
	let unmatched = 0;

	log(`Mode: ${write ? 'WRITE — matched tracks will be added' : 'dry run — no playlist writes'}`);
	const depth = options.all ? 'all videos' : Number.isFinite(limit) ? `newest ${limit} videos` : `${pages} page(s)`;
	log(`Channel: ${channel} (${depth})`);
	if (explicitInsertion) {
		log(`Insert position: ${insertPosition}`);
		if (insertionPoint?.before) log(`Insert before: ${insertionPoint.before}`);
		if (insertionPoint?.after) log(`Insert after: ${insertionPoint.after}`);
	} else {
		log('Insert mode: fill gaps between existing playlist tracks');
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
		state: fileState('.state.json', requiredEnv('SPOTIFY_PLAYLIST_ID')),
		match: async (title, candidates) => matchTrack(title, candidates),
		dryRun: !write,
		limit,
		insertPosition,
		insertionPoint,
		explicitInsertion,
		log,
		onUnmatched: (video) => {
			unmatched++;
			appendFileSync(unmatchedPath, `${video.title}\thttps://youtu.be/${video.id}\n`);
		},
	}).finally(() => {
		log(`\nLog saved to ${logPath}`);
		if (unmatched > 0) log(`${unmatched} unmatched video(s) saved to ${unmatchedPath}`);
	});
}

main().catch((err: unknown) => {
	const message = err instanceof Error ? err.message : String(err);
	console.error(message);
	if (logPath) appendFileSync(logPath, `${message}\n`);
	process.exit(1);
});