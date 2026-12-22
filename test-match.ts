import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTitle, matchTrack, type SpotifyCandidate } from './lib/match.ts';

describe('cleanTitle', () => {
	test('removes official video/audio noise', () => {
		assert.equal(cleanTitle('Artist - Song Name (Official Music Video)'), 'Artist - Song Name');
		assert.equal(cleanTitle('Song Name [4K]'), 'Song Name');
		assert.equal(cleanTitle('Song Name | Official Audio'), 'Song Name');
		assert.equal(cleanTitle('Song - Lyric Video'), 'Song');
	});

	test('preserves meaningful collaboration words', () => {
		assert.equal(cleanTitle('Artist & Friend - Song Name'), 'Artist & Friend - Song Name');
		assert.equal(cleanTitle('Artist x Other - Song Name'), 'Artist x Other - Song Name');
	});

	test('removes featuring credits', () => {
		assert.equal(cleanTitle('Artist - Song ft. Other Artist'), 'Artist - Song');
		assert.equal(
			cleanTitle('Saving Face - Dependence (feat. Chris Gallagher of DXWNSIDES)'),
			'Saving Face - Dependence',
		);
		assert.equal(cleanTitle('Artist - Song (feat. Other)'), 'Artist - Song');
		assert.equal(cleanTitle('Artist - Song (with Someone)'), 'Artist - Song');
		assert.equal(cleanTitle('Artist - Song [ft. X]'), 'Artist - Song');
	});
});

describe('matchTrack', () => {
	const candidates: SpotifyCandidate[] = [
		{ uri: 'a', name: 'Song Name', artists: ['Artist'] },
		{ uri: 'b', name: 'Completely Different', artists: ['Someone Else'] },
	];

	test('picks the best matching candidate', () => {
		const match = matchTrack('Artist - Song Name (Official Music Video)', candidates);
		assert.equal(match?.track.uri, 'a');
		assert.equal(match?.score, 1);
	});

	test('returns null for an unrelated title', () => {
		assert.equal(matchTrack('Totally Unrelated Podcast Episode 12', candidates), null);
	});

	test('rejects the same song by the wrong artist', () => {
		const wrongArtist: SpotifyCandidate[] = [
			{ uri: 'c', name: 'Song Name', artists: ['Cover Band'] },
		];
		assert.equal(matchTrack('Artist - Song Name', wrongArtist), null);
	});

	test('tolerates small spelling differences', () => {
		const misspelled: SpotifyCandidate[] = [
			{ uri: 'd', name: 'Dependance', artists: ['Saving Face', 'Chris Gallagher'] },
			{ uri: 'e', name: 'Paradoxon', artists: ['Feedback zenekar'] },
		];
		const match = matchTrack(
			'Saving Face - Dependence (feat. Chris Gallagher of DXWNSIDES)',
			misspelled,
		);
		assert.equal(match?.track.uri, 'd');
		assert.ok(match && match.score >= 0.65);
	});
});
