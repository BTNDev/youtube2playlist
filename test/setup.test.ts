import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listDeployments, nextCron, parsePlaylistId, setEnvValue, slugify } from '../scripts/lib/setup-helpers.ts';

const ID = '37i9dQZF1DXcBWIGoYBM5M';

test('parsePlaylistId accepts ids, URIs and links', () => {
	for (const input of [ID, `spotify:playlist:${ID}`, ` https://open.spotify.com/playlist/${ID}?si=abc `]) {
		assert.equal(parsePlaylistId(input), ID);
	}
	assert.equal(parsePlaylistId('https://open.spotify.com/track/abc'), undefined);
	assert.equal(parsePlaylistId(`${ID}x`), undefined);
});

test('slugify makes a Worker-safe name', () => {
	assert.equal(slugify('Dream Bound!'), 'dream-bound');
	assert.equal(slugify('日本'), '');
});

test('listDeployments marks saved channels and unmanaged Workers', () => {
	const rows = listDeployments(['a', 'b'], ['youtube2playlist', 'youtube2playlist-a', 'other']);
	assert.deepEqual(rows, [
		{ worker: 'youtube2playlist-a', name: 'a', deployed: true },
		{ worker: 'youtube2playlist-b', name: 'b', deployed: false },
		{ worker: 'youtube2playlist', deployed: true },
	]);
});

test('nextCron reuses the first free slot', () => {
	assert.equal(nextCron([]), '0 6 * * *');
	assert.equal(nextCron(['0 6 * * *', '20 6 * * *']), '10 6 * * *');
	assert.equal(nextCron([0, 10, 20, 30, 40, 50].map((m) => `${m} 6 * * *`)), '0 7 * * *');
});

test('setEnvValue replaces or appends a line', () => {
	assert.equal(setEnvValue('A=1\nB=2\n', 'A', 'x$&'), 'A=x$&\nB=2\n');
	assert.equal(setEnvValue('A=1', 'B', '2'), 'A=1\nB=2\n');
});
