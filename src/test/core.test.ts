import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeDag,
  analyzeWorkflowContent,
  expandMatrix,
  formatSarif,
  MAX_MATRIX_COMBINATIONS,
  mergeAnalysisResults,
  RULES,
  scanExpressions,
} from '../index.js';

// Deterministic PRNG (Mulberry32) for reproducible property-based testing
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function forAll(iterations: number, seed: number, prop: (rng: () => number, i: number) => void): void {
  const rng = makeRng(seed);
  for (let i = 0; i < iterations; i++) {
    prop(rng, i);
  }
}

describe('gha-guard rule suite', () => {
  it('detects GHA003 env context in reusable workflow call (actions/runner#2372)', () => {
    const yml = `
name: Reusable
on: push
permissions:
  contents: read
jobs:
  call:
    uses: org/repo/.github/workflows/reusable.yml@0123456789abcdef0123456789abcdef01234567
    with:
      token: \${{ env.MY_VAR }}
`;
    const { diagnostics } = analyzeWorkflowContent('reusable.yml', yml);
    assert.ok(diagnostics.some((d) => d.ruleId === 'GHA003' && d.severity === 'error'));
  });

  it('detects GHA004 secrets in if: and undeclared needs reference', () => {
    const yml = `
name: BadContext
on: push
permissions: read-all
jobs:
  a:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - run: echo ok
  b:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    if: \${{ secrets.TOKEN != '' }}
    steps:
      - run: echo \${{ needs.a.outputs.foo }}
`;
    const { diagnostics } = analyzeWorkflowContent('bad-ctx.yml', yml);
    const gha004 = diagnostics.filter((d) => d.ruleId === 'GHA004');
    assert.equal(gha004.length, 2);
  });

  it('detects GHA006 script injection and GHA007 unpinned action and GHA008 pull_request_target', () => {
    const yml = `
name: Insecure
on: pull_request_target
jobs:
  pwn:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.pull_request.head.sha }}
      - run: echo "\${{ github.event.pull_request.title }}"
`;
    const { diagnostics } = analyzeWorkflowContent('insecure.yml', yml);
    assert.ok(diagnostics.some((d) => d.ruleId === 'GHA006'));
    assert.ok(diagnostics.some((d) => d.ruleId === 'GHA007'));
    assert.ok(diagnostics.some((d) => d.ruleId === 'GHA008'));
    assert.ok(diagnostics.some((d) => d.ruleId === 'GHA009'));
    assert.ok(diagnostics.some((d) => d.ruleId === 'GHA010'));
  });

  it('validates GHA011 workflow_dispatch schema with GitHub single-choice semantics', () => {
    const yml = `
name: Deploy
on:
  workflow_dispatch:
    inputs:
      env:
        type: choice
        required: true
        options: [staging, prod]
      targets:
        type: choice
        required: true
        options: [api, web, worker]
permissions: read-all
jobs:
  deploy:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - run: echo deploy
`;
    const ok = analyzeWorkflowContent('deploy.yml', yml, {
      dispatchPayload: { env: 'prod', targets: 'api' },
    });
    assert.equal(ok.diagnostics.filter((d) => d.ruleId === 'GHA011').length, 0);

    const multiple = analyzeWorkflowContent('deploy.yml', yml, { dispatchPayload: { env: 'prod', targets: 'api,web' } });
    assert.equal(multiple.diagnostics.filter(d => d.ruleId === 'GHA011').length, 1);

    const bad = analyzeWorkflowContent('deploy.yml', yml, {
      dispatchPayload: { env: 'qa', targets: 'api,unknown' },
    });
    assert.equal(bad.diagnostics.filter((d) => d.ruleId === 'GHA011').length, 2);
  });

  it('simulates DAG waves and matrix combinations', () => {
    const yml = `
name: CI
on: push
permissions: read-all
jobs:
  lint:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps: [{ run: echo lint }]
  test:
    needs: lint
    runs-on: ubuntu-latest
    timeout-minutes: 10
    strategy:
      matrix:
        node: [20, 22]
        os: [ubuntu-latest, macos-latest]
        exclude:
          - os: macos-latest
            node: 20
    steps: [{ run: echo test }]
  deploy:
    needs: [lint, test]
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps: [{ run: echo deploy }]
`;
    const { diagnostics, simulation } = analyzeWorkflowContent('ci.yml', yml, { simulate: true });
    assert.equal(diagnostics.length, 0);
    assert.ok(simulation);
    assert.deepEqual(simulation.waves, [['lint'], ['test'], ['deploy']]);
    assert.equal(simulation.totalCombinations, 5); // 1 + 3 + 1
  });
});

