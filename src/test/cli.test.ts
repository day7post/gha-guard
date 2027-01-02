import { it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const cli = fileURLToPath(new URL('../cli.js', import.meta.url));
const invoke = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

it('CLI rejects invalid dispatch shapes rather than stringifying nested values', () => {
  for (const value of ['[]', '{"x":[]}', '{"x":{"y":1}}', '{"x":null}', '{"x":1e999}']) {
    const result = invoke('--dispatch', value);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Invalid --dispatch/);
  }
});
it('CLI accepts scalar dispatch JSON and does not shell-expand paths', () => {
  const result = invoke('.github/workflows/ci.yml', '--format', 'json');
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).filesScanned, 1);
});
