/** Browser login to Spotify, shared by `npm run auth` and `npm run setup`. */

import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import { exchangeCodeForTokens, type SpotifyConfig } from '../../src/lib/spotify.ts';

const SCOPES = ['playlist-modify-public', 'playlist-modify-private'].join(' ');

/** Wait for the user to approve access, save the tokens to spotify-tokens.json
 * and return the refresh token. */
export function spotifyLogin(config: SpotifyConfig): Promise<string> {
	const port = Number(process.env.AUTH_PORT ?? 8888);
	const redirectUri = `http://127.0.0.1:${port}/callback`;
	// Ties the callback to this login attempt, so another page cannot feed us a code.
	const state = randomBytes(16).toString('hex');
	const authorizeUrl =
		'https://accounts.spotify.com/authorize?' +
		new URLSearchParams({
			response_type: 'code',
			client_id: config.clientId,
			scope: SCOPES,
			redirect_uri: redirectUri,
			state,
		}).toString();

	return new Promise((resolve, reject) => {
		const finish = (settle: () => void) => {
			server.close();
			server.closeAllConnections();
			settle();
		};

		const server = createServer(async (req, res) => {
			const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);

			if (url.pathname === '/' || url.pathname === '/login') {
				res.writeHead(302, { Location: authorizeUrl });
				res.end();
				return;
			}
			if (url.pathname !== '/callback') {
				res.writeHead(404);
				res.end();
				return;
			}
			if (url.searchParams.get('state') !== state) {
				// Not our login: ignore it and keep waiting.
				res.writeHead(400, { 'Content-Type': 'text/plain' });
				res.end('Invalid state');
				return;
			}
			const error = url.searchParams.get('error');
			const code = url.searchParams.get('code');
			if (error || !code) {
				const message = `Authorization failed: ${error ?? 'no code'}`;
				res.writeHead(400, { 'Content-Type': 'text/plain' });
				res.end(message, () => finish(() => reject(new Error(message))));
				return;
			}

			try {
				const tokens = await exchangeCodeForTokens(config, code, redirectUri);
				writeFileSync(
					'spotify-tokens.json',
					JSON.stringify(
						{ refresh_token: tokens.refreshToken, scope: tokens.scope, authorized_at: new Date().toISOString() },
						null,
						2,
					) + '\n',
					{ mode: 0o600 },
				);
				// `mode` only applies to new files.
				chmodSync('spotify-tokens.json', 0o600);

				res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
				res.end('<h1>✅ Done!</h1><p>You can close this tab. Check the terminal.</p>', () =>
					finish(() => resolve(tokens.refreshToken)),
				);
			} catch (err) {
				res.writeHead(500, { 'Content-Type': 'text/plain' });
				res.end('Token exchange failed — see terminal.', () => finish(() => reject(err)));
			}
		});

		server.on('error', reject);
		server.listen(port, '127.0.0.1', () => {
			console.log(`\nOpen in your browser:  http://127.0.0.1:${port}`);
			console.log(`(add "${redirectUri}" as a redirect URI in your Spotify app settings first)`);
			console.log('Waiting for login...');
		});
	});
}
