/**
 * CLI wrapper around src/lib/fetch.ts.
 *
 * Usage:
 *   npm run fetch -- <channel-id-or-name> [pages]
 *
 * Examples:
 *   npm run fetch -- UCXuqSBlHAE6Xw-yeJA0Tunw 3
 *   npm run fetch -- "@LofiGirl" 2
 *
 * <channel-id-or-name>: a UC... channel id, or a @handle / channel name.
 * [pages]: number of result pages to fetch (default 1, ~30 videos per page).
 */

import { fetchChannelVideos } from '../src/lib/fetch.ts';

function pad(str: string, len: number): string {
	return str.slice(0, len).padEnd(len);
}

async function main(): Promise<void> {
	const arg = process.argv[2];
	if (!arg) {
		console.error('Usage: npm run fetch -- <channel-id-or-name> [pages]');
		process.exit(1);
	}
	const pages = Math.max(1, Number(process.argv[3]) || 1);

	const result = await fetchChannelVideos(arg, pages);

	console.log(`Channel: ${result.channelTitle} (${result.channelId})`);
	console.log(`Fetched: ${result.videos.length} videos\n`);
	for (const v of result.videos) {
		console.log(`${pad(v.id, 12)} ${pad(v.duration, 8)} ${pad(v.views, 12)} ${pad(v.published, 14)} ${v.title}`);
	}
	if (result.hasMore) {
		console.log(`\n(more available — increase the pages argument)`);
	}
}

main().catch((err: unknown) => {
	console.error(err);
	process.exit(1);
});
