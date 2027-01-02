#!/usr/bin/env node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { analyzeWorkflowContent, mergeAnalysisResults } from './analyzer.js';
import { formatJson, formatPretty, formatSarif } from './reporters.js';
import type { AnalyzeOptions } from './types.js';

const VERSION = '1.0.0';

function printHelp(): void {
  console.log(`gha-guard v${VERSION} — GitHub Actions static analyzer, security auditor & DAG simulator

Usage:
  gha-guard [paths...] [options]

Options:
  -s, --simulate            Simulate job DAG execution waves & matrix expansion
  -d, --dispatch <json>     Validate workflow_dispatch inputs against JSON string or file
  -f, --format <fmt>        Output format: pretty (default), json, sarif
      --strict              Treat warnings as errors (exit code 1)
      --no-color            Disable ANSI colors in pretty output
  -v, --version             Print version
  -h, --help                Show help

Examples:
  gha-guard
  gha-guard .github/workflows/ci.yml --simulate
  gha-guard .github/workflows/deploy.yml --dispatch '{"env":"prod","targets":"api"}'
  gha-guard --format sarif > results.sarif`);
}

function collectWorkflowFiles(targets: string[]): string[] {
  const files: string[] = [];
  const cwd = process.cwd();

  function walk(p: string): void {
    let st;
    try {
      st = statSync(p);
    } catch {
      console.error(`Path not found: ${p}`);
      process.exitCode = 2;
      return;
    }
    if (st.isFile()) {
      files.push(relative(cwd, p) || p);
      return;
    }
    if (st.isDirectory()) {
      for (const entry of readdirSync(p)) {
        const full = join(p, entry);
        const est = statSync(full);
        if (est.isFile() && (entry.endsWith('.yml') || entry.endsWith('.yaml'))) {
          files.push(relative(cwd, full) || full);
        }
      }
    }
  }

  for (const t of targets) {
    walk(t);
  }
  return files;
}

function parseDispatchArg(raw: string): Record<string, string> {
  try {
    let text = raw.trim();
    if (!text.startsWith('{') && !text.startsWith('[')) {
      text = readFileSync(raw, 'utf8');
    }
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected an object of dispatch input names and scalar values.');
    }
    const entries = Object.entries(parsed).map(([k, v]) => {
      if (!['string', 'number', 'boolean'].includes(typeof v) ||
          (typeof v === 'number' && !Number.isFinite(v))) {
        throw new Error(`Input "${k}" must be a string, number or boolean.`);
      }
      return [k, String(v)];
    });
    return Object.fromEntries(entries);
  } catch (err) {
    console.error(`Invalid --dispatch JSON or file: ${(err as Error).message}`);
    return process.exit(2);
  }
}

function main(): void {
  const args = process.argv.slice(2);
  const targets: string[] = [];
  let format: 'pretty' | 'json' | 'sarif' = 'pretty';
  let simulate = false;
  let strict = false;
  let useColor = process.stdout.isTTY ?? false;
  let dispatchPayload: Record<string, string> | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      printHelp();
      return;
    }
    if (arg === '-v' || arg === '--version') {
      console.log(VERSION);
      return;
    }
    if (arg === '-s' || arg === '--simulate') {
      simulate = true;
      continue;
    }
    if (arg === '--strict') {
      strict = true;
      continue;
    }
    if (arg === '--no-color') {
      useColor = false;
      continue;
    }
    if (arg === '-f' || arg === '--format') {
      const next = args[++i];
      if (next !== 'pretty' && next !== 'json' && next !== 'sarif') {
        console.error(`Unsupported format: ${next}`);
        process.exit(2);
      }
      format = next;
      continue;
    }
    if (arg === '-d' || arg === '--dispatch') {
      const next = args[++i];
      if (!next) {
        console.error('Missing value for --dispatch');
        process.exit(2);
      }
      dispatchPayload = parseDispatchArg(next);
      continue;
    }
    targets.push(arg);
  }

  const effectiveTargets = targets.length > 0 ? targets : ['.github/workflows'];
  const files = collectWorkflowFiles(effectiveTargets);
  if (process.exitCode === 2) return;

  if (files.length === 0) {
    console.log('No workflow YAML files found.');
    return;
  }

  const opts: AnalyzeOptions = { simulate, dispatchPayload };
  const t0 = performance.now();
  const entries = files.map((file) => {
    const content = readFileSync(file, 'utf8');
    return analyzeWorkflowContent(file, content, opts);
  });
  const result = mergeAnalysisResults(entries, performance.now() - t0);

  if (format === 'json') {
    console.log(formatJson(result));
  } else if (format === 'sarif') {
    console.log(formatSarif(result));
  } else {
    console.log(formatPretty(result, useColor));
  }

  const hasErrors = result.diagnostics.some((d) => d.severity === 'error');
  const hasWarnings = result.diagnostics.some((d) => d.severity === 'warning');
  if (hasErrors || (strict && hasWarnings)) {
    process.exitCode = 1;
  }
}

main();
