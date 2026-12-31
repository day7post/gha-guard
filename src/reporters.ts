import { RULES } from './rules.js';
import type { AnalysisResult, Diagnostic, Severity } from './types.js';

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
};

function colorize(text: string, code: string, useColor: boolean): string {
  return useColor ? `${code}${text}${ANSI.reset}` : text;
}

function severityColor(sev: Severity): string {
  if (sev === 'error') return ANSI.red;
  if (sev === 'warning') return ANSI.yellow;
  return ANSI.cyan;
}

export function formatPretty(result: AnalysisResult, useColor = true): string {
  const lines: string[] = [];
  const byFile = new Map<string, Diagnostic[]>();

  for (const d of result.diagnostics) {
    const arr = byFile.get(d.file);
    if (arr) arr.push(d);
    else byFile.set(d.file, [d]);
  }

  for (const [file, diags] of byFile.entries()) {
    lines.push(colorize(file, ANSI.bold, useColor));
    for (const d of diags) {
      const loc = colorize(`${d.line}:${d.column}`, ANSI.dim, useColor);
      const sev = colorize(d.severity.toUpperCase().padEnd(7), severityColor(d.severity), useColor);
      const rule = colorize(d.ruleId, ANSI.cyan, useColor);
      lines.push(`  ${loc.padEnd(useColor ? 16 : 8)} ${sev} ${rule}  ${d.message}`);
      if (d.suggestion) {
        lines.push(`           ${colorize('hint:', ANSI.dim, useColor)} ${d.suggestion}`);
      }
    }
    lines.push('');
  }

  if (result.simulations.length > 0) {
    lines.push(colorize('DAG & Matrix Simulation:', ANSI.bold, useColor));
    for (const sim of result.simulations) {
      lines.push(`  ${sim.name} (${sim.file}) — triggers: [${sim.triggers.join(', ')}]`);
      if (sim.waves.length === 0) {
        lines.push('    (No valid execution waves due to DAG cycle)');
      } else {
        for (let w = 0; w < sim.waves.length; w++) {
          const jobLabels = sim.waves[w].map((id) => {
            const j = sim.jobs.find((item) => item.id === id);
            return j && j.matrixCount > 1 ? `${id} (x${j.matrixCount})` : id;
          });
          lines.push(`    Wave ${w + 1}: ${jobLabels.join(' | ')}`);
        }
      }
      lines.push(`    Total job runs: ${sim.totalCombinations}`);
      lines.push('');
    }
  }

  const errors = result.diagnostics.filter((d) => d.severity === 'error').length;
  const warnings = result.diagnostics.filter((d) => d.severity === 'warning').length;
  const summaryColor = errors > 0 ? ANSI.red : warnings > 0 ? ANSI.yellow : ANSI.green;
  const summary = `Scanned ${result.filesScanned} workflow(s) in ${result.durationMs.toFixed(1)}ms — ${errors} error(s), ${warnings} warning(s).`;
  lines.push(colorize(summary, summaryColor, useColor));

  return lines.join('\n');
}

export function formatJson(result: AnalysisResult): string {
  return JSON.stringify(result, null, 2);
}

function toSarifLevel(sev: Severity): 'error' | 'warning' | 'note' {
  if (sev === 'error') return 'error';
  if (sev === 'warning') return 'warning';
  return 'note';
}

export function formatSarif(result: AnalysisResult): string {
  const rules = Object.values(RULES).map((r) => ({
    id: r.id,
    name: r.title,
    shortDescription: { text: r.title },
    fullDescription: { text: r.description },
    defaultConfiguration: { level: toSarifLevel(r.severity) },
    properties: { category: r.category },
  }));

  const results = result.diagnostics.map((d) => ({
    ruleId: d.ruleId,
    level: toSarifLevel(d.severity),
    message: { text: d.suggestion ? `${d.message} Hint: ${d.suggestion}` : d.message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: d.file.replace(/\\/g, '/') },
          region: {
            startLine: Math.max(1, d.line),
            startColumn: Math.max(1, d.column),
          },
        },
      },
    ],
  }));

  const sarif = {
    $schema: 'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'gha-guard',
            version: '1.0.0',
            informationUri: 'https://github.com/day7post/gha-guard',
            rules,
          },
        },
        results,
      },
    ],
  };

  return JSON.stringify(sarif, null, 2);
}
