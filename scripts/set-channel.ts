/**
 * Resolve a YouTube channel name/@handle/id and save its canonical UC... id
 * as YOUTUBE_CHANNEL in .env.
 *
 * Usage:
 *   npm run channel:set -- Dreambound
 *   npm run channel:set -- @Dreambound
 *   npm run channel:set -- UCXuqSBlHAE6Xw-yeJA0Tunw
 */

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { resolveChannelId } from '../src/lib/fetch.ts';

const ENV_PATH = resolve(process.cwd(), '.env');
const EXAMPLE_ENV_PATH = resolve(process.cwd(), '.env.example');

export function setEnvValue(contents: string, key: string, value: string): string {
	const line = `${key}=${value}`;
	const assignment = new RegExp(`^(\\s*(?:export\\s+)?${key}\\s*=).*$`, 'm');
	if (assignment.test(contents)) {
		return contents.replace(assignment, `$1${value}`);
	}
	const separator = contents.length === 0 || contents.endsWith('\n') ? '' : '\n';
	return `${contents}${separator}${line}\n`;
}

async function loadEnvTemplate(): Promise<string> {
	try {
		return await readFile(ENV_PATH, 'utf8');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		return await readFile(EXAMPLE_ENV_PATH, 'utf8');
	}
}

async function main(): Promise<void> {
	const input = process.argv.slice(2).join(' ').trim();
	if (!input) {
		throw new Error('Usage: npm run channel:set -- <channel-name|@handle|UC...>');
	}

	const { channelId, channelTitle } = await resolveChannelId(input);
	const env = await loadEnvTemplate();
	await writeFile(ENV_PATH, setEnvValue(env, 'YOUTUBE_CHANNEL', channelId), {
		encoding: 'utf8',
		mode: 0o600,
	});

	console.log(`Channel: ${channelTitle || input}`);
	console.log(`Saved YOUTUBE_CHANNEL=${channelId} to ${ENV_PATH}`);
	console.log('The deployed Worker reads cloudflare.config.ts: update YOUTUBE_CHANNEL there and redeploy.');
}

main().catch((err: unknown) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
});