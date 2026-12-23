# youtube2playlist

Fetch the latest uploads from a YouTube channel, match them to Spotify tracks, and add the matches to a playlist. The production path is a Cloudflare Worker; a plain Node runner is available for local runs.

## Setup

To deploy one or more channels, run `npm run setup`: it has sections for the Spotify login, the Cloudflare login, and channels and playlists (one Worker per channel).

Manual setup:

1. Create a Spotify app and add `http://127.0.0.1:8888/callback` as a redirect URI.
2. Copy `.env.example` to `.env` and fill in the Spotify credentials.
3. Run `npm run auth` once to obtain the refresh token.
4. Set `SPOTIFY_PLAYLIST_ID` in `.env`.

See [SETUP.md](SETUP.md) for the full local and deployment guide.

## Commands

- `npm run local` — plain Node dry-run using `.env`, no Cloudflare tooling.
- `npm run local -- --channel <name> --videos 100` — run a saved channel on its newest 100 videos; `--all` goes back to the first upload. Each local run saves its log and unmatched videos in `logs/`.
- `npm run local -- --write` — run and add matched tracks to the playlist.
- `npm run debug:match -- "Artist - Song"` — inspect the Spotify query, candidate scores, and match decision.
- `npm test` — run the matching tests with Node's test runner.
- `npm run setup` — Spotify and Cloudflare login, and channel Workers.
- `npm run auth` — one-time Spotify OAuth login.
- `npm run fetch -- <channel-id> [pages]` — inspect fetched channel videos.
- `npm run channel:set -- <channel-name|@handle|UC...>` — resolve a channel and save its ID as `YOUTUBE_CHANNEL` in `.env`.
- `npm run dev` — run the Cloudflare Worker locally.
- `npm run deploy` — deploy the Worker.

## Layout

- `src/` — the Worker (`worker.ts`), shared code (`lib/`) and bundle shims (`shims/`).
- `scripts/` — command-line tools run on your machine.
- `test/` — `*.test.ts` files, with `helpers/` and `fixtures/`.
- `cloudflare.config.ts` — Worker settings; `wrangler.config.ts` — how it is bundled.

## Configuration

Local runs and Worker local development use `.env`; production uses Worker secrets and [cloudflare.config.ts](cloudflare.config.ts). See [SETUP.md](SETUP.md) for details.