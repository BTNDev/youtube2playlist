/**
 * Record the YouTube responses for a channel as a test fixture.
 *
 * Usage: npx tsx scripts/record-youtube.ts <channel id> <pages> <output.json.gz>
 */

import { writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { fetchChannelVideos } from '../src/lib/fetch.ts';
import { parsePages } from '../src/lib/pipeline.ts';
import { requestKey, type YoutubeFixture } from '../test/helpers/youtube-replay.ts';

/** Visitor ids, tracking data and playback URLs (which contain the caller's IP
 * address); the parser does not need them. */
const PRIVATE_KEYS = new Set([
	'responseContext',
	'visitorData',
	'trackingParams',
	'clickTrackingParams',
	'loggingContext',
	'watchEndpointSupportedOnesieConfig',
]);

async function main(): Promise<void> {
	const [channel, pagesArg, output] = process.argv.slice(2);
	if (!channel || !output) throw new Error('Usage: record-youtube.ts <channel id> <pages> <output.json.gz>');
	const fixture: YoutubeFixture = {
		channel,
		pages: parsePages(pagesArg),
		recordedAt: new Date().toISOString(),
		responses: {},
	};

	const liveFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		const key = await requestKey(request);
		const response = await liveFetch(request);
		if (new URL(request.url).pathname.startsWith('/youtubei/')) {
			if (!response.ok) throw new Error(`${response.status} for ${key}`);
			const text = await response.clone().text();
			fixture.responses[key] = JSON.parse(text, (name, value) => (PRIVATE_KEYS.has(name) ? undefined : value));
		}
		return response;
	};

	const result = await fetchChannelVideos(channel, fixture.pages);
	const json = JSON.stringify(fixture);
	if (/[?&]ip=|%3Fip%3D|%26ip%3D/i.test(json)) {
		throw new Error('A recorded response still contains an IP address; not writing the fixture');
	}
	await writeFile(output, gzipSync(json));
	console.log(`Recorded ${Object.keys(fixture.responses).length} responses, ${result.videos.length} videos → ${output}`);
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});