describe('property-based tests (forAll)', () => {
  it('Property 1: single-quoted literals inside ${{ }} never emit false-positive contexts, unclosed ${{ always flagged', () => {
    const fakeRoots = ['env.SECRET', 'secrets.TOKEN', 'github.event.issue.title', 'needs.foo.bar'];
    forAll(200, 101, (rng) => {
      const lit = fakeRoots[Math.floor(rng() * fakeRoots.length)];
      const expr = `\${{ '${lit}' == 'x''y' }}`;
      const spans = scanExpressions(expr);
      assert.equal(spans.length, 1);
      assert.equal(spans[0].unclosed, false);
      assert.equal(spans[0].contexts.length, 0, `Quoted literal "${lit}" leaked as context`);

      const unclosed = `\${{ github.sha == '${lit}'`;
      const uSpans = scanExpressions(unclosed);
      assert.equal(uSpans.length, 1);
      assert.equal(uSpans[0].unclosed, true);
    });
  });

  it('Property 2: DAG topological order invariant and cycle detection soundness', () => {
    forAll(200, 202, (rng) => {
      const count = 2 + Math.floor(rng() * 12);
      const names = Array.from({ length: count }, (_, idx) => `j${idx}`);
      const dagMap = new Map<string, string[]>();
      for (let i = 0; i < count; i++) {
        const deps: string[] = [];
        for (let prev = 0; prev < i; prev++) {
          if (rng() < 0.35) deps.push(names[prev]);
        }
        dagMap.set(names[i], deps);
      }

      const res = analyzeDag(dagMap);
      assert.equal(res.valid, true);
      assert.equal(res.order.length, count);
      const pos = new Map(res.order.map((name, idx) => [name, idx]));
      for (const [job, deps] of dagMap.entries()) {
        for (const dep of deps) {
          assert.ok((pos.get(dep) ?? -1) < (pos.get(job) ?? -1), `${dep} must precede ${job}`);
        }
      }

      // Inject a guaranteed cycle: j0 depends on j(count-1), and chain j(k) -> j(k-1)
      const cyclicMap = new Map(dagMap);
      cyclicMap.set(names[0], [names[count - 1]]);
      for (let k = 1; k < count; k++) {
        const cur = new Set(cyclicMap.get(names[k]) ?? []);
        cur.add(names[k - 1]);
        cyclicMap.set(names[k], [...cur]);
      }
      const cycRes = analyzeDag(cyclicMap);
      assert.equal(cycRes.valid, false);
      assert.ok(cycRes.cycle && cycRes.cycle.length >= 2);
    });
  });

  it('Property 3: Matrix expansion respects MAX_MATRIX_COMBINATIONS and exclude removes matching rows', () => {
    forAll(100, 303, (rng) => {
      const aLen = 1 + Math.floor(rng() * 8);
      const bLen = 1 + Math.floor(rng() * 8);
      const a = Array.from({ length: aLen }, (_, i) => `a${i}`);
      const b = Array.from({ length: bLen }, (_, i) => i);
      const matrix = {
        a,
        b,
        exclude: [{ a: 'a0', b: 0 }],
      };
      const exp = expandMatrix(matrix);
      assert.ok(exp.combinations.length <= MAX_MATRIX_COMBINATIONS);
      assert.equal(exp.invalidExcludeKeys.length, 0);
      for (const c of exp.combinations) {
        assert.ok(!(c.a === 'a0' && c.b === 0), 'Excluded combination must not appear');
      }
    });
  });

  it('Property 4: SARIF output invariant — valid schema, startLine >= 1, registered ruleId', () => {
    const samples = [
      'on: push\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: echo ${{ github.event.issue.title }}',
      'on: workflow_dispatch\njobs:\n  b:\n    uses: org/repo/.github/workflows/x.yml@v1\n    with:\n      x: ${{ env.FOO }}',
      'invalid: [yaml',
    ];
    forAll(30, 404, (_rng, i) => {
      const yml = samples[i % samples.length];
      const entry = analyzeWorkflowContent(`wf-${i}.yml`, yml);
      const merged = mergeAnalysisResults([entry], 1);
      const sarif = JSON.parse(formatSarif(merged)) as {
        version: string;
        runs: Array<{
          tool: { driver: { rules: Array<{ id: string }> } };
          results: Array<{
            ruleId: string;
            level: string;
            locations: Array<{ physicalLocation: { region: { startLine: number; startColumn: number } } }>;
          }>;
        }>;
      };
      assert.equal(sarif.version, '2.1.0');
      const ruleIds = new Set(sarif.runs[0].tool.driver.rules.map((r) => r.id));
      for (const r of sarif.runs[0].results) {
        assert.ok(ruleIds.has(r.ruleId) && RULES[r.ruleId], `Unregistered ruleId: ${r.ruleId}`);
        assert.ok(['error', 'warning', 'note'].includes(r.level));
        const reg = r.locations[0].physicalLocation.region;
        assert.ok(reg.startLine >= 1);
        assert.ok(reg.startColumn >= 1);
      }
    });
  });
});

it('accepts omitted required inputs with explicit defaults, rejects nonfinite numbers and unknown undeclared payload', () => {
  const yml = `on:
  workflow_dispatch:
    inputs:
      count:
        type: number
        required: true
        default: 1
      target:
        type: choice
        options: ['a,b', 'c']
        default: 'a,b'
permissions: read-all
jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps: [{ run: echo ok }]
`;
  const errors = (payload: Record<string, string>) => analyzeWorkflowContent('workflow.yml', yml, { dispatchPayload: payload }).diagnostics.filter(d => d.ruleId === 'GHA011');
  assert.equal(errors({}).length, 0);
  assert.equal(errors({target: 'a,b'}).length, 0);
  assert.equal(errors({count: 'Infinity'}).length, 1);
  assert.equal(errors({count: '  '}).length, 1);
  assert.equal(errors({target: 'a'}).length, 1);
  const noInputs = 'on:\n  workflow_dispatch: {}\n' + yml.slice(yml.indexOf('permissions:'));
  assert.equal(analyzeWorkflowContent('workflow.yml',noInputs,{dispatchPayload:{extra:'x'}}).diagnostics.filter(d => d.ruleId==='GHA011').length,1);
});
