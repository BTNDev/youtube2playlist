/**
 * auth.ts — Spotify login for the youtube2playlist worker.
 *
 * Usage:
 *   npm run auth
 *
 * The npm script loads .env via `tsx --env-file=.env`. Prints the refresh token
 * and saves it to spotify-tokens.json. `npm run setup` does this for you.
 */

import { spotifyLogin } from './lib/spotify-login.ts';

const clientId = process.env.SPOTIFY_CLIENT_ID;
const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;

if (!clientId || !clientSecret) {
	console.error('Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET env vars first.');
	console.error('Create an app at https://developer.spotify.com/dashboard (free).');
	process.exit(1);
}

try {
	const refreshToken = await spotifyLogin({ clientId, clientSecret });
	console.log('\nSaved to spotify-tokens.json (gitignored). It expires in 6 months.');
	console.log('\nYour refresh token:\n');
	console.log(refreshToken);
	console.log('\nNext step — put it in .env and the Worker secrets (see SETUP.md).');
} catch (err) {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
}
