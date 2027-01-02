import { LineCounter, isMap, isPair, isScalar, isSeq, parseDocument, type Node } from 'yaml';
import { analyzeDag, expandMatrix } from './dag.js';
import { isUntrustedContextPath, scanExpressions } from './expr.js';
import { RULES } from './rules.js';
import type {
  AnalyzeOptions,
  AnalysisResult,
  Diagnostic,
  JobSimulation,
  WorkflowSimulation,
} from './types.js';

const SHA_PIN_RE = /^[^@\s]+@[0-9a-fA-F]{40}$/;

function posOf(node: Node | null | undefined, lc: LineCounter): { line: number; column: number } {
  if (node && Array.isArray(node.range)) {
    const p = lc.linePos(node.range[0]);
    return { line: Math.max(1, p.line), column: Math.max(1, p.col) };
  }
  return { line: 1, column: 1 };
}

function getMapValue(mapNode: Node | null | undefined, key: string): Node | undefined {
  if (!isMap(mapNode)) return undefined;
  for (const item of mapNode.items) {
    if (isPair(item) && isScalar(item.key) && String(item.key.value) === key) {
      return item.value as Node | undefined;
    }
  }
  return undefined;
}

function emit(
  diags: Diagnostic[],
  ruleId: string,
  file: string,
  line: number,
  column: number,
  message: string,
  suggestion?: string
): void {
  const meta = RULES[ruleId];
  diags.push({
    ruleId,
    severity: meta ? meta.severity : 'error',
    message,
    file,
    line: Math.max(1, line),
    column: Math.max(1, column),
    suggestion,
  });
}

function extractTriggers(onVal: unknown): string[] {
  if (typeof onVal === 'string') return [onVal];
  if (Array.isArray(onVal)) return onVal.map(String);
  if (onVal && typeof onVal === 'object') return Object.keys(onVal as Record<string, unknown>);
  return [];
}

