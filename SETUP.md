# YouTube2Playlist setup

The production entry point is `src/worker.ts`, configured with `.env` locally and Worker secrets and `cloudflare.config.ts` in production. A plain Node runner is available for local runs.

## Prerequisites

- Node.js 24+
- npm
- A Spotify Developer app
- A Cloudflare account only when deploying

## Guided setup

`npm run setup` has three sections: Spotify auth, Cloudflare auth, and channels and playlists, where you list, add, delete and redeploy. Together they cover the steps below. You still need a Spotify app (step 1). When adding a channel, you can use an existing playlist or type `new` to create one.

Each channel becomes its own Worker, `youtube2playlist-<name>`. Channels are saved in `channels.json`, and secrets in a gitignored `.env.<name>` per channel. Every six months, renew the login under Spotify auth and accept the offer to redeploy.

To redeploy one channel after a code change:

```bash
npm run deploy -- --mode <name>
```

## 1. Create the Spotify app

In the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard):

1. Create an app and copy its client ID and client secret.
2. Add this redirect URI exactly:

   ```text
   http://127.0.0.1:8888/callback
   ```

## 2. Configure local environment

```bash
cp .env.example .env
```

Edit `.env` and set:

```dotenv
SPOTIFY_CLIENT_ID=your_client_id
SPOTIFY_CLIENT_SECRET=your_client_secret
SPOTIFY_REFRESH_TOKEN=
SPOTIFY_PLAYLIST_ID=your_playlist_id
```

The playlist ID is the ID in the playlist's Spotify URL. `.env` is gitignored; never commit it.

`YOUTUBE_CHANNEL` and `YOUTUBE_PAGES` can be supplied locally here. For deployed Workers, set non-secret values in `cloudflare.config.ts` and secrets as described in [Deploy](#5-deploy).

## 3. Get the Spotify refresh token

```bash
npm run auth
```

Open <http://127.0.0.1:8888>, approve access, then copy the refresh token printed in the terminal into `SPOTIFY_REFRESH_TOKEN` in `.env`. The token is also written to the gitignored `spotify-tokens.json`.

The npm script runs `tsx --env-file=.env scripts/auth.ts`; no dotenv package is needed.

Spotify refresh tokens expire **six months** after you authorize. Then run `npm run auth` again and update `SPOTIFY_REFRESH_TOKEN` in `.env` and in the Worker secrets.

## 4. Test locally

### Safe checks (no playlist writes)

```bash
# Matching unit/demo checks
npm test

# Fetch one page of YouTube uploads (about 30 videos)
npm run fetch -- UCXuqSBlHAE6Xw-yeJA0Tunw 1

# Build the Worker without deploying
npx cf deploy --dry-run
```

### Plain Node with the real `.env` (no Cloudflare)

```bash
# Dry run: real YouTube and Spotify reads, no playlist writes
npm run local -- --videos 3

# Process the configured channel without a limit
npm run local

# Actually add matched tracks to the configured Spotify playlist
npm run local -- --write
```

`--write` records matched videos in the gitignored `.state.json`, so songs you remove from the playlist are not added again. Delete the file to forget them.

This entry point does not use the `cf` CLI, Cloudflare Workers, or Workers AI. It loads `.env` with `tsx --env-file=.env` and uses the existing string matcher.

### Worker demo mode (no Spotify calls, no playlist writes)

`npm run dev` loads `.env` into the Worker's `env` object by default. Explicitly disable that for a safe demo run:

```bash
CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false npm run dev -- -- --test-scheduled --var DEMO_MODE:1
```

Then, in another terminal:

```bash
curl "http://127.0.0.1:8787/__scheduled?cron=0+6+*+*+*"
```

The demo calls Workers AI on your Cloudflare account, even locally, so you need to be signed in and usage counts against your quota. It also warns about missing secrets, which is expected here.

With `DEMO_MODE=1`, the Worker fetches YouTube videos and runs the matching demo with mock candidates. Without it, missing Spotify secrets fail the run.

### Real scheduled workflow (writes to the configured playlist)

Start the Worker with normal `.env` loading and scheduled-test support:

```bash
npm run dev -- -- --test-scheduled
```

Trigger the scheduled handler:

```bash
curl "http://127.0.0.1:8787/__scheduled?cron=0+6+*+*+*"
```

This runs the full pipeline:

1. Fetch uploads from the configured YouTube channel.
2. Search Spotify for each cleaned video title.
3. Match a candidate using Workers AI (Clef), or the string fallback.
4. Skip tracks already in the playlist.
5. Add new matches to `SPOTIFY_PLAYLIST_ID`.

Use a test playlist first. The request is handled by your local Worker, but it calls the real Spotify API and adds tracks to the playlist configured in `.env`.

## 5. Deploy

Sign in once. `cf` does not reuse a Wrangler login:

```bash
npx cf auth login
```

`YOUTUBE_CHANNEL` and `YOUTUBE_PAGES` are non-secret values in `cloudflare.config.ts`. Do not put client secrets or refresh tokens in that file.

For the first deploy, create `.env.production` (gitignored) containing only the four secrets: `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REFRESH_TOKEN` and `SPOTIFY_PLAYLIST_ID`. Then upload them with the deploy:

```bash
npm run deploy -- --secrets-file .env.production
```

Don't pass `.env` itself: it would also upload `YOUTUBE_CHANNEL` and `YOUTUBE_PAGES` as secrets, overriding `cloudflare.config.ts`.

Later deploys only need `npm run deploy`. To change one secret:

```bash
npx cf workers secrets update SPOTIFY_REFRESH_TOKEN --worker youtube2playlist
```

Optional but recommended: create the `STATE` KV namespace (see `cloudflare.config.ts`), so songs you remove from the playlist are not added again.

Watch the cron run:

```bash
npx cf observability tail --worker youtube2playlist
```

## Configuration reference

| Value | Local Worker | Production Worker |
| --- | --- | --- |
| `SPOTIFY_CLIENT_ID` | `.env` | Worker secret |
| `SPOTIFY_CLIENT_SECRET` | `.env` | Worker secret |
| `SPOTIFY_REFRESH_TOKEN` | `.env` | Worker secret |
| `SPOTIFY_PLAYLIST_ID` | `.env` | Worker secret |
| `YOUTUBE_CHANNEL` | `.env` or `cloudflare.config.ts` | `cloudflare.config.ts` |
| `YOUTUBE_PAGES` | `.env` or `cloudflare.config.ts` | `cloudflare.config.ts` |

The Worker reads these from its `env` argument. Only standalone scripts such as `scripts/auth.ts` read `process.env`; `npm run auth` loads `.env` via `tsx --env-file=.env`.

## Troubleshooting

- **`Missing Worker secrets` during a real Worker run:** check that all four Spotify values are set in `.env`, then restart `npm run dev`.
- **`refresh token is expired or revoked`:** run `npm run auth` and update the token.
- **OAuth redirect mismatch:** add `http://127.0.0.1:8888/callback` to the Spotify app settings.
- **Port 8787 already in use:** stop the other process or run `npm run dev -- -- --test-scheduled --port 8788` and use that port in the curl URL.
- **YouTube parser warnings:** youtubei.js may encounter unknown page elements. The fetch helper keeps library `ERROR` logs but suppresses `WARNING` parser noise; a failed fetch or zero videos is still a real problem.
- **Unexpected playlist additions:** you ran the real scheduled workflow. Use the demo-mode command above for a write-free test.