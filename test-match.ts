import { cleanTitle, matchTrack, type SpotifyCandidate } from './lib/match.ts';

const titles = [
	'Artist - Song Name (Official Music Video)',
	'Song Name [4K]',
	'Artist - Song ft. Other Artist',
	'Artist & Friend - Song Name',
	'cozy autumn music 🍂 lofi beats to study / relax to',
	'Artist - Song (Official Music Video) [4K] ft. Someone',
	'Song Name | Official Audio',
	'Artist x Other - Song Name',
	'Song - Lyric Video',
];

console.log('--- cleanTitle ---');
for (const t of titles) {
	console.log(`${JSON.stringify(t)}\n  → ${JSON.stringify(cleanTitle(t))}`);
}

console.log('\n--- matchTrack ---');
const candidates: SpotifyCandidate[] = [
	{ uri: 'a', name: 'Song Name', artists: ['Artist'] },
	{ uri: 'b', name: 'Completely Different', artists: ['Someone Else'] },
];
console.log('good match:', matchTrack('Artist - Song Name (Official Music Video)', candidates));
console.log('no match:', matchTrack(' Totally Unrelated Podcast Episode 12', candidates));

const wrongArtist: SpotifyCandidate[] = [
	{ uri: 'c', name: 'Song Name', artists: ['Cover Band'] },
];
console.log('same song, wrong artist (should still match, lower):', matchTrack('Artist - Song Name', wrongArtist));
