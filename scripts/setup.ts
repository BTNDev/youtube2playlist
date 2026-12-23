/**
 * Interactive setup in three sections: Spotify login, Cloudflare login, and
 * channels and playlists.
 *
 * Usage:
 *   npm run setup
 *
 * Each channel is deployed as its own Worker (`cf deploy --mode <name>`).
 * Writes the Spotify login to .env, channels to channels.json (read by
 * cloudflare.config.ts) and one gitignored .env.<name> secrets file per channel.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseEnv } from 'node:util';
import { getVideoCount, resolveChannelId, type ResolvedChannel } from '../src/lib/fetch.ts';
import { createPlaylist, getPlaylistTrackItems, refreshUserToken, type SpotifyConfig } from '../src/lib/spotify.ts';
import {
	listDeployments,
	nextCron,
	parsePlaylistId,
	setEnvValue,
	slugify,
	WORKER_PREFIX,
	type Deployment,
} from './lib/setup-helpers.ts';
import { spotifyLogin } from './lib/spotify-login.ts';

interface Channel {
	channelId: string;
	title: string;
	cron: string;
}

interface Spotify {
	config: SpotifyConfig;
	refreshToken: string;
	accessToken: string;
}

const CHANNELS_PATH = 'channels.json';

function readChannels(): Record<string, Channel> {
	return existsSync(CHANNELS_PATH) ? JSON.parse(readFileSync(CHANNELS_PATH, 'utf8')) : {};
}

function saveChannels(channels: Record<string, Channel>): void {
	writeFileSync(CHANNELS_PATH, JSON.stringify(channels, null, '\t') + '\n');
}

function readEnv(path: string): Record<string, string | undefined> {
	return existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {};
}

function writeSecrets(name: string, spotify: Spotify, playlistId: string): void {
	const path = `.env.${name}`;
	const lines = [
		`SPOTIFY_CLIENT_ID=${spotify.config.clientId}`,
		`SPOTIFY_CLIENT_SECRET=${spotify.config.clientSecret}`,
		`SPOTIFY_REFRESH_TOKEN=${spotify.refreshToken}`,
		`SPOTIFY_PLAYLIST_ID=${playlistId}`,
	];
	writeFileSync(path, lines.join('\n') + '\n', { mode: 0o600 });
	// `mode` only applies to new files.
	chmodSync(path, 0o600);
}

/** Ask until there is an answer. `shown` hides secret defaults. */
async function ask(question: string, fallback?: string, shown = fallback): Promise<string> {
	// One interface per question, so child processes get the terminal to themselves.
	const rl = createInterface({ input: process.stdin, output: process.stdout });
	try {
		for (;;) {
			const answer = (await rl.question(`${question}${shown ? ` [${shown}]` : ''}: `)).trim() || fallback;
			if (answer) return answer;
		}
	} finally {
		rl.close();
	}
}

async function confirm(question: string, fallback: 'y' | 'n' = 'y'): Promise<boolean> {
	return /^y(es)?$/i.test(await ask(`${question} (y/n)`, fallback));
}

function cf(args: string[]): boolean {
	return spawnSync('npx', ['cf', ...args], { stdio: 'inherit' }).status === 0;
}

// `cf` is slow to start, so its answers are kept until setup changes them.
let knownAccount: string | undefined;
let knownWorkers: string[] | undefined;

/** The Cloudflare email when logged in. `whoami` exits 0 even when logged out,
 * so read its answer. */
function cloudflareAccount(): string | undefined {
	return (knownAccount ??= fetchCloudflareAccount());
}

function fetchCloudflareAccount(): string | undefined {
	const { stdout } = spawnSync('npx', ['cf', 'auth', 'whoami', '--json'], { encoding: 'utf8' });
	try {
		const answer = JSON.parse(stdout) as { authenticated: boolean; email?: string };
		return answer.authenticated ? (answer.email ?? 'logged in') : undefined;
	} catch {
		return undefined;
	}
}

/** The saved Spotify login, checked against Spotify. */
async function checkSpotify(): Promise<{ spotify?: Spotify; status: string }> {
	const first = Object.keys(readChannels())[0];
	const env = { ...(first ? readEnv(`.env.${first}`) : {}), ...readEnv('.env') };
	const config = { clientId: env.SPOTIFY_CLIENT_ID ?? '', clientSecret: env.SPOTIFY_CLIENT_SECRET ?? '' };
	const refreshToken = env.SPOTIFY_REFRESH_TOKEN;
	if (!config.clientId || !config.clientSecret || !refreshToken) return { status: 'not logged in' };
	try {
		const { accessToken } = await refreshUserToken(config, refreshToken);
		return { spotify: { config, refreshToken, accessToken }, status: 'logged in' };
	} catch (error) {
		return { status: `login not working: ${error instanceof Error ? error.message : String(error)}` };
	}
}

