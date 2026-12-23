/**
 * Replay recorded YouTube InnerTube responses in place of `fetch`.
 * Record a new fixture with scripts/record-youtube.ts.
 */

import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

export interface YoutubeFixture {
	channel: string;
	pages: number;
	recordedAt: string;
	/** Response bodies by request key, see `requestKey`. */
	responses: Record<string, unknown>;
}

export function loadFixture(path: string | URL): YoutubeFixture {
	return JSON.parse(gunzipSync(readFileSync(path)).toString('utf8'));
}

/** Identify a request by what it asks for, ignoring session-specific context. */
export async function requestKey(request: Request): Promise<string> {
	const { pathname } = new URL(request.url);
	const text = request.method === 'POST' ? await request.clone().text() : '';
	const body = text.startsWith('{') ? JSON.parse(text) : {};
	const asked = ['browseId', 'params', 'continuation', 'url']
		.filter((name) => body[name] !== undefined)
		.map((name) => `${name}=${body[name]}`);
	return [request.method, pathname, ...asked].join(' ');
}

/** The smallest session reply youtubei.js accepts. */
const FAKE_SESSION = (() => {
	const device: unknown[] = ['en', 'US'];
	device[13] = 'recorded-visitor';
	return `)]}'\n${JSON.stringify([[null, null, [[device], 'test-api-key']]])}`;
})();

/** A `fetch` that answers only from the fixture and never uses the network. */
export function replayFetch(fixture: YoutubeFixture): typeof fetch {
	return async (input, init) => {
		const request = new Request(input, init);
		// The session request is deliberately not recorded (it holds the caller's
		// IP address), so answer it with a made-up one.
		if (new URL(request.url).pathname === '/sw.js_data') return new Response(FAKE_SESSION);

		const key = await requestKey(request);
		const body = fixture.responses[key];
		if (body === undefined) throw new Error(`No recorded YouTube response for: ${key.slice(0, 200)}`);
		return Response.json(body);
	};
}
