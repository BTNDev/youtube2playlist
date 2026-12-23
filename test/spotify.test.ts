import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { planGapInsertions, resolveInsertionPoint } from '../src/lib/pipeline.ts';
import { addTracksToPlaylist, getPlaylistTrackItems, refreshUserToken, searchTracks } from '../src/lib/spotify.ts';
import { json, withFetch } from './helpers/fetch-mock.ts';

describe('spotify client', () => {
	test('keeps real playlist positions across entries without track data', async (t) => {
		const track = (uri: string) => ({ uri, name: uri, artists: [] });
		const tracks = await withFetch(
			t,
			() => json({ items: [{ item: track('a') }, { item: null }, { track: track('b') }], next: null }),
			() => getPlaylistTrackItems('token', 'playlist'),
		);
		assert.deepEqual(tracks.map((t) => [t.uri, t.position]), [['a', 0], ['b', 2]]);
		assert.deepEqual(planGapInsertions(['x', 'b'], tracks), [{ uris: ['x'], position: 2 }]);
		assert.equal(resolveInsertionPoint({ after: 'b' }, tracks), 3);
	});

	test('retries a rate-limited request', async (t) => {
		let calls = 0;
		await withFetch(
			t,
			() => (++calls === 1 ? json({}, 429, { 'Retry-After': '0' }) : json({ tracks: { items: [] } })),
			() => searchTracks('token', 'q'),
		);
		assert.equal(calls, 2);
	});

	test('does not repeat a write that may already have been applied', async (t) => {
		let calls = 0;
		await assert.rejects(
			withFetch(t, () => (calls++, json({}, 502)), () => addTracksToPlaylist('token', 'playlist', ['a'])),
		);
		assert.equal(calls, 1);
	});

	test('explains an expired refresh token', async (t) => {
		await assert.rejects(
			withFetch(
				t,
				() => json({ error: 'invalid_grant' }, 400),
				() => refreshUserToken({ clientId: 'i', clientSecret: 's' }, 'r'),
			),
			/npm run auth/,
		);
	});
});