function validateDispatchSchema(
  onNode: Node | undefined,
  lc: LineCounter,
  file: string,
  diags: Diagnostic[],
  payload?: Record<string, string>
): void {
  const dispatchNode = getMapValue(onNode, 'workflow_dispatch');
  if (!dispatchNode || !isMap(dispatchNode)) {
    if (payload && Object.keys(payload).length > 0) {
      const pos = posOf(onNode, lc);
      emit(
        diags,
        'GHA011',
        file,
        pos.line,
        pos.column,
        'Dispatch payload provided, but workflow does not define on.workflow_dispatch.'
      );
    }
    return;
  }

  const inputsNode = getMapValue(dispatchNode, 'inputs');
  if (!inputsNode || !isMap(inputsNode)) {
    if (payload && Object.keys(payload).length) {
      const pos = posOf(dispatchNode, lc);
      emit(diags, 'GHA011', file, pos.line, pos.column, 'Dispatch payload provided, but no workflow_dispatch inputs are declared.');
    }
    return;
  }

  const validTypes = new Set(['string', 'boolean', 'number', 'choice', 'environment']);
  const declaredInputs = new Map<string, { type: string; required: boolean; hasDefault: boolean; options?: string[] }>();

  for (const pair of inputsNode.items) {
    if (!isPair(pair) || !isScalar(pair.key)) continue;
    const inputName = String(pair.key.value);
    const inputDef = pair.value as Node | undefined;
    const pos = posOf(pair.key, lc);

    if (!isMap(inputDef)) {
      emit(diags, 'GHA011', file, pos.line, pos.column, `workflow_dispatch input "${inputName}" must be a mapping.`);
      continue;
    }

    const typeNode = getMapValue(inputDef, 'type');
    const typeVal = isScalar(typeNode) && typeNode.value != null ? String(typeNode.value) : 'string';
    if (!validTypes.has(typeVal)) {
      const tPos = posOf(typeNode ?? pair.key, lc);
      emit(
        diags,
        'GHA011',
        file,
        tPos.line,
        tPos.column,
        `Input "${inputName}" has unknown type "${typeVal}". Expected one of: string, boolean, number, choice, environment.`
      );
    }

    const requiredNode = getMapValue(inputDef, 'required');
    const required = isScalar(requiredNode) && requiredNode.value === true;

    let options: string[] | undefined;
    if (typeVal === 'choice') {
      const optNode = getMapValue(inputDef, 'options');
      if (!isSeq(optNode) || optNode.items.length === 0) {
        emit(
          diags,
          'GHA011',
          file,
          pos.line,
          pos.column,
          `Choice input "${inputName}" must define a non-empty "options" list.`
        );
      } else {
        options = optNode.items
          .filter((item) => isScalar(item) && item.value != null)
          .map((item) => String((item as { value: unknown }).value));
      }
    }

    const defaultNode = getMapValue(inputDef, 'default');
    if (isScalar(defaultNode) && defaultNode.value !== undefined && defaultNode.value !== null) {
      const defStr = String(defaultNode.value);
      const dPos = posOf(defaultNode, lc);
      if (typeVal === 'choice' && options && !options.includes(defStr)) {
        emit(
          diags,
          'GHA011',
          file,
          dPos.line,
          dPos.column,
          `Default value "${defStr}" for choice input "${inputName}" is not in options [${options.join(', ')}].`
        );
      } else if (typeVal === 'boolean' && defStr !== 'true' && defStr !== 'false') {
        emit(
          diags,
          'GHA011',
          file,
          dPos.line,
          dPos.column,
          `Default value "${defStr}" for boolean input "${inputName}" must be true or false.`
        );
      } else if (typeVal === 'number' && (defStr.trim() === '' || !Number.isFinite(Number(defStr)))) {
        emit(
          diags,
          'GHA011',
          file,
          dPos.line,
          dPos.column,
          `Default value "${defStr}" for number input "${inputName}" must be numeric.`
        );
      }
    }

    const hasDefault = isScalar(defaultNode) && defaultNode.value !== undefined && defaultNode.value !== null;
    declaredInputs.set(inputName, { type: typeVal, required, hasDefault, options });
  }

  if (payload) {
    const pos = posOf(inputsNode, lc);
    for (const [name, meta] of declaredInputs.entries()) {
      const val = Object.hasOwn(payload, name) ? payload[name] : undefined;
      if (meta.required && !meta.hasDefault && val === undefined) {
        emit(diags, 'GHA011', file, pos.line, pos.column, `Missing required workflow_dispatch input "${name}".`);
        continue;
      }
      if (val !== undefined && meta.type === 'choice' && meta.options) {
        // GitHub choice is single-select. A comma can be part of one exact declared option.
        if (!meta.options.includes(val)) {
          emit(diags, 'GHA011', file, pos.line, pos.column,
            `Dispatch value "${val}" for "${name}" must match one allowed option [${meta.options.join(', ')}].`);
        }
      } else if (val !== undefined && meta.type === 'number' && (val.trim() === '' || !Number.isFinite(Number(val)))) {
        emit(diags, 'GHA011', file, pos.line, pos.column, `Dispatch value "${val}" for "${name}" must be a number.`);
      } else if (val !== undefined && meta.type === 'boolean' && val !== 'true' && val !== 'false') {
        emit(diags, 'GHA011', file, pos.line, pos.column, `Dispatch value "${val}" for "${name}" must be true or false.`);
      }
    }
    for (const key of Object.keys(payload)) {
      if (!declaredInputs.has(key)) {
        emit(diags, 'GHA011', file, pos.line, pos.column, `Unknown workflow_dispatch input "${key}" in payload.`);
      }
    }
  }
}

