/**
 * Stands in for `meriyah` in the Worker bundle (see wrangler.config.ts).
 *
 * youtubei.js only parses JavaScript to analyse YouTube's player script, which
 * src/lib/fetch.ts skips with `retrieve_player: false`. The real parser would
 * be a large part of the bundle for code that never runs.
 */
export function parseScript(): never {
	throw new Error('meriyah is left out of the Worker bundle; keep retrieve_player: false');
}
