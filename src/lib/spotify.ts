/**
 * Minimal Spotify Web API client — plain fetch, no SDK.
 * Works in Node (v22+) and Cloudflare Workers (workerd).
 *
 * Only what we need:
 *  - app token (client credentials) for search
 *  - user token refresh (authorization code flow, token obtained once via scripts/auth.ts)
 *  - search tracks
 *  - add tracks to a playlist (POST /playlists/{id}/items)
 *  - create a playlist, used by `npm run setup` (POST /me/playlists)
 *
 * 2026-12: the old /playlists/{id}/tracks endpoints are deprecated; /items is current.
 */

import type { SpotifyCandidate } from './match.ts';

const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const API_URL = 'https://api.spotify.com/v1';

export interface SpotifyConfig {
	clientId: string;
	clientSecret: string;
}

function basicAuth(clientId: string, clientSecret: string): string {
	// btoa works in both Node and workerd; credentials are ASCII
	return `Basic ${btoa(`${clientId}:${clientSecret}`)}`;
}

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;
/** Longer waits are not worth holding a cron run open for. */
const MAX_RETRY_AFTER_SECONDS = 30;

/** fetch with a timeout and bounded retries. A 429 was not processed, so it is
 * always safe to repeat; 5xx and network errors may have been applied, so
 * they are only retried for idempotent requests. */
async function fetchWithRetry(url: string, init: RequestInit, idempotent: boolean): Promise<Response> {
	for (let attempt = 1; ; attempt++) {
		let waitMs = 500 * attempt;
		try {
			const res = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
			if (res.status === 429) {
				const retryAfter = Number(res.headers.get('Retry-After') ?? '1');
				if (attempt >= MAX_ATTEMPTS || !(retryAfter <= MAX_RETRY_AFTER_SECONDS)) return res;
				waitMs = retryAfter * 1000;
			} else if (res.status < 500 || !idempotent || attempt >= MAX_ATTEMPTS) {
				return res;
			}
		} catch (err) {
			if (!idempotent || attempt >= MAX_ATTEMPTS) throw err;
		}
		await new Promise((resolve) => setTimeout(resolve, waitMs));
	}
}

async function postForm(url: string, body: Record<string, string>, auth: string): Promise<any> {
	const res = await fetchWithRetry(
		url,
		{
			method: 'POST',
			headers: {
				Authorization: auth,
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams(body).toString(),
		},
		// An authorization code can only be used once.
		body.grant_type !== 'authorization_code',
	);
	if (!res.ok) {
		const detail = await res.text();
		if (body.grant_type === 'refresh_token' && detail.includes('invalid_grant')) {
			throw new Error(
				'Spotify refresh token is expired or revoked (they last 6 months). ' +
					'Run `npm run auth` and update SPOTIFY_REFRESH_TOKEN in .env and in the Worker secrets.',
			);
		}
		throw new Error(`Spotify auth failed: ${res.status} ${detail}`);
	}
	return await res.json();
}

/** App-only token (client credentials). Enough for search, NOT for playlist edits. */
export async function getAppToken(config: SpotifyConfig): Promise<string> {
	const json = await postForm(TOKEN_URL, { grant_type: 'client_credentials' }, basicAuth(config.clientId, config.clientSecret));
	return json.access_token;
}

/** Refresh a user token. Returns access token (+ new refresh token if rotated). */
export async function refreshUserToken(
	config: SpotifyConfig,
	refreshToken: string,
): Promise<{ accessToken: string; refreshToken?: string }> {
	const json = await postForm(
		TOKEN_URL,
		{ grant_type: 'refresh_token', refresh_token: refreshToken },
		basicAuth(config.clientId, config.clientSecret),
	);
	// Spotify may omit refresh_token in the response — keep the existing one then
	return { accessToken: json.access_token, refreshToken: json.refresh_token };
}

/** Exchange an authorization code for tokens (used by scripts/auth.ts, one-time setup). */
export async function exchangeCodeForTokens(
	config: SpotifyConfig,
	code: string,
	redirectUri: string,
): Promise<{ accessToken: string; refreshToken: string; expiresInSeconds: number; scope: string }> {
	const json = await postForm(
		TOKEN_URL,
		{ grant_type: 'authorization_code', code, redirect_uri: redirectUri },
		basicAuth(config.clientId, config.clientSecret),
	);
	return {
		accessToken: json.access_token,
		refreshToken: json.refresh_token,
		expiresInSeconds: json.expires_in,
		scope: json.scope,
	};
}

interface ApiError extends Error {
	status?: number;
	retryAfterSeconds?: number;
}

async function apiFetch(path: string, init: RequestInit, token: string): Promise<any> {
	const res = await fetchWithRetry(
		`${API_URL}${path}`,
		{
			...init,
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
				...(init.headers ?? {}),
			},
		},
		(init.method ?? 'GET') === 'GET',
	);

	if (res.status === 429) {
		const retry = Number(res.headers.get('Retry-After') ?? '1');
		const err: ApiError = new Error(`Rate limited, retry after ${retry}s`);
		err.status = 429;
		err.retryAfterSeconds = retry;
		throw err;
	}
	if (!res.ok) {
		const err: ApiError = new Error(`Spotify API ${res.status}: ${await res.text()}`);
		err.status = res.status;
		throw err;
	}
	// 201 on add-items has a body; some endpoints return empty
	const text = await res.text();
	return text ? JSON.parse(text) : null;
}

