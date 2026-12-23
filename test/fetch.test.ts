import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fetchChannelVideos } from '../src/lib/fetch.ts';
import { loadFixture, replayFetch } from './helpers/youtube-replay.ts';

describe('recorded YouTube responses', () => {
	test('reads all 3 pages of the Dreambound channel', async (t) => {
		const fixture = loadFixture('test/fixtures/youtube-dreambound-3p.json.gz');
		t.mock.method(globalThis, 'fetch', replayFetch(fixture));

		const result = await fetchChannelVideos(fixture.channel, fixture.pages);

		assert.equal(result.channelTitle, 'Dreambound');
		assert.equal(result.videos.length, 90);
		assert.equal(new Set(result.videos.map((video) => video.id)).size, 90);
		assert.ok(result.videos.every((video) => video.title && /^\d+(:\d{2})+$/.test(video.duration)));
		assert.equal(result.hasMore, true);
	});
});
