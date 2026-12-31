export const MAX_MATRIX_COMBINATIONS = 256;

export interface DagResult {
  valid: boolean;
  order: string[];
  waves: string[][];
  jobWave: Map<string, number>;
  cycle: string[] | null;
  missingDeps: Array<{ job: string; missing: string }>;
}

/**
 * O(V + E) Kahn's topological sort with wave computation and cycle path extraction.
 */
export function analyzeDag(jobNeeds: Map<string, string[]>): DagResult {
  const names = Array.from(jobNeeds.keys());
  const n = names.length;
  const idxMap = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    idxMap.set(names[i], i);
  }

  const adj: number[][] = Array.from({ length: n }, () => []);
  const inDegree = new Int32Array(n);
  const missingDeps: Array<{ job: string; missing: string }> = [];

  for (let i = 0; i < n; i++) {
    const job = names[i];
    const deps = jobNeeds.get(job) ?? [];
    for (let k = 0; k < deps.length; k++) {
      const depName = deps[k];
      const depIdx = idxMap.get(depName);
      if (depIdx === undefined) {
        missingDeps.push({ job, missing: depName });
      } else {
        adj[depIdx].push(i);
        inDegree[i]++;
      }
    }
  }

  // Kahn's algorithm with preallocated queue
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const waveIdx = new Int32Array(n);

  for (let i = 0; i < n; i++) {
    if (inDegree[i] === 0) {
      queue[tail++] = i;
      waveIdx[i] = 0;
    }
  }

  const order: string[] = [];
  let maxWave = 0;

  while (head < tail) {
    const u = queue[head++];
    order.push(names[u]);
    const nextWave = waveIdx[u] + 1;
    const neighbors = adj[u];
    for (let k = 0; k < neighbors.length; k++) {
      const v = neighbors[k];
      if (nextWave > waveIdx[v]) {
        waveIdx[v] = nextWave;
      }
      if (waveIdx[v] > maxWave) {
        maxWave = waveIdx[v];
      }
      inDegree[v]--;
      if (inDegree[v] === 0) {
        queue[tail++] = v;
      }
    }
  }

  if (order.length < n) {
    const cycle = findCycle(names, idxMap, jobNeeds);
    return {
      valid: false,
      order: [],
      waves: [],
      jobWave: new Map(),
      cycle,
      missingDeps,
    };
  }

  const waves: string[][] = Array.from({ length: maxWave + 1 }, () => []);
  const jobWave = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const w = waveIdx[i];
    waves[w].push(names[i]);
    jobWave.set(names[i], w);
  }

  return {
    valid: missingDeps.length === 0,
    order,
    waves,
    jobWave,
    cycle: null,
    missingDeps,
  };
}

function findCycle(
  names: string[],
  idxMap: Map<string, number>,
  jobNeeds: Map<string, string[]>
): string[] {
  const n = names.length;
  // 0 = unvisited, 1 = visiting, 2 = done
  const state = new Uint8Array(n);
  const stack: number[] = [];

  function dfs(u: number): string[] | null {
    state[u] = 1;
    stack.push(u);
    const deps = jobNeeds.get(names[u]) ?? [];
    for (let k = 0; k < deps.length; k++) {
      const v = idxMap.get(deps[k]);
      if (v === undefined) continue;
      if (state[v] === 1) {
        const start = stack.indexOf(v);
        const cycleIds = stack.slice(start).map((idx) => names[idx]);
        cycleIds.push(names[v]);
        return cycleIds.reverse();
      }
      if (state[v] === 0) {
        const found = dfs(v);
        if (found) return found;
      }
    }
    stack.pop();
    state[u] = 2;
    return null;
  }

  for (let i = 0; i < n; i++) {
    if (state[i] === 0) {
      const found = dfs(i);
      if (found) return found;
    }
  }
  return [];
}

export interface MatrixExpansion {
  combinations: Record<string, unknown>[];
  truncated: boolean;
  invalidExcludeKeys: string[];
}

/**
 * Expands a GitHub Actions `strategy.matrix` object (supporting `exclude` and `include`)
 * with a bounded combination cap to prevent OOM on adversarial inputs.
 */
export function expandMatrix(matrixObj: Record<string, unknown> | undefined): MatrixExpansion {
  if (!matrixObj || typeof matrixObj !== 'object') {
    return { combinations: [{}], truncated: false, invalidExcludeKeys: [] };
  }

  const axisKeys: string[] = [];
  const axisValues: unknown[][] = [];

  for (const [k, v] of Object.entries(matrixObj)) {
    if (k === 'include' || k === 'exclude') continue;
    if (Array.isArray(v) && v.length > 0) {
      axisKeys.push(k);
      axisValues.push(v);
    }
  }

  let combos: Record<string, unknown>[] = axisKeys.length > 0 ? [{}] : [];
  let truncated = false;

  for (let a = 0; a < axisKeys.length; a++) {
    const key = axisKeys[a];
    const vals = axisValues[a];
    const next: Record<string, unknown>[] = [];
    for (let c = 0; c < combos.length; c++) {
      for (let v = 0; v < vals.length; v++) {
        next.push({ ...combos[c], [key]: vals[v] });
        if (next.length >= MAX_MATRIX_COMBINATIONS) {
          truncated = true;
          break;
        }
      }
      if (truncated) break;
    }
    combos = next;
    if (truncated) break;
  }

  const axisKeySet = new Set(axisKeys);
  const invalidExcludeKeys: string[] = [];

  if (Array.isArray(matrixObj.exclude)) {
    const excludes = matrixObj.exclude.filter(
      (e): e is Record<string, unknown> => !!e && typeof e === 'object'
    );
    for (const ex of excludes) {
      for (const k of Object.keys(ex)) {
        if (!axisKeySet.has(k)) {
          invalidExcludeKeys.push(k);
        }
      }
    }
    combos = combos.filter((combo) => {
      for (const ex of excludes) {
        let match = true;
        for (const [k, v] of Object.entries(ex)) {
          if (combo[k] !== v) {
            match = false;
            break;
          }
        }
        if (match) return false;
      }
      return true;
    });
  }

  if (Array.isArray(matrixObj.include)) {
    const includes = matrixObj.include.filter(
      (inc): inc is Record<string, unknown> => !!inc && typeof inc === 'object'
    );
    for (const inc of includes) {
      let matchedAny = false;
      for (let i = 0; i < combos.length; i++) {
        const combo = combos[i];
        let matchesAxis = true;
        for (const [k, v] of Object.entries(inc)) {
          if (axisKeySet.has(k) && combo[k] !== v) {
            matchesAxis = false;
            break;
          }
        }
        if (matchesAxis) {
          combos[i] = { ...combo, ...inc };
          matchedAny = true;
        }
      }
      if (!matchedAny && combos.length < MAX_MATRIX_COMBINATIONS) {
        combos.push({ ...inc });
      }
    }
  }

  if (combos.length === 0 && axisKeys.length === 0) {
    combos = [{}];
  }

  return { combinations: combos, truncated, invalidExcludeKeys };
}
