/**
 * Core channel-videos fetching logic.
 *
 * Runtime-agnostic: works in Node and in Cloudflare Workers (workerd).
 * No process/console dependencies — returns structured data.
 */

import { Innertube, Log } from 'youtubei.js';

// Parser warnings about unknown page elements are noise; keep errors.
Log.setLevel(Log.Level.ERROR);

const CHANNEL_ID_RE = /^UC[\w-]{22}$/;

export interface VideoRow {
	id: string;
	title: string;
	duration: string;
	views: string;
	published: string;
}

export interface ChannelVideos {
	/** Resolved UC... channel id */
	channelId: string;
	channelTitle: string;
	videos: VideoRow[];
	hasMore: boolean;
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

	// First part is usually view count, second is publish age (Videos tab).
	// Sometimes YouTube returns the channel name + featured text instead of views.
	const views = parts[0] ?? '';
	const published = parts[1] ?? '';

	return { id, title, duration, views, published };
}

export interface ResolvedChannel {
	channelId: string;
	channelTitle: string;
}

/** Resolve a channel name/handle/id to its canonical UC... id and title. */
export async function resolveChannelId(channelArg: string): Promise<ResolvedChannel> {
	const yt = await createInnertube();
	const channel = await resolveChannel(yt, channelArg);
	const channelId: string | undefined = CHANNEL_ID_RE.test(channelArg)
		? channelArg
		: channel.channelId ?? channel.header?.id ?? channel.metadata?.external_id;
	if (!channelId || !CHANNEL_ID_RE.test(channelId)) {
		throw new Error(`Could not resolve a channel id for "${channelArg}"`);
	}
	return {
		channelId,
		channelTitle: channel.metadata?.title ?? '',
	};
}

function createInnertube(): Promise<Innertube> {
	// Wrap fetch in an arrow so `this` stays bound (workerd throws
	// "Illegal invocation" when youtubei.js calls its stored fetch reference)
	return Innertube.create({
		// The player script is only needed to play or download videos, and
		// analysing it cost about half of a run's CPU time.
		retrieve_player: false,
		fetch: (input: any, init?: any) => fetch(input, init),
	});
}

/** Resolve a channel id or @handle/name to an Innertube Channel. */
async function resolveChannel(yt: Innertube, arg: string): Promise<any> {
	if (CHANNEL_ID_RE.test(arg)) {
		return await yt.getChannel(arg);
	}

	const handle = arg.startsWith('@') ? arg : `@${arg}`;
	const endpoint: any = await yt.resolveURL(`https://www.youtube.com/${handle}`);
	const channelId: string | undefined = endpoint?.payload?.browseId;
	if (channelId) {
		return await yt.getChannel(channelId);
	}
	throw new Error(`No channel found for "${arg}"`);
}

/** The channel's video count as YouTube words it, such as "2,755 videos". It
 * can be a little higher than what the uploads list returns. */
export async function getVideoCount(channelArg: string): Promise<string | undefined> {
	const yt = await createInnertube();
	const about: any = await (await resolveChannel(yt, channelArg)).getAbout();
	return about?.metadata?.video_count;
}

/**
 * Fetch videos from a YouTube channel, paginated.
 * @param channelArg UC... channel id, or @handle / channel name
 * @param pages number of result pages to fetch (~30 videos per page)
 * @param maxVideos stop requesting pages once this many videos are collected
 */
export async function fetchChannelVideos(
	channelArg: string,
	pages = 1,
	maxVideos = Number.POSITIVE_INFINITY,
): Promise<ChannelVideos> {
	const yt = await createInnertube();
	const channel = await resolveChannel(yt, channelArg);

	const channelId: string = CHANNEL_ID_RE.test(channelArg)
		? channelArg
		: channel.channelId ?? channelArg;
	const channelTitle: string = channel.metadata?.title ?? '';

	let feed: any = await channel.getVideos();
	const videos: VideoRow[] = [];
	let page = 1;
	let more = true;
	while (page <= pages && more) {
		const rows = feed.videos.map(parseVideo).filter((r: VideoRow | null) => r !== null) as VideoRow[];
		videos.push(...rows);
		more = feed.has_continuation;
		if (videos.length >= maxVideos) break;
		if (more && page < pages) {
			// getContinuation() returns a new feed with the next page of videos
			feed = await feed.getContinuation();
		}
		page++;
	}

	return { channelId, channelTitle, videos, hasMore: more };
}
