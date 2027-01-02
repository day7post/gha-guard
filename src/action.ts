#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const env = process.env;
const raw = env.GHA_GUARD_PATHS?.trim() || '.github/workflows';
const paths = raw.includes('\n') ? raw.split(/\r?\n/).map(path => path.trim()) : raw.split(/\s+/);
const args = paths.filter(Boolean);
if (args.some(path => path.startsWith('-'))) {
  console.error('Paths must not start with a flag.');
  process.exit(2);
}
if (env.GHA_GUARD_STRICT === 'true') args.push('--strict');
if (env.GHA_GUARD_SIMULATE !== 'false') args.push('--simulate');
args.push('--format', env.GHA_GUARD_FORMAT || 'pretty');
const result = spawnSync(process.execPath, [fileURLToPath(new URL('./cli.js', import.meta.url)), ...args], { stdio: 'inherit', shell: false });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 2;
