// Fetches the sharp building photos for the whole map (about 1.8 GB) from this project's release.
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';

const url = 'https://github.com/WalterCheng852/open-mong-kok-3d/releases/download/v1.0.0/real-hd.tar', file = 'real-hd.tar';
execFileSync('curl', ['-fL', '--progress-bar', '-o', file, url], { stdio: 'inherit' });
execFileSync('tar', ['-xf', file, '-C', 'assets'], { stdio: 'inherit' });
rmSync(file);
const cells = readdirSync('assets/real').filter(name => name.endsWith('.glb'));
console.log(`${cells.length} sharp cells installed. Restart the server (or build again) to use them.`);
