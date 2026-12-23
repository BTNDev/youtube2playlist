/**
 * auth.ts — one-time Spotify login for the youtube2playlist worker.
 *
 * Runs a tiny local HTTP server (no dependencies), you log in to Spotify in
 * the browser, and it captures the refresh token the cron job needs.
 *
 * Usage:
 *   npm run auth
 *
 * The npm script loads .env via `tsx --env-file=.env`.
 *
 * 1. Open the printed URL in your browser
 * 2. Log in and approve the permissions
 * 3. The script saves tokens to spotify-tokens.json and prints the refresh token
 * 4. Set it as a Worker secret:  npx cf workers secrets update SPOTIFY_REFRESH_TOKEN --worker youtube2playlist
 *
 * Also set SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET / SPOTIFY_PLAYLIST_ID as
 * Worker secrets. For the first deploy, see SETUP.md.
 */

import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import { exchangeCodeForTokens } from '../src/lib/spotify.ts';

const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET;
const PORT = Number(process.env.AUTH_PORT ?? 8888);
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;

const SCOPES = ['playlist-modify-public', 'playlist-modify-private'].join(' ');

if (!CLIENT_ID || !CLIENT_SECRET) {
	console.error('Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET env vars first.');
	console.error('Create an app at https://developer.spotify.com/dashboard (free).');
	console.error('Add this redirect URI in the app settings: ' + REDIRECT_URI);
	process.exit(1);
}

// Ties the callback to this login attempt, so another page cannot feed us a code.
const STATE = randomBytes(16).toString('hex');

const authorizeUrl =
	'https://accounts.spotify.com/authorize?' +
	new URLSearchParams({
		response_type: 'code',
		client_id: CLIENT_ID,
		scope: SCOPES,
		redirect_uri: REDIRECT_URI,
		state: STATE,
	}).toString();

const server = createServer(async (req, res) => {
	const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);

	if (url.pathname === '/' || url.pathname === '/login') {
		res.writeHead(302, { Location: authorizeUrl });
		res.end();
		return;
	}

	if (url.pathname === '/callback') {
		if (url.searchParams.get('state') !== STATE) {
			// Not our login: ignore it and keep waiting.
			res.writeHead(400, { 'Content-Type': 'text/plain' });
			res.end('Invalid state');
			return;
		}
		const error = url.searchParams.get('error');
		const code = url.searchParams.get('code');
		if (error || !code) {
			res.writeHead(400, { 'Content-Type': 'text/plain' });
			res.end(`Authorization failed: ${error ?? 'no code'}`);
			console.error(`Authorization failed: ${error}`);
			server.close();
			process.exit(1);
		}

		try {
			const tokens = await exchangeCodeForTokens({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }, code, REDIRECT_URI);
			const authorizedAt = new Date();
			const expiresAt = new Date(authorizedAt);
			expiresAt.setMonth(expiresAt.getMonth() + 6);
			writeFileSync(
				'spotify-tokens.json',
				JSON.stringify(
					{ refresh_token: tokens.refreshToken, scope: tokens.scope, authorized_at: authorizedAt.toISOString() },
					null,
					2,
				) + '\n',
				{ mode: 0o600 },
			);
			// `mode` only applies to new files.
			chmodSync('spotify-tokens.json', 0o600);

			res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
			res.end('<h1>✅ Done!</h1><p>You can close this tab. Check the terminal.</p>');

			console.log('\n=== SUCCESS ===');
			console.log('Scope granted:', tokens.scope);
			console.log('Saved to spotify-tokens.json (gitignored)');
			console.log(`Refresh token expires around ${expiresAt.toDateString()} — set a reminder to run this again.`);
			console.log('\nYour refresh token:\n');
			console.log(tokens.refreshToken);
			console.log('\nNext step — set Worker secrets:');
			console.log('  npx cf workers secrets update SPOTIFY_REFRESH_TOKEN --worker youtube2playlist');
			console.log('(Not deployed yet? Follow the deploy steps in SETUP.md instead.)');
			server.close();
			process.exit(0);
		} catch (err) {
			res.writeHead(500, { 'Content-Type': 'text/plain' });
			res.end('Token exchange failed — see terminal.');
			console.error('Token exchange failed:', err);
			server.close();
			process.exit(1);
		}
	}

	res.writeHead(404);
	res.end();
});

server.listen(PORT, '127.0.0.1', () => {
	console.log(`Spotify auth server running — waiting for login`);
	console.log(`\n1. Open in your browser:\n   http://127.0.0.1:${PORT}\n`);
	console.log(`(add "${REDIRECT_URI}" as a redirect URI in your Spotify app settings first)`);
	console.log('Waiting for callback...');
});
