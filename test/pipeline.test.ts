import assert from 'node:assert/strict';
import { describe, test, type TestContext } from 'node:test';
import { matchTrack } from '../src/lib/match.ts';
import { findExistingPlaylistTrack, parseInsertPosition, planGapInsertions, planGapInsertionsDetailed, resolveInsertionPoint, runPipeline, searchQuery, searchQueryVariants, type PipelineOptions } from '../src/lib/pipeline.ts';
import { addTracksToPlaylist, getPlaylistTrackItems } from '../src/lib/spotify.ts';
import { json, withFetch } from './helpers/fetch-mock.ts';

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

	test('reads only as many newest playlist tracks as requested', async (t) => {
		const urls: string[] = [];
		const items = Array.from({ length: 100 }, (_, i) => ({
			track: { uri: `spotify:track:${i}`, name: `Track ${i}`, artists: ['Artist'] },
		}));
		t.mock.method(globalThis, 'fetch', async (input: any, _init?: any) => {
			urls.push(String(input));
			return new Response(JSON.stringify({ items, next: null }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		});
		const tracks = await getPlaylistTrackItems('token', 'playlist', 30);
		assert.equal(tracks.length, 30);
		assert.equal(tracks[0].uri, 'spotify:track:0');
		assert.equal(tracks[29].uri, 'spotify:track:29');

		assert.deepEqual(urls, [
			'https://api.spotify.com/v1/playlists/playlist/items?limit=30',
		]);
	});

	test('sends one ordered batch to the requested position', async (t) => {
		const bodies: { uris: string[]; position?: number }[] = [];
		t.mock.method(globalThis, 'fetch', async (_input: any, init?: any) => {
			bodies.push(JSON.parse(init.body));
			return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
		});
		await addTracksToPlaylist('token', 'playlist', ['a', 'b', 'c'], 0);
		await addTracksToPlaylist('token', 'playlist', ['d'], 12);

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

describe('runPipeline', () => {
	const video = (id: string, title: string) => ({ id, title, duration: '', views: '', published: '' });

	async function run(
		t: TestContext,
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
			t,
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

	test('adds only new tracks and records matched videos', async (t) => {
		const out = await run(t, ['Band - Fresh', 'Band - Old']);
		assert.deepEqual(out.added, ['new:Fresh']);
		assert.deepEqual(out.stored, { v0: 'new:Fresh', v1: 'old' });
	});

	test('does not re-add a track the user removed', async (t) => {
		const out = await run(t, ['Band - Fresh'], { saved: { v0: 'new:Fresh' } });
		assert.deepEqual(out.added, []);
	});

	test('a dry run writes neither the playlist nor the state', async (t) => {
		const out = await run(t, ['Band - Fresh'], { dryRun: true });
		assert.deepEqual(out.added, []);
		assert.equal(out.stored, undefined);
	});

	test('one failed search does not lose the others, and the run still fails', async (t) => {
		const out = await run(t, ['Band - Broken', 'Band - Fresh'], { failSearch: 'Broken' });
		assert.deepEqual(out.added, ['new:Fresh']);
		assert.match(out.error!.message, /1 video/);
	});

	test('fails loudly when YouTube returns nothing', async (t) => {
		const out = await run(t, []);
		assert.match(out.error!.message, /No videos found/);
	});
});
