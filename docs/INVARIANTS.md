# Formal Invariants & Counterexample Audit

This document enumerates the implicit invariants of `gha-guard`, explains why each holds, and records the property-based tests that continuously verify them.

## 1. Expression Scanner Invariant (`src/expr.ts`)
- **Invariant**:
  1. Single-quoted string literals (`'...'`, including escaped `''`) inside `${{ ... }}` never emit `ContextRef` entries and never prematurely terminate an expression on `'...' }} ...`.
  2. Any unclosed `${{` is always reported with `unclosed === true`.
  3. Time complexity is strictly $O(N)$ in input length (no backtracking regexes).
- **Proof Sketch**: `scanExpressions` maintains an explicit `inString` boolean state machine advancing `j` monotonically by $\ge 1$ per iteration (or $+2$ on `''`). While `inString === true`, neither `}}` nor identifier scanning is entered. Thus `j` visits each character at most once.
- **Verified By**: `Property 1` in `src/test/core.test.ts` (200 randomized trials).

## 2. DAG Topological Order & Cycle Soundness (`src/dag.ts`)
- **Invariant**:
  1. For any workflow without cycles and without missing `needs`, `analyzeDag` returns `valid === true` and `order` contains every job $u$ strictly after all of its `needs` dependencies $d \in \text{needs}(u)$.
  2. Every `wave[u]` satisfies $\text{wave}[u] = \max_{d \in \text{needs}(u)} (\text{wave}[d] + 1)$ (or $0$ if $\text{needs}(u) = \emptyset$).
  3. If any cycle exists, `valid === false` and `cycle` contains a non-empty cycle path.
- **Proof Sketch**: Kahn's algorithm only enqueues node $v$ when `inDegree[v]` reaches $0$ (after all predecessors $u$ have been popped and updated `waveIdx[v] = max(waveIdx[v], waveIdx[u] + 1)`). If `order.length < n`, a directed cycle exists in the remaining subgraph with positive in-degree, which `findCycle` extracts via 3-color DFS (`0 = unvisited`, `1 = visiting`, `2 = done`).
- **Verified By**: `Property 2` in `src/test/core.test.ts` (200 randomized DAGs + injected cycles).

## 3. Matrix Expansion Boundedness (`src/dag.ts`)
- **Invariant**:
  1. `expandMatrix` terminates in bounded time and returns at most `MAX_MATRIX_COMBINATIONS` (256) combinations, preventing combinatorial DoS on adversarial workflows.
  2. Every `exclude` entry removes all matching combinations without mutating unrelated keys.
- **Verified By**: `Property 3` in `src/test/core.test.ts` (100 randomized matrices).

## 4. SARIF v2.1.0 Schema Invariant (`src/reporters.ts`)
- **Invariant**: Every diagnostic emitted by `formatSarif` has `startLine >= 1`, `startColumn >= 1`, `level in {'error', 'warning', 'note'}`, and a `ruleId` registered in `runs[0].tool.driver.rules`.
- **Verified By**: `Property 4` in `src/test/core.test.ts`.
