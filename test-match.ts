import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTitle, matchTrack, trackIdentityKey, buildTrackIdentityMap, type SpotifyCandidate } from './lib/match.ts';
import {
	parseInsertPosition,
	planGapInsertions,
	planGapInsertionsDetailed,
	resolveInsertionPoint,
	searchQuery,
	searchQueryVariants,
	findExistingPlaylistTrack,
} from './lib/pipeline.ts';
import { addTracksToPlaylist, getPlaylistTrackItems } from './lib/spotify.ts';

describe('track identity dedupe', () => {
	test('treats different Spotify releases of the same artist and title as one track', () => {
		const existing = [
			{ uri: 'spotify:track:release-a', name: 'Miles Away', artists: ['Emery Heights'] },
		];
		const duplicateRelease = {
			uri: 'spotify:track:release-b',
			name: 'Miles Away',
			artists: ['Emery Heights'],
		};
		const index = buildTrackIdentityMap(existing);
		assert.equal(trackIdentityKey(existing[0]), trackIdentityKey(duplicateRelease));
		assert.equal(index.get(trackIdentityKey(duplicateRelease)), 'spotify:track:release-a');
	});

	test('does not merge different songs or different artists', () => {
		const base = { name: 'Song Name', artists: ['Artist'] };
		assert.notEqual(
			trackIdentityKey(base),
			trackIdentityKey({ name: 'Song Name', artists: ['Cover Band'] }),
		);
		assert.notEqual(
			trackIdentityKey(base),
			trackIdentityKey({ name: 'Other Song', artists: ['Artist'] }),
		);
	});

	test('keeps the first release as the canonical playlist URI', () => {
		const index = buildTrackIdentityMap([
			{ uri: 'spotify:track:first', name: 'Pollador', artists: ['Forecast'] },
			{ uri: 'spotify:track:second', name: 'Pollador', artists: ['Forecast'] },
		]);
		assert.equal(index.size, 1);
		assert.equal(index.get(trackIdentityKey({ name: 'Pollador', artists: ['Forecast'] })), 'spotify:track:first');
	});
});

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