async function loginSpotify(): Promise<Spotify> {
	const env = readEnv('.env');
	console.log('Create an app at https://developer.spotify.com/dashboard if you have none.');
	const config: SpotifyConfig = {
		clientId: await ask('Client ID', env.SPOTIFY_CLIENT_ID),
		clientSecret: await ask('Client secret', env.SPOTIFY_CLIENT_SECRET, env.SPOTIFY_CLIENT_SECRET && 'keep current'),
	};
	const refreshToken = await spotifyLogin(config);
	const { accessToken } = await refreshUserToken(config, refreshToken);

	let contents = existsSync('.env') ? readFileSync('.env', 'utf8') : '';
	contents = setEnvValue(contents, 'SPOTIFY_CLIENT_ID', config.clientId);
	contents = setEnvValue(contents, 'SPOTIFY_CLIENT_SECRET', config.clientSecret);
	contents = setEnvValue(contents, 'SPOTIFY_REFRESH_TOKEN', refreshToken);
	writeFileSync('.env', contents, { mode: 0o600 });
	console.log('✓ Spotify login saved to .env');
	return { config, refreshToken, accessToken };
}

async function askChannel(): Promise<ResolvedChannel> {
	for (;;) {
		const input = await ask('YouTube channel (@handle or UC... id)');
		try {
			const channel = await resolveChannelId(input);
			console.log(`  ✓ ${channel.channelTitle} (${channel.channelId})`);
			return channel;
		} catch (error) {
			console.log(`  ✗ ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}

async function askPlaylist(accessToken: string, suggestedName: string): Promise<string> {
	for (;;) {
		const input = await ask('Spotify playlist (link or id, or "new" to create one)');
		if (input.toLowerCase() === 'new') {
			const name = await ask('Playlist name', suggestedName);
			const isPublic = await confirm('Make it public?', 'n');
			try {
				const created = await createPlaylist(accessToken, name, isPublic);
				console.log(`  ✓ created https://open.spotify.com/playlist/${created}`);
				return created;
			} catch (error) {
				console.log(`  ✗ ${error instanceof Error ? error.message : String(error)}`);
				continue;
			}
		}
		const id = parsePlaylistId(input);
		if (!id) {
			console.log('  ✗ Not a playlist link or id');
			continue;
		}
		try {
			await getPlaylistTrackItems(accessToken, id, 1);
			console.log('  ✓ playlist found');
			return id;
		} catch (error) {
			console.log(`  ✗ ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}

/** Workers on the account, or undefined when they cannot be listed. */
function deployedWorkers(): string[] | undefined {
	return (knownWorkers ??= fetchWorkers());
}

function fetchWorkers(): string[] | undefined {
	const { stdout } = spawnSync(
		'npx',
		['cf', 'workers', 'scripts', 'search', '--name', WORKER_PREFIX, '--per-page', '100'],
		{ encoding: 'utf8' },
	);
	try {
		return (JSON.parse(stdout) as { script_name: string }[]).map((script) => script.script_name);
	} catch {
		return undefined;
	}
}

function showDeployments(): Deployment[] {
	const channels = readChannels();
	const workers = deployedWorkers();
	const rows = listDeployments(Object.keys(channels), workers ?? []);

	console.log('\n— Deployments —');
	if (!workers) console.log('Could not list the Workers on Cloudflare; showing saved channels only.');
	if (rows.length === 0) console.log('None yet.');
	rows.forEach((row, i) => {
		const channel = row.name ? channels[row.name] : undefined;
		const status = !workers ? 'unknown' : row.deployed ? 'deployed' : 'not deployed';
		const detail = channel ? `${channel.title}, cron "${channel.cron}" (UTC)` : 'not created by setup';
		console.log(`  ${i + 1}. ${row.worker} — ${detail} [${status}]`);
	});
	return rows;
}

function deploy(name: string): boolean {
	const ok = cf(['deploy', '--mode', name, '--secrets-file', `.env.${name}`]);
	const worker = `${WORKER_PREFIX}-${name}`;
	if (!ok) console.log(`✗ Deploy failed for ${worker}`);
	else if (knownWorkers && !knownWorkers.includes(worker)) knownWorkers.push(worker);
	return ok;
}

async function addChannel(spotify: Spotify): Promise<void> {
	const channels = readChannels();
	const { channelId, channelTitle } = await askChannel();

	let name = '';
	for (;;) {
		name = slugify(await ask('Short name (part of the Worker name)', slugify(channelTitle) || undefined));
		if (name && !channels[name] && name !== 'example' && name !== 'production') break;
		console.log('  ✗ That name is taken or reserved');
	}
	const playlistId = await askPlaylist(spotify.accessToken, channelTitle || name);
	const cron = nextCron(Object.values(channels).map((channel) => channel.cron));

	writeSecrets(name, spotify, playlistId);
	saveChannels({ ...channels, [name]: { channelId, title: channelTitle, cron } });

	if (await confirm(`Deploy ${WORKER_PREFIX}-${name} now? Each run adds tracks to the playlist`)) deploy(name);
}

async function deleteDeployment(rows: Deployment[]): Promise<void> {
	if (rows.length === 0) return;
	const row = rows[Number(await ask('Number to delete (0 to cancel)', '0')) - 1];
	if (!row) return;
	if (!(await confirm(`Delete ${row.worker}? The playlist is not touched`, 'n'))) return;

	if (row.deployed && !cf(['workers', 'delete', row.worker, '--force'])) {
		console.log('✗ Delete failed, nothing was removed locally');
		return;
	}
	knownWorkers = knownWorkers?.filter((worker) => worker !== row.worker);
	if (row.name) {
		const channels = readChannels();
		delete channels[row.name];
		saveChannels(channels);
		rmSync(`.env.${row.name}`, { force: true });
	}
	console.log(`✓ Deleted ${row.worker}`);
}

/** Run one channel on this machine, as far back as asked. */
async function runLocally(): Promise<void> {
	const names = Object.keys(readChannels());
	if (names.length === 0) return console.log('Add a channel first.');
	names.forEach((name, i) => console.log(`  ${i + 1}. ${name}`));
	const name = names[Number(await ask('Channel to run (0 to cancel)', '0')) - 1];
	if (!name) return;
	const total = await getVideoCount(readChannels()[name].channelId).catch(() => undefined);
	if (total) console.log(`  This channel has ${total}.`);
	let depth: string[] | undefined;
	while (!depth) {
		const answer = (await ask('How many of the newest videos? A number, or "all" to go back to the start', '30')).toLowerCase();
		if (answer === 'all') depth = ['--all'];
		else if (/^[1-9]\d*$/.test(answer)) depth = ['--videos', answer];
	}
	const write = await confirm('Add matches to the playlist? Answer n for a dry run', 'n');

	spawnSync(
		'npx',
		['tsx', '--env-file-if-exists=.env', 'scripts/run-local.ts', '--channel', name, ...depth, ...(write ? ['--write'] : [])],
		{ stdio: 'inherit' },
	);
}

/** Deploy every saved channel again with the current Spotify login. */
async function redeployAll(spotify: Spotify): Promise<void> {
	for (const name of Object.keys(readChannels())) {
		console.log(`\n${WORKER_PREFIX}-${name}`);
		const playlistId = readEnv(`.env.${name}`).SPOTIFY_PLAYLIST_ID ?? (await askPlaylist(spotify.accessToken, name));
		writeSecrets(name, spotify, playlistId);
		deploy(name);
	}
}

async function spotifySection(): Promise<void> {
	for (;;) {
		const { status } = await checkSpotify();
		console.log(`\n— Spotify auth — ${status}`);
		if ((await ask('[l]og in or renew, [b]ack', 'b')).toLowerCase() !== 'l') return;
		const spotify = await loginSpotify();
		// Deployed Workers keep the old login until they are deployed again.
		if (
			Object.keys(readChannels()).length > 0 &&
			cloudflareAccount() &&
			(await confirm('Redeploy all channels with this login now?'))
		) {
			await redeployAll(spotify);
		}
	}
}

async function cloudflareSection(): Promise<void> {
	for (;;) {
		const account = cloudflareAccount();
		console.log(`\n— Cloudflare auth — ${account ?? 'not logged in'}`);
		const action = (await ask('[l]og in or switch account, log [o]ut, [b]ack', 'b')).toLowerCase();
		if (action === 'l') cf(['auth', 'login']);
		else if (action === 'o') {
			if (!(await confirm('Log out of Cloudflare on this machine?', 'n'))) continue;
			cf(['auth', 'logout']);
		} else return;
		// The account may have changed, and with it the Workers.
		knownAccount = knownWorkers = undefined;
	}
}

async function channelSection(): Promise<void> {
	for (;;) {
		const rows = showDeployments();
		const action = (await ask('\n[a]dd, [d]elete, [r]edeploy all, run [l]ocally, [b]ack', 'b')).toLowerCase();
		if ((action === 'a' || action === 'd' || action === 'r') && !cloudflareAccount()) {
			console.log('Log in under Cloudflare auth first.');
		} else if (action === 'd') await deleteDeployment(rows);
		else if (action === 'l') await runLocally();
		else if (action === 'a' || action === 'r') {
			const { spotify, status } = await checkSpotify();
			if (!spotify) console.log(`Spotify: ${status}. Log in under Spotify auth first.`);
			else if (action === 'a') await addChannel(spotify);
			else await redeployAll(spotify);
		} else return;
	}
}

async function main(): Promise<void> {
	if (!process.stdin.isTTY) throw new Error('Run `npm run setup` in an interactive terminal.');

	const sections = [spotifySection, cloudflareSection, channelSection];
	for (;;) {
		const { status } = await checkSpotify();
		const count = Object.keys(readChannels()).length;
		console.log('\nyoutube2playlist setup');
		console.log(`  1. Spotify auth — ${status}`);
		// Only show what is already known: asking would delay the menu.
		console.log(`  2. Cloudflare auth${knownAccount ? ` — ${knownAccount}` : ''}`);
		console.log(`  3. Channels and playlists — ${count} saved`);
		const choice = (await ask('\nChoose 1-3 or [q]uit', 'q')).toLowerCase();
		if (choice === 'q') return;
		try {
			await sections[Number(choice) - 1]?.();
		} catch (error) {
			console.log(error instanceof Error ? error.message : String(error));
		}
	}
}

main().catch((err: unknown) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
});
