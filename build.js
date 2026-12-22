import { mkdir, copyFile } from 'node:fs/promises';

const ASSETS = [
  'index.html',
  'style.css',
  'app.js',
  'engine.js',
  'games.js',
  'chess.js',
  'janggi.js',
  'yut.js',
  'piece-ai.js',
  'piece-art.js',
  'config.js',
  'online-helpers.js',
  'online.js',
  'boardgame-friends.webp',
];

await mkdir('public', { recursive: true });
for (const file of ASSETS) {
  await copyFile(file, `public/${file}`);
}
console.log(`Static site built in public/ (${ASSETS.length} files)`);
