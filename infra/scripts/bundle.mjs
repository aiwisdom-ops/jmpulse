// Builds the PULSE release bundle that CDK uploads and the server installs (infra/build/release).
// Only what the server needs goes in: backend code, the built frontend, SQL and the server scripts.
// Customer spreadsheets, documents, tests and local tooling stay on this machine.
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const infra = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(infra, '..');
const out = join(infra, 'build', 'release');

console.log('Building the frontend…');
execSync('npm run build', { cwd: join(root, 'frontend'), stdio: 'inherit' });

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const skip = (p) => /(^|[\\/])(__pycache__|\.pytest_cache)([\\/]|$)/.test(p) || p.endsWith('.pyc');
cpSync(join(root, 'backend', 'app'), join(out, 'backend', 'app'), { recursive: true, filter: (p) => !skip(p) });

// Runtime requirements only: everything above the "# tests" marker.
const req = readFileSync(join(root, 'backend', 'requirements.txt'), 'utf8').split(/\r?\n/);
const cut = req.findIndex((l) => l.trim().toLowerCase().startsWith('# tests'));
writeFileSync(join(out, 'backend', 'requirements.txt'), (cut >= 0 ? req.slice(0, cut) : req).join('\n') + '\n');

cpSync(join(root, 'frontend', 'dist'), join(out, 'frontend'), { recursive: true });

mkdirSync(join(out, 'database', 'dml'), { recursive: true });
mkdirSync(join(out, 'database', 'migrations'), { recursive: true });
cpSync(join(root, 'database', 'schema.sql'), join(out, 'database', 'schema.sql'));
for (const dir of ['dml', 'migrations']) {
  const src = join(root, 'database', dir);
  if (!existsSync(src)) continue;
  for (const f of readdirSync(src).filter((f) => f.endsWith('.sql')).sort()) {
    cpSync(join(src, f), join(out, 'database', dir, f));
  }
}

cpSync(join(infra, 'server'), join(out, 'server'), { recursive: true });

// Scripts and config written on Windows must have Unix line endings to run on Linux.
const text = new Set(['.sh', '.conf', '.service', '.timer', '.sql', '.txt']);
const toLf = (dir) => {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) toLf(p);
    else if (text.has(extname(p))) writeFileSync(p, readFileSync(p, 'utf8').replace(/\r\n/g, '\n'));
  }
};
toLf(join(out, 'server'));
toLf(join(out, 'database'));
toLf(join(out, 'backend'));

console.log(`Release bundle ready: ${out}`);
