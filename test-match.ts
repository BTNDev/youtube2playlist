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
import { addTracksToPlaylist, getPlaylistTrackItems, refreshUserToken, searchTracks } from './lib/spotify.ts';
import { matchWithClef } from './lib/match.ts';
import { runPipeline, type PipelineOptions } from './lib/pipeline.ts';
import { fetchChannelVideos } from './lib/fetch.ts';
import { loadFixture, replayFetch } from './test/youtube-replay.ts';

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
			'https://api.spotify.com/v1/playlists/playlist/items?limit=30',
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

async function withFetch<T>(handler: (url: string, init: any) => Response, run: () => Promise<T>): Promise<T> {
	const original = globalThis.fetch;
	globalThis.fetch = async (input: any, init?: any) => handler(String(input), init);
	try {
		return await run();
	} finally {
		globalThis.fetch = original;
	}
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), { status, headers });

describe('spotify client', () => {
	test('keeps real playlist positions across entries without track data', async () => {
		const track = (uri: string) => ({ uri, name: uri, artists: [] });
		const tracks = await withFetch(
			() => json({ items: [{ item: track('a') }, { item: null }, { track: track('b') }], next: null }),
			() => getPlaylistTrackItems('token', 'playlist'),
		);
		assert.deepEqual(tracks.map((t) => [t.uri, t.position]), [['a', 0], ['b', 2]]);
		assert.deepEqual(planGapInsertions(['x', 'b'], tracks), [{ uris: ['x'], position: 2 }]);
		assert.equal(resolveInsertionPoint({ after: 'b' }, tracks), 3);
	});

	test('retries a rate-limited request', async () => {
		let calls = 0;
		await withFetch(
			() => (++calls === 1 ? json({}, 429, { 'Retry-After': '0' }) : json({ tracks: { items: [] } })),
			() => searchTracks('token', 'q'),
		);
		assert.equal(calls, 2);
	});

	test('does not repeat a write that may already have been applied', async () => {
		let calls = 0;
		await assert.rejects(
			withFetch(() => (calls++, json({}, 502)), () => addTracksToPlaylist('token', 'playlist', ['a'])),
		);
		assert.equal(calls, 1);
	});

	test('explains an expired refresh token', async () => {
		await assert.rejects(
			withFetch(
				() => json({ error: 'invalid_grant' }, 400),
				() => refreshUserToken({ clientId: 'i', clientSecret: 's' }, 'r'),
			),
			/npm run auth/,
		);
	});
});

describe('runPipeline', () => {
	const video = (id: string, title: string) => ({ id, title, duration: '', views: '', published: '' });

	async function run(
		titles: string[],
		options: { saved?: Record<string, string>; dryRun?: boolean; failSearch?: string } = {},
	) {
		const added: string[] = [];
		let stored: Record<string, string> | undefined;
		const pipeline: PipelineOptions = {
			channel: 'c',
			pages: 1,
			spotify: { clientId: 'i', clientSecret: 's' },
			refreshToken: 'r',
			playlistId: 'p',
			dryRun: options.dryRun,
			log: () => {},
			match: async (title, candidates) => matchTrack(title, candidates),
			state: {
				load: async () => options.saved ?? {},
				save: async (videos) => void (stored = videos),
			},
			fetchVideos: async () => ({
				channelId: 'c',
				channelTitle: 'c',
				hasMore: false,
				videos: titles.map((title, i) => video(`v${i}`, title)),
			}),
		};
		const result = await withFetch(
			(url, init) => {
				if (url.includes('/api/token')) return json({ access_token: 't' });
				if (url.includes('/search')) {
					const q = new URL(url).searchParams.get('q')!;
					if (options.failSearch && q.includes(options.failSearch)) return json({}, 400);
					const name = q.split(' ')[1];
					return json({ tracks: { items: [{ uri: `new:${name}`, name, artists: [{ name: 'Band' }] }] } });
				}
				if (init.method === 'POST') {
					added.push(...JSON.parse(init.body).uris);
					return json({});
				}
				return json({ items: [{ item: { uri: 'old', name: 'Old', artists: [{ name: 'Band' }] } }], next: null });
			},
			() => runPipeline(pipeline).then(
				(value) => ({ value, error: undefined }),
				(error: Error) => ({ value: undefined, error }),
			),
		);
		return { ...result, added, stored };
	}

	test('adds only new tracks and records matched videos', async () => {
		const out = await run(['Band - Fresh', 'Band - Old']);
		assert.deepEqual(out.added, ['new:Fresh']);
		assert.deepEqual(out.stored, { v0: 'new:Fresh', v1: 'old' });
	});

	test('does not re-add a track the user removed', async () => {
		const out = await run(['Band - Fresh'], { saved: { v0: 'new:Fresh' } });
		assert.deepEqual(out.added, []);
	});

	test('a dry run writes neither the playlist nor the state', async () => {
		const out = await run(['Band - Fresh'], { dryRun: true });
		assert.deepEqual(out.added, []);
		assert.equal(out.stored, undefined);
	});

	test('one failed search does not lose the others, and the run still fails', async () => {
		const out = await run(['Band - Broken', 'Band - Fresh'], { failSearch: 'Broken' });
		assert.deepEqual(out.added, ['new:Fresh']);
		assert.match(out.error!.message, /1 video/);
	});

	test('fails loudly when YouTube returns nothing', async () => {
		const out = await run([]);
		assert.match(out.error!.message, /No videos found/);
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