function scanNodeExpressions(
  node: Node | undefined,
  lc: LineCounter,
  file: string,
  diags: Diagnostic[],
  opts: {
    inIf?: boolean;
    inRun?: boolean;
    inReusableCall?: boolean;
    declaredNeeds?: Set<string>;
  }
): void {
  if (!node) return;

  if (isScalar(node) && typeof node.value === 'string') {
    const spans = scanExpressions(node.value);
    const pos = posOf(node, lc);

    for (const span of spans) {
      if (span.unclosed) {
        emit(diags, 'GHA002', file, pos.line, pos.column, `Unclosed expression "${span.raw.slice(0, 40)}".`);
        continue;
      }
      if (span.empty) {
        emit(diags, 'GHA002', file, pos.line, pos.column, 'Empty GitHub Actions expression "${{ }}".');
        continue;
      }

      for (const ctx of span.contexts) {
        if (opts.inReusableCall && ctx.root === 'env') {
          emit(
            diags,
            'GHA003',
            file,
            pos.line,
            pos.column,
            `Invalid "${ctx.path}" in reusable workflow job: "env" context is not available on jobs.<id>.uses (actions/runner#2372).`,
            'Pass values via job inputs, vars, or secrets instead of env.'
          );
        }

        if (opts.inIf && ctx.root === 'secrets') {
          emit(
            diags,
            'GHA004',
            file,
            pos.line,
            pos.column,
            `Cannot reference "${ctx.path}" directly inside an "if:" condition.`,
            'Assign the secret to a job/step env var or check availability via a prior output.'
          );
        }

        if (ctx.root === 'needs' && opts.declaredNeeds) {
          const parts = ctx.path.split('.');
          if (parts.length >= 2 && !opts.declaredNeeds.has(parts[1])) {
            emit(
              diags,
              'GHA004',
              file,
              pos.line,
              pos.column,
              `Reference to "${ctx.path}" targets job "${parts[1]}", which is not listed in this job's "needs".`
            );
          }
        }

        if (opts.inRun && isUntrustedContextPath(ctx.path)) {
          emit(
            diags,
            'GHA006',
            file,
            pos.line,
            pos.column,
            `Untrusted context "${ctx.path}" interpolated directly in "run:" script (script injection risk).`,
            `Bind "${ctx.path}" to an environment variable under "env:" and reference "$ENV_VAR" in shell.`
          );
        }
      }
    }
    return;
  }

  if (isSeq(node)) {
    for (const item of node.items) {
      scanNodeExpressions(item as Node, lc, file, diags, opts);
    }
    return;
  }

  if (isMap(node)) {
    for (const pair of node.items) {
      if (!isPair(pair)) continue;
      const keyName = isScalar(pair.key) ? String(pair.key.value) : '';
      scanNodeExpressions(pair.value as Node, lc, file, diags, {
        ...opts,
        inIf: opts.inIf || keyName === 'if',
        inRun: opts.inRun || keyName === 'run',
      });
    }
  }
}

