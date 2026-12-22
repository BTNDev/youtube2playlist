/**
 * fetch-videos.ts
 *
 * Fetch videos from a YouTube channel (paginated) using YouTube.js
 * (youtubei.js), the successor of the deprecated yt-channel-info package.
 *
 * Usage:
 *   node fetch-videos.ts <channel-id-or-name> [pages]
 *
 * Examples:
 *   node fetch-videos.ts UCXuqSBlHAE6Xw-yeJA0Tunw 3
 *   node fetch-videos.ts "@LofiGirl" 2
 *
 * <channel-id-or-name>: a UC... channel id, or a @handle / channel name.
 * [pages]: number of result pages to fetch (default 1, ~30 videos per page).
 *
 * Runs directly with Node.js (v22+) — no transpiling needed.
 */

import { Innertube } from 'youtubei.js';

const CHANNEL_ID_RE = /^UC[\w-]{22}$/;

interface VideoRow {
	id: string;
	title: string;
	duration: string;
	views: string;
	published: string;
}

/** Parse a raw LockupView item from the channel videos feed. */
function parseVideo(v: any): VideoRow | null {
	const id: string | undefined = v.content_id;
	if (!id) return null;

	const title: string = v.metadata?.title?.text ?? '';
	const duration: string = v.content_image?.overlays
		?.flatMap((o: any) => o?.badges ?? [])
		.find((b: any) => typeof b?.text === 'string' && /^\d{1,2}:\d{2}/.test(b.text))?.text ?? '';

	const parts: string[] = v.metadata?.metadata?.metadata_rows
		?.flatMap((row: any) => row?.metadata_parts ?? [])
		.map((p: any) => p?.text?.text)
		.filter((t: any): t is string => typeof t === 'string' && t.length > 0) ?? [];

	// First part is usually view count, second is publish age (for the Videos tab).
	const views = parts[0] ?? '';
	const published = parts[1] ?? '';

	return { id, title, duration, views, published };
}

function pad(str: string, len: number): string {
	return str.slice(0, len).padEnd(len);
}

function printRows(rows: VideoRow[]): void {
	for (const r of rows) {
		console.log(`${pad(r.id, 12)} ${pad(r.duration, 8)} ${pad(r.views, 12)} ${pad(r.published, 14)} ${r.title}`);
	}
}

async function resolveChannel(yt: Innertube, arg: string): Promise<any> {
	if (CHANNEL_ID_RE.test(arg)) {
		return await yt.getChannel(arg);
	}

	// Not an id: treat as @handle (or bare name) and resolve via URL
	const handle = arg.startsWith('@') ? arg : `@${arg}`;
	console.log(`"${arg}" is not a channel id, resolving @handle...`);
	try {
		const endpoint: any = await yt.resolveURL(`https://www.youtube.com/${handle}`);
		const channelId: string | undefined = endpoint?.payload?.browseId;
		if (channelId) {
			console.log(`Resolved to channel id: ${channelId}\n`);
			return await yt.getChannel(channelId);
		}
	} catch {
		// fall through to error below
	}
	throw new Error(`No channel found for "${arg}" — try the channel ID (UC...) instead`);
}

async function main(): Promise<void> {
	const arg = process.argv[2];
	if (!arg) {
		console.error('Usage: node fetch-videos.ts <channel-id-or-name> [pages]');
		process.exit(1);
	}
	const pages = Math.max(1, Number(process.argv[3]) || 1);

	const yt = await Innertube.create();
	const channel = await resolveChannel(yt, arg);

	console.log(`Channel: ${channel.metadata?.title} (${channel.channelId})`);
	console.log(`Subscribers: ${channel.metadata?.subscribers ?? 'unknown'}\n`);

	let feed: any = await channel.getVideos();

	let allRows: VideoRow[] = [];
	let page = 1;
	let more = true;
	while (page <= pages && more) {
		const rows = feed.videos.map(parseVideo).filter((r: VideoRow | null) => r !== null) as VideoRow[];
		if (rows.length === 0 && page === 1) {
			console.log('No videos found.');
			return;
		}
		console.log(`--- Page ${page} (${rows.length} videos) ---`);
		printRows(rows);
		allRows = allRows.concat(rows);

		more = feed.has_continuation;
		if (more && page < pages) {
			// getContinuation() returns a new feed with the next page of videos
			feed = await feed.getContinuation();
		}
		page++;
	}

	if (feed.has_continuation) {
		console.log(`\n(more available — increase the pages argument)`);
	}
	console.log(`\nTotal fetched: ${allRows.length}`);
}

main().catch((err: unknown) => {
	console.error(err);
	process.exit(1);
});