describe('review regressions: title cleanup and matching', () => {
	test('keeps "with" and "ft" that belong to the song title', () => {
		for (const title of [
			'Dance With Me',
			'Artist - Stay With Me',
			'Artist - Alive With The Glory',
			'Artist - Left w/',
		]) {
			assert.equal(cleanTitle(title), title);
		}
	});

	test('keeps brackets that only contain a noise word by accident', () => {
		assert.equal(cleanTitle('Artist - Song (Bad Audio Remix)'), 'Artist - Song (Bad Audio Remix)');
		assert.equal(cleanTitle('Artist - Song (Live at 3K)'), 'Artist - Song (Live at 3K)');
		assert.equal(cleanTitle('Artist - Song (Official 4K Video)'), 'Artist - Song');
		assert.equal(cleanTitle('Artist - Song [HD]'), 'Artist - Song');
	});

	const one = (artist: string, name: string) => [{ uri: 'x', name, artists: [artist] }];
	const different: [string, string, string][] = [
		['Band - Part 1', 'Band', 'Part 2'],
		['Artist - Song Name', 'Artist', 'Song Name II'],
		['Artist - Home', 'Artist', 'Hope'],
		['Imminence - Ghost', 'Imminence', 'Ghost - Remix'],
		['Artist - Song (Acoustic)', 'Artist', 'Song'],
		['Artist - Song', 'Artist', 'Song - Acoustic'],
	];

	test('neither matcher nor pre-check accepts another song or version', () => {
		for (const [video, artist, name] of different) {
			assert.equal(matchTrack(video, one(artist, name)), null, `${video} vs ${name}`);
			assert.equal(findExistingPlaylistTrack(video, one(artist, name)), undefined, `${video} vs ${name}`);
		}
	});

	test('still matches versions and remasters that agree', () => {
		assert.ok(matchTrack('Artist - Song (Acoustic)', one('Artist', 'Song - Acoustic')));
		assert.ok(matchTrack('Artist - Song', one('Artist', 'Song - Remastered 2011')));
		assert.ok(findExistingPlaylistTrack('Artist - Song (Acoustic)', one('Artist', 'Song - Acoustic')));
	});

	test('keeps non-Latin text', () => {
		assert.notEqual(
			trackIdentityKey({ name: 'Группа крови', artists: ['Кино'] }),
			trackIdentityKey({ name: 'Звезда', artists: ['Ария'] }),
		);
		assert.ok(matchTrack('Кино - Группа крови', one('Кино', 'Группа крови')));
		assert.equal(matchTrack('米津玄師 - Lemon', one('Other', 'Lemon')), null);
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

describe('searchQuery', () => {
	test('removes the artist/title separator dash', () => {
		assert.equal(searchQuery('Better Hell - DOWN (OFFICIAL MUSIC VIDEO)'), 'Better Hell DOWN');
		assert.equal(searchQuery('Aerial - The Abyss'), 'Aerial The Abyss');
		assert.equal(searchQuery('Everaged – Catharsis'), 'Everaged Catharsis');
	});

	test('preserves meaningful hyphens inside words', () => {
		assert.equal(searchQuery('Saving Face - Cold Feet/Empty Room'), 'Saving Face Cold Feet/Empty Room');
		assert.equal(searchQuery('Dear Reckless - Anchors'), 'Dear Reckless Anchors');
	});
});

describe('playlist pre-check', () => {
	const playlist = [
		{ uri: 'spotify:track:a', name: 'Feel Me Reaching', artists: ['HeartRitual'] },
		{ uri: 'spotify:track:b', name: 'In a Time of Need', artists: ['SUNDREAMER'] },
	];

	test('skips search for a clear existing playlist match', () => {
		assert.equal(
			findExistingPlaylistTrack('HeartRitual - Feel Me Reaching', playlist)?.uri,
			'spotify:track:a',
		);
	});

	test('matches the cleaned YouTube title against existing tracks', () => {
		assert.equal(
			findExistingPlaylistTrack('HeartRitual - Feel Me Reaching (OFFICIAL MUSIC VIDEO)', playlist)?.uri,
			'spotify:track:a',
		);
	});

	test('does not skip search for a different song', () => {
		assert.equal(
			findExistingPlaylistTrack('Aerial - Disarray', playlist),
			undefined,
		);
	});
});

describe('playlist insertion', () => {
	test('defaults to the top and accepts a non-negative position', () => {
		assert.equal(parseInsertPosition(undefined), 0);
		assert.equal(parseInsertPosition('0'), 0);
		assert.equal(parseInsertPosition('25'), 25);
		assert.throws(() => parseInsertPosition('-1'));
		assert.throws(() => parseInsertPosition('1.5'));
		assert.throws(() => parseInsertPosition('nope'));
	});

	test('reads only as many newest playlist tracks as requested', async () => {
		const originalFetch = globalThis.fetch;
		const urls: string[] = [];
		const items = Array.from({ length: 100 }, (_, i) => ({
			track: { uri: `spotify:track:${i}`, name: `Track ${i}`, artists: ['Artist'] },
		}));
		globalThis.fetch = async (input: any, _init?: any) => {
			urls.push(String(input));
			return new Response(JSON.stringify({ items, next: null }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		};
		try {
			const tracks = await getPlaylistTrackItems('token', 'playlist', 30);
			assert.equal(tracks.length, 30);
			assert.equal(tracks[0].uri, 'spotify:track:0');
			assert.equal(tracks[29].uri, 'spotify:track:29');
		} finally {
			globalThis.fetch = originalFetch;
		}

		assert.deepEqual(urls, [
			'https://api.spotify.com/v1/playlists/playlist/tracks?limit=30',
		]);
	});

	test('sends one ordered batch to the requested position', async () => {
		const originalFetch = globalThis.fetch;
		const bodies: { uris: string[]; position?: number }[] = [];
		globalThis.fetch = async (_input: any, init?: any) => {
			bodies.push(JSON.parse(init.body));
			return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
		};
		try {
			await addTracksToPlaylist('token', 'playlist', ['a', 'b', 'c'], 0);
			await addTracksToPlaylist('token', 'playlist', ['d'], 12);
		} finally {
			globalThis.fetch = originalFetch;
		}

		assert.deepEqual(bodies, [
			{ uris: ['a', 'b', 'c'], position: 0 },
			{ uris: ['d'], position: 12 },
		]);
	});

	test('resolves before/after anchors to playlist indices', () => {
		const tracks = [
			{ uri: 'spotify:track:a', name: 'Alpha', artists: ['Artist One'] },
			{ uri: 'spotify:track:b', name: 'Beta', artists: ['Artist Two'] },
			{ uri: 'spotify:track:c', name: 'Gamma', artists: ['Artist Three'] },
		];
		assert.equal(resolveInsertionPoint({ after: 'Artist Two Beta' }, tracks), 2);
		assert.equal(resolveInsertionPoint({ before: 'Artist Two Beta' }, tracks), 1);
	});

	test('fails instead of writing when the anchor is missing or ambiguous', () => {
		const tracks = [
			{ uri: 'spotify:track:a', name: 'Alpha', artists: ['Artist One'] },
			{ uri: 'spotify:track:b', name: 'Duplicate', artists: ['A'] },
			{ uri: 'spotify:track:c', name: 'Duplicate', artists: ['B'] },
		];
		assert.throws(() => resolveInsertionPoint({ after: 'Not in playlist' }, tracks));
		assert.throws(() => resolveInsertionPoint({ after: 'Duplicate' }, tracks), /ambiguous/);
	});

	test('fills missing tracks between existing neighbours', () => {
		const playlist = [
			{ uri: 'spotify:track:a', name: 'Alpha', artists: ['Artist One'] },
			{ uri: 'spotify:track:b', name: 'Beta', artists: ['Artist Two'] },
			{ uri: 'spotify:track:c', name: 'Gamma', artists: ['Artist Three'] },
			{ uri: 'spotify:track:d', name: 'Delta', artists: ['Artist Four'] },
		];
		// Channel order: A, B, X, Y, C, Z, D
		const sequence = [
			'spotify:track:a',
			'spotify:track:b',
			'spotify:track:x',
			'spotify:track:y',
			'spotify:track:c',
			'spotify:track:z',
			'spotify:track:d',
		];
		const plans = planGapInsertions(sequence, playlist);
		assert.deepEqual(plans, [
			{ uris: ['spotify:track:z'], position: 3 },
			{ uris: ['spotify:track:x', 'spotify:track:y'], position: 2 },
		]);
	});

	test('fills multiple gaps without shifting later positions', () => {
		const playlist = [
			{ uri: 'spotify:track:a', name: 'Alpha', artists: ['Artist One'] },
			{ uri: 'spotify:track:b', name: 'Beta', artists: ['Artist Two'] },
			{ uri: 'spotify:track:c', name: 'Gamma', artists: ['Artist Three'] },
			{ uri: 'spotify:track:d', name: 'Delta', artists: ['Artist Four'] },
			{ uri: 'spotify:track:e', name: 'Epsilon', artists: ['Artist Five'] },
		];
		const sequence = [
			'spotify:track:a',
			'spotify:track:x',
			'spotify:track:b',
			'spotify:track:c',
			'spotify:track:y',
			'spotify:track:d',
			'spotify:track:e',
		];
		const plans = planGapInsertions(sequence, playlist);
		// Apply from bottom up: first after C, then after A.
		assert.deepEqual(plans, [
			{ uris: ['spotify:track:y'], position: 3 },
			{ uris: ['spotify:track:x'], position: 1 },
		]);
	});

	test('places missing tracks at the end and falls back safely when no anchors exist', () => {
		const playlist = [
			{ uri: 'spotify:track:a', name: 'Alpha', artists: ['Artist One'] },
			{ uri: 'spotify:track:b', name: 'Beta', artists: ['Artist Two'] },
		];
		assert.deepEqual(
			planGapInsertions(['spotify:track:a', 'spotify:track:b', 'spotify:track:x'], playlist),
			[{ uris: ['spotify:track:x'], position: 2 }],
		);
		assert.deepEqual(
			planGapInsertions(['spotify:track:x', 'spotify:track:y'], playlist),
			[{ uris: ['spotify:track:x', 'spotify:track:y'], position: 0 }],
		);
	});

	test('keeps valid gaps when only some playlist anchors are out of order', () => {
		const playlist = [
			{ uri: 'spotify:track:a', name: 'Alpha', artists: ['Artist One'] },
			{ uri: 'spotify:track:b', name: 'Beta', artists: ['Artist Two'] },
			{ uri: 'spotify:track:c', name: 'Gamma', artists: ['Artist Three'] },
		];
		// Channel order says A, B, C; playlist order says A, C, B.
		const reordered = [playlist[0], playlist[2], playlist[1]];
		const sequence = ['spotify:track:a', 'spotify:track:x', 'spotify:track:b', 'spotify:track:y', 'spotify:track:c'];
		const plan = planGapInsertionsDetailed(sequence, reordered);
		assert.deepEqual(plan.insertions, [
			{ uris: ['spotify:track:x'], position: 1 },
		]);
		assert.deepEqual(plan.unplaced, ['spotify:track:y']);
	});
});

describe('searchQueryVariants', () => {
	test('uses structured artist/track fallback queries', () => {
		assert.deepEqual(searchQueryVariants('Better Hell - DOWN'), [
			'artist:"Better Hell" track:"DOWN"',
		]);
		assert.deepEqual(searchQueryVariants('Aerial – The Abyss'), [
			'artist:"Aerial" track:"The Abyss"',
		]);
	});

	test('does not invent variants without a separator', () => {
		assert.deepEqual(searchQueryVariants('Better Hell DOWN'), []);
	});
});
