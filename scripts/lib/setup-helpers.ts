/** Pure logic for `npm run setup`. */

/** Accepts a playlist ID, a spotify:playlist: URI or a playlist URL. */
export function parsePlaylistId(input: string): string | undefined {
	const value = input.trim();
	const match = /(?:playlist[:/])([A-Za-z0-9]{22})(?![A-Za-z0-9])/.exec(value);
	if (match) return match[1];
	return /^[A-Za-z0-9]{22}$/.test(value) ? value : undefined;
}

/** A name usable in a Worker name and a file name. */
export function slugify(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.slice(0, 40)
		.replace(/^-+|-+$/g, '');
}

export const WORKER_PREFIX = 'youtube2playlist';

export interface Deployment {
	worker: string;
	/** Channel name in channels.json; undefined when setup does not manage it. */
	name?: string;
	deployed: boolean;
}

/** Combine the saved channels with the Workers on the account. */
export function listDeployments(saved: string[], workers: string[]): Deployment[] {
	const live = new Set(
		workers.filter((worker) => worker === WORKER_PREFIX || worker.startsWith(`${WORKER_PREFIX}-`)),
	);
	const managed = saved.map((name) => {
		const worker = `${WORKER_PREFIX}-${name}`;
		return { worker, name, deployed: live.delete(worker) };
	});
	return [...managed, ...[...live].sort().map((worker) => ({ worker, deployed: true }))];
}

/** A daily run at 06:00 UTC or later, ten minutes apart, so that runs do not
 * hit Spotify at the same time. */
export function nextCron(used: string[]): string {
	for (let slot = 0; ; slot++) {
		const cron = `${(slot % 6) * 10} ${6 + Math.floor(slot / 6)} * * *`;
		if (!used.includes(cron)) return cron;
	}
}

/** Set KEY=value in .env contents, keeping the other lines. */
export function setEnvValue(contents: string, key: string, value: string): string {
	const line = `${key}=${value}`;
	const assignment = new RegExp(`^(\\s*(?:export\\s+)?${key}\\s*=).*$`, 'm');
	if (assignment.test(contents)) {
		return contents.replace(assignment, (_, prefix) => `${prefix}${value}`);
	}
	const separator = contents.length === 0 || contents.endsWith('\n') ? '' : '\n';
	return `${contents}${separator}${line}\n`;
}
