import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildTrackIdentityMap, cleanTitle, matchTrack, matchWithClef, trackIdentityKey, type SpotifyCandidate } from '../src/lib/match.ts';
import { findExistingPlaylistTrack } from '../src/lib/pipeline.ts';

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

describe('matchWithClef', () => {
	const candidates = [{ uri: 'a', name: 'Song', artists: ['Artist'] }];
	const ai = (match: unknown) => ({ run: async () => ({ answers: { match } }) });

	test('follows the model answer', async () => {
		const hit = await matchWithClef(ai({ probabilities: { '0': 0.9, not_on_spotify: 0.1 } }), 'Artist - Song', candidates);
		assert.equal(hit?.track.uri, 'a');
		const miss = await matchWithClef(ai({ probabilities: { '0': 0.1, not_on_spotify: 0.9 } }), 'Artist - Song', candidates);
		assert.equal(miss, null);
		assert.equal((await matchWithClef(ai({ choice: '0' }), 'Artist - Song', candidates))?.track.uri, 'a');
	});
});

describe('artist and title must both match', () => {
	const one = (artist: string, name: string) => [{ uri: 'x', name, artists: [artist] }];

	test('rejects a same-named song by another artist', () => {
		for (const [video, artist, name] of [
			['notahero x brecken - i watched the cars drive through me', 'The Cars', 'Drive'],
			['hamilton - true love (prod. jody)', 'Roy Hamilton', 'True Love'],
			['riensu - save me (p. gom jelly)', 'BTS', 'Save Me'],
			['notahero - drugs and tattoos', 'BLONDE SUPPERMACY', 'DRUGS AND TATTOOS'],
		]) {
			assert.equal(matchTrack(video, one(artist, name)), null, video);
		}
	});

	test('accepts the ways uploaders write the same artist and song', () => {
		for (const [video, artist, name] of [
			['hamilton - face it (prod. michaelwarren)', 'hamltn', 'face it'],
			['skele - pain', 'Lil Skele', 'pain'],
			['ℒund - Reckless', 'Lund', 'Reckless'],
			['Rawska -Terrible Boyfriend', 'Rawska', 'Terrible Boyfriend'],
			['11. Hammy - Off it [prod. Spacedtime]', 'hammy', 'Off it'],
			['shinigami - hearts burst into fire (cover)', 'shinigami', 'Hearts Burst Into Fire'],
			['cøzybøy - løve </3', 'cøzybøy', 'løve'],
			['cozyboy - love is dying', 'cøzybøy', 'love is dying.'],
			['Leo IV - handsome (AMV w/ Lyrics)', 'Leo IV', 'handsome'],
			['Alec Benjamin - the boy in the bubble', 'Alec Benjamin', 'Boy In The Bubble'],
			['sadeyes - about you', 'SADEYEZ', 'about u'],
			['scraped x fats\'e - knee (pt. 3)', 'fats\'e', 'knee (pt. iii)'],
		]) {
			assert.ok(matchTrack(video, one(artist, name)), video);
		}
	});

	test('does not read a number in an artist name as a version', () => {
		const candidate = [{ uri: 'x', name: 'dying to know', artists: ['Andy Sanborn', 'Two:22'] }];
		assert.ok(matchTrack('andy sanborn - dying to know [ft. two:22]', candidate));
		assert.equal(matchTrack('andy sanborn - dying to know (nitecore)', candidate), null);
	});

	test('keeps the song name after a featuring credit on the artist side', () => {
		assert.equal(cleanTitle('heavn ft  kurtains - butterfly brand'), 'heavn - butterfly brand');
		assert.equal(cleanTitle('Artist - Song prod. someone'), 'Artist - Song');
	});
});
