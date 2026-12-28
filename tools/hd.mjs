// Fetches the sharp building photos for the whole map (about 1.8 GB) from this project's release and lists them.
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';

const url = 'https://github.com/WalterCheng852/open-mong-kok-3d/releases/download/v1.0.0/real-hd.tar', file = 'real-hd.tar';
execFileSync('curl', ['-fL', '--progress-bar', '-o', file, url], { stdio: 'inherit' });
execFileSync('tar', ['-xf', file, '-C', 'assets'], { stdio: 'inherit' });
rmSync(file);
const cells = readdirSync('assets/real').filter(name => name.endsWith('.glb'));
writeFileSync('assets/real/available.json', JSON.stringify(cells));
console.log(`${cells.length} sharp cells installed`);
