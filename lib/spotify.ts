/**
 * Minimal Spotify Web API client — plain fetch, no SDK.
 * Works in Node (v22+) and Cloudflare Workers (workerd).
 *
 * Only what we need:
 *  - app token (client credentials) for search
 *  - user token refresh (authorization code flow, token obtained once via auth.ts)
 *  - search tracks
 *  - add tracks to a playlist (POST /playlists/{id}/items)
 *
 * 2026-12: the old /playlists/{id}/tracks endpoint is deprecated; /items is current.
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

async function postForm(url: string, body: Record<string, string>, auth: string): Promise<any> {
	const res = await fetch(url, {
		method: 'POST',
		headers: {
			Authorization: auth,
			'Content-Type': 'application/x-www-form-urlencoded',
		},
		body: new URLSearchParams(body).toString(),
	});
	if (!res.ok) {
		throw new Error(`Spotify auth failed: ${res.status} ${await res.text()}`);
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

/** Exchange an authorization code for tokens (used by auth.ts, one-time setup). */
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
	const res = await fetch(`${API_URL}${path}`, {
		...init,
		headers: {
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json',
			...(init.headers ?? {}),
		},
	});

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

/** Get all track URIs currently in a playlist (to avoid duplicates). Paginated. */
export async function getPlaylistTracks(token: string, playlistId: string): Promise<string[]> {
	const uris: string[] = [];
	let next: string | null = `/playlists/${playlistId}/tracks?limit=100`;
	while (next) {
		const json = await apiFetch(next.startsWith('/') ? next : next.replace(API_URL, ''), { method: 'GET' }, token);
		for (const item of json?.items ?? []) {
			if (item?.track?.uri) uris.push(item.track.uri);
		}
		next = json?.next ? json.next.replace(API_URL, '') : null;
	}
	return uris;
}

/** Add tracks to a playlist (current endpoint: POST /playlists/{id}/items). */
export async function addTracksToPlaylist(token: string, playlistId: string, uris: string[]): Promise<void> {
	if (uris.length === 0) return;
	// Max 100 items per request
	for (let i = 0; i < uris.length; i += 100) {
		await apiFetch(`/playlists/${playlistId}/items`, {
			method: 'POST',
			body: JSON.stringify({ uris: uris.slice(i, i + 100) }),
		}, token);
	}
}
