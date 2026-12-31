import { performance } from 'node:perf_hooks';
import { analyzeWorkflowContent } from '../analyzer.js';
import { scanExpressions } from '../expr.js';

// Naive baseline: multi-pass regex + line splitting for comparison
function naiveExpressionScan(input: string): number {
  let count = 0;
  const re = /\$\{\{[\s\S]*?\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input)) !== null) {
    const body = m[0];
    if (/\benv\.[A-Za-z0-9_]+/.test(body)) count++;
    if (/\bsecrets\.[A-Za-z0-9_]+/.test(body)) count++;
    if (/\bneeds\.[A-Za-z0-9_]+/.test(body)) count++;
    if (/\bgithub\.event\.[A-Za-z0-9_.]+/.test(body)) count++;
  }
  return count;
}

const SAMPLE_WORKFLOW = `
name: Benchmark CI
on:
  push:
    branches: [main]
  workflow_dispatch:
    inputs:
      target:
        type: choice
        options: [all, api, web]
        default: all
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    strategy:
      matrix:
        node: [20, 22]
        os: [ubuntu-latest, macos-latest]
    steps:
      - uses: actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11
      - run: echo "Building \${{ matrix.node }} on \${{ matrix.os }} with \${{ inputs.target }}"
  test:
    needs: build
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - run: echo "Testing \${{ needs.build.result }}"
  deploy:
    needs: [build, test]
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - run: echo "Deploying \${{ github.sha }}"
`;

function main(): void {
  const exprIterations = 50_000;
  const sampleExpr = Array.from({ length: 20 }, (_, i) => `\${{ env.VAR_${i} == 'secrets.FAKE' && needs.job_${i}.outputs.ok }}`).join(' ');

  // Warmup
  for (let i = 0; i < 1000; i++) {
    scanExpressions(sampleExpr);
    naiveExpressionScan(sampleExpr);
  }

  const tFast0 = performance.now();
  let fastCount = 0;
  for (let i = 0; i < exprIterations; i++) {
    fastCount += scanExpressions(sampleExpr).length;
  }
  const fastMs = performance.now() - tFast0;

  const tNaive0 = performance.now();
  let naiveCount = 0;
  for (let i = 0; i < exprIterations; i++) {
    naiveCount += naiveExpressionScan(sampleExpr);
  }
  const naiveMs = performance.now() - tNaive0;

  const wfIterations = 1_000;
  const tWf0 = performance.now();
  for (let i = 0; i < wfIterations; i++) {
    analyzeWorkflowContent('bench.yml', SAMPLE_WORKFLOW, { simulate: true });
  }
  const wfMs = performance.now() - tWf0;

  console.log(`Expression scanner (${exprIterations}x): fast=${fastMs.toFixed(2)}ms (tokens=${fastCount}), naive=${naiveMs.toFixed(2)}ms (hits=${naiveCount})`);
  console.log(`Full workflow analysis + DAG + matrix sim (${wfIterations}x): ${wfMs.toFixed(2)}ms (${(wfMs / wfIterations).toFixed(3)}ms/workflow)`);
}

main();
