import fs from 'node:fs';
import path from 'node:path';

// Both the doctor and the benchmark must examine the bundle the local server uses.
export function assertCurrentBuild(root) {
  const index = path.join(root, 'dist/index.html');
  if (!fs.existsSync(index)) throw new Error('No local build found.');
  const built = fs.statSync(index).mtimeMs;
  const inputs = ['index.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'tsconfig.json'];
  for (const dir of ['src', 'public']) {
    inputs.push(dir);
    for (const file of fs.readdirSync(path.join(root, dir), { recursive: true })) {
      inputs.push(path.join(dir, file));
    }
  }
  for (const input of inputs) {
    const source = path.join(root, input);
    const stat = fs.statSync(source);
    if (stat.mtimeMs > built) throw new Error(`${input} changed after the last build.`);
    if (stat.isFile() && input.startsWith(`public${path.sep}`)) {
      const copy = path.join(root, 'dist', path.relative('public', input));
      if (!fs.existsSync(copy) || !fs.readFileSync(copy).equals(fs.readFileSync(source))) {
        throw new Error(`The build is missing the current copy of ${input}.`);
      }
    }
  }
}