/** Search tracks. Returns candidates in the match.ts shape. */
export async function searchTracks(token: string, query: string, limit = 10): Promise<SpotifyCandidate[]> {
	const json = await apiFetch(
		`/search?q=${encodeURIComponent(query)}&type=track&limit=${limit}`,
		{ method: 'GET' },
		token,
	);
	return (json?.tracks?.items ?? []).map((t: any) => ({
		uri: t.uri,
		name: t.name,
		artists: (t.artists ?? []).map((a: any) => a.name),
	}));
}

export interface PlaylistTrack {
	uri: string;
	name: string;
	artists: string[];
	/** Zero-based index in the real playlist, which can differ from the array
	 * index because entries without track data are left out. */
	position?: number;
}

export interface PlaylistInsertionPoint {
	position?: number;
	after?: string;
	before?: string;
}

/** Get tracks currently in a playlist (for duplicate checks and anchors).
 * Stops after `limit` tracks when provided; otherwise reads every page. */
export async function getPlaylistTrackItems(
	token: string,
	playlistId: string,
	limit = Number.POSITIVE_INFINITY,
): Promise<PlaylistTrack[]> {
	const tracks: PlaylistTrack[] = [];
	if (limit <= 0) return tracks;
	let next: string | null = `/playlists/${encodeURIComponent(playlistId)}/items?limit=${Math.min(100, limit)}`;
	let position = 0;
	while (next && tracks.length < limit) {
		const json = await apiFetch(next.startsWith('/') ? next : next.replace(API_URL, ''), { method: 'GET' }, token);
		for (const item of json?.items ?? []) {
			const index = position++;
			const track = item?.item ?? item?.track;
			if (!track?.uri) continue;
			tracks.push({
				uri: track.uri,
				name: track.name ?? '',
				artists: (track.artists ?? []).map((a: any) => a.name),
				position: index,
			});
			if (tracks.length >= limit) break;
		}
		next = json?.next ? json.next.replace(API_URL, '') : null;
	}

	return tracks;
}

/** Get all track URIs currently in a playlist (to avoid duplicates). Paginated. */
export async function getPlaylistTracks(token: string, playlistId: string): Promise<string[]> {
	return (await getPlaylistTrackItems(token, playlistId)).map((track) => track.uri);
}

/** Create an empty playlist for the logged-in user and return its id. */
export async function createPlaylist(token: string, name: string, isPublic = false): Promise<string> {
	const json = await apiFetch('/me/playlists', { method: 'POST', body: JSON.stringify({ name, public: isPublic }) }, token);
	return json.id;
}

/** Add tracks to a playlist (current endpoint: POST /playlists/{id}/items).
 *
 * Items keep the order of `uris` in the playlist. When a position is given,
 * the first item lands at that zero-based index (0 = top); later chunks are
 * inserted after the previous chunk so the overall order is preserved.
 */
	export async function addTracksToPlaylist(
	token: string,
	playlistId: string,
	uris: string[],
	position?: number,
): Promise<void> {
	if (uris.length === 0) return;
	// Max 100 items per request
	for (let i = 0; i < uris.length; i += 100) {
		const body: { uris: string[]; position?: number } = { uris: uris.slice(i, i + 100) };
		if (position !== undefined) body.position = position + i;
		await apiFetch(`/playlists/${encodeURIComponent(playlistId)}/items`, {
			method: 'POST',
			body: JSON.stringify(body),
		}, token);
	}
}
