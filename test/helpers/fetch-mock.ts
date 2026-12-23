import type { TestContext } from 'node:test';

/** Run `run` with `fetch` answered by `handler`. */
export async function withFetch<T>(t: TestContext, handler: (url: string, init: any) => Response, run: () => Promise<T>): Promise<T> {
	const mocked = t.mock.method(globalThis, 'fetch', async (input: any, init?: any) => handler(String(input), init));
	try {
		return await run();
	} finally {
		mocked.mock.restore();
	}
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), { status, headers });