export function analyzeWorkflowContent(
  file: string,
  content: string,
  options: AnalyzeOptions = {}
): { diagnostics: Diagnostic[]; simulation?: WorkflowSimulation } {
  const diags: Diagnostic[] = [];
  const lc = new LineCounter();
  const doc = parseDocument(content, { lineCounter: lc, keepSourceTokens: true });

  for (const err of doc.errors) {
    const pos = err.pos ? lc.linePos(err.pos[0]) : { line: 1, col: 1 };
    emit(diags, 'GHA001', file, pos.line, pos.col, `YAML syntax error: ${err.message}`);
  }

  const root = doc.contents;
  if (!isMap(root)) {
    emit(diags, 'GHA001', file, 1, 1, 'Workflow root must be a YAML mapping.');
    return { diagnostics: diags };
  }

  const onNode = getMapValue(root, 'on');
  const jobsNode = getMapValue(root, 'jobs');

  if (!onNode) {
    emit(diags, 'GHA001', file, 1, 1, 'Missing required top-level "on" trigger definition.');
  }
  if (!jobsNode || !isMap(jobsNode)) {
    emit(diags, 'GHA001', file, 1, 1, 'Missing or invalid top-level "jobs" mapping.');
    return { diagnostics: diags };
  }

  const rawJson = doc.toJS() as Record<string, unknown> | null;
  const triggers = extractTriggers(rawJson?.on);
  const hasPullRequestTarget = triggers.includes('pull_request_target');

  // Check top-level permissions (GHA009)
  const permNode = getMapValue(root, 'permissions');
  if (!permNode) {
    emit(
      diags,
      'GHA009',
      file,
      1,
      1,
      'Top-level "permissions" is omitted; workflow inherits default token permissions.',
      'Add "permissions: read-all" or explicit minimal scopes (e.g. "permissions: { contents: read }").'
    );
  } else if (isScalar(permNode) && String(permNode.value) === 'write-all') {
    const pos = posOf(permNode, lc);
    emit(
      diags,
      'GHA009',
      file,
      pos.line,
      pos.column,
      'Top-level "permissions: write-all" violates least privilege.'
    );
  }

  // Validate workflow_dispatch inputs & optional payload (GHA011)
  validateDispatchSchema(onNode, lc, file, diags, options.dispatchPayload);

  // Collect jobs for DAG & per-job checks
  const jobNeeds = new Map<string, string[]>();
  const jobPos = new Map<string, { line: number; column: number }>();
  const jobMeta = new Map<
    string,
    { isReusable: boolean; matrixCount: number; matrixSamples: Record<string, unknown>[] }
  >();

  for (const pair of jobsNode.items) {
    if (!isPair(pair) || !isScalar(pair.key)) continue;
    const jobId = String(pair.key.value);
    const jobNode = pair.value as Node | undefined;
    const pos = posOf(pair.key, lc);
    jobPos.set(jobId, pos);

    if (!isMap(jobNode)) {
      emit(diags, 'GHA001', file, pos.line, pos.column, `Job "${jobId}" must be a YAML mapping.`);
      jobNeeds.set(jobId, []);
      continue;
    }

    // Parse needs
    const needsNode = getMapValue(jobNode, 'needs');
    const needsList: string[] = [];
    if (isScalar(needsNode) && needsNode.value != null) {
      needsList.push(String(needsNode.value));
    } else if (isSeq(needsNode)) {
      for (const item of needsNode.items) {
        if (isScalar(item) && item.value != null) {
          needsList.push(String(item.value));
        }
      }
    }
    jobNeeds.set(jobId, needsList);

    const usesNode = getMapValue(jobNode, 'uses');
    const isReusable = !!usesNode;

    // GHA010: timeout-minutes for standard jobs
    if (!isReusable && !getMapValue(jobNode, 'timeout-minutes')) {
      emit(
        diags,
        'GHA010',
        file,
        pos.line,
        pos.column,
        `Job "${jobId}" has no "timeout-minutes" (defaults to 360 minutes).`,
        'Set "timeout-minutes: 30" (or appropriate bound) to prevent hung jobs from wasting quota.'
      );
    }

    // Matrix expansion & GHA012
    let matrixCount = 1;
    let matrixSamples: Record<string, unknown>[] = [{}];
    const strategyNode = getMapValue(jobNode, 'strategy');
    if (isMap(strategyNode)) {
      const matrixNode = getMapValue(strategyNode, 'matrix');
      if (matrixNode) {
        const rawMatrix = (rawJson?.jobs as Record<string, Record<string, unknown>>)?.[jobId]?.strategy as
          | { matrix?: Record<string, unknown> }
          | undefined;
        const expanded = expandMatrix(rawMatrix?.matrix);
        matrixCount = expanded.combinations.length;
        matrixSamples = expanded.combinations.slice(0, 5);
        if (expanded.invalidExcludeKeys.length > 0) {
          const mPos = posOf(matrixNode, lc);
          emit(
            diags,
            'GHA012',
            file,
            mPos.line,
            mPos.column,
            `Matrix exclude in job "${jobId}" references unknown key(s): ${[...new Set(expanded.invalidExcludeKeys)].join(', ')}.`
          );
        }
      }
    }
    jobMeta.set(jobId, { isReusable, matrixCount, matrixSamples });

    const declaredNeeds = new Set(needsList);

    // Reusable workflow checks (GHA003 + GHA007)
    if (isReusable) {
      if (isScalar(usesNode) && typeof usesNode.value === 'string') {
        const ref = usesNode.value.trim();
        if (!ref.startsWith('./') && !SHA_PIN_RE.test(ref)) {
          const uPos = posOf(usesNode, lc);
          emit(
            diags,
            'GHA007',
            file,
            uPos.line,
            uPos.column,
            `Reusable workflow "${ref}" is not pinned to a 40-character commit SHA.`
          );
        }
      }
      scanNodeExpressions(jobNode, lc, file, diags, {
        inReusableCall: true,
        declaredNeeds,
      });
      continue;
    }

    // Standard job steps checks
    const stepsNode = getMapValue(jobNode, 'steps');
    if (isSeq(stepsNode)) {
      for (const stepItem of stepsNode.items) {
        if (!isMap(stepItem)) continue;
        const stepUses = getMapValue(stepItem, 'uses');
        if (isScalar(stepUses) && typeof stepUses.value === 'string') {
          const ref = stepUses.value.trim();
          const uPos = posOf(stepUses, lc);
          if (!ref.startsWith('./') && !ref.startsWith('docker://') && !SHA_PIN_RE.test(ref)) {
            emit(
              diags,
              'GHA007',
              file,
              uPos.line,
              uPos.column,
              `Action "${ref}" is not pinned to a full 40-character commit SHA.`,
              'Pin third-party actions to a commit SHA (e.g. actions/checkout@<40-char-sha> # v4).'
            );
          }

          // GHA008: pull_request_target + checkout of PR head
          if (hasPullRequestTarget && ref.startsWith('actions/checkout')) {
            const withNode = getMapValue(stepItem, 'with');
            const refNode = getMapValue(withNode, 'ref');
            if (isScalar(refNode) && typeof refNode.value === 'string') {
              const refStr = refNode.value;
              if (
                refStr.includes('github.event.pull_request.head') ||
                refStr.includes('github.head_ref')
              ) {
                const rPos = posOf(refNode, lc);
                emit(
                  diags,
                  'GHA008',
                  file,
                  rPos.line,
                  rPos.column,
                  `pull_request_target checks out untrusted PR head ("${refStr}").`,
                  'Use pull_request trigger for untrusted code or avoid passing secrets/write permissions.'
                );
              }
            }
          }
        }
        scanNodeExpressions(stepItem, lc, file, diags, { declaredNeeds });
      }
    }

    // Also scan job-level if/env/outputs
    for (const jPair of jobNode.items) {
      if (!isPair(jPair) || !isScalar(jPair.key)) continue;
      const k = String(jPair.key.value);
      if (k === 'steps') continue;
      scanNodeExpressions(jPair.value as Node, lc, file, diags, {
        inIf: k === 'if',
        declaredNeeds,
      });
    }
  }

  // DAG analysis (GHA005)
  const dag = analyzeDag(jobNeeds);
  for (const miss of dag.missingDeps) {
    const pos = jobPos.get(miss.job) ?? { line: 1, column: 1 };
    emit(
      diags,
      'GHA005',
      file,
      pos.line,
      pos.column,
      `Job "${miss.job}" depends on unknown job "${miss.missing}" in "needs".`
    );
  }
  if (dag.cycle && dag.cycle.length > 0) {
    const pos = jobPos.get(dag.cycle[0]) ?? { line: 1, column: 1 };
    emit(
      diags,
      'GHA005',
      file,
      pos.line,
      pos.column,
      `Circular job dependency detected: ${dag.cycle.join(' -> ')}.`
    );
  }

  let simulation: WorkflowSimulation | undefined;
  if (options.simulate) {
    const jobs: JobSimulation[] = [];
    let totalCombinations = 0;
    for (const [id, needs] of jobNeeds.entries()) {
      const meta = jobMeta.get(id) ?? { isReusable: false, matrixCount: 1, matrixSamples: [{}] };
      totalCombinations += meta.matrixCount;
      jobs.push({
        id,
        needs,
        wave: dag.jobWave.get(id) ?? 0,
        matrixCount: meta.matrixCount,
        matrixSamples: meta.matrixSamples,
        isReusable: meta.isReusable,
      });
    }
    simulation = {
      file,
      name: typeof rawJson?.name === 'string' ? rawJson.name : file,
      triggers,
      waves: dag.waves,
      jobs,
      totalCombinations,
    };
  }

  return { diagnostics: diags, simulation };
}

export function mergeAnalysisResults(
  entries: Array<{ diagnostics: Diagnostic[]; simulation?: WorkflowSimulation }>,
  durationMs: number
): AnalysisResult {
  const diagnostics: Diagnostic[] = [];
  const simulations: WorkflowSimulation[] = [];
  for (const e of entries) {
    diagnostics.push(...e.diagnostics);
    if (e.simulation) simulations.push(e.simulation);
  }
  return {
    diagnostics,
    simulations,
    filesScanned: entries.length,
    durationMs,
  };
}
