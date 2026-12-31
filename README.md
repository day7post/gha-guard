# gha-guard

Fast, zero-config GitHub Actions static analyzer, security auditor, `workflow_dispatch` validator, and local DAG simulator.

Built to eliminate the "push-and-pray" CI debugging loop and catch long-standing GitHub Actions pitfalls locally in **< 0.5 ms per workflow**.

## Why `gha-guard`?

- **Catches silent expression & context bugs locally**:
  - `env.` referenced inside reusable workflow calls (`jobs.<id>.uses`, e.g. `actions/runner#2372`)
  - `secrets.` used inside `if:` conditions
  - Undeclared `needs.<job>` references or circular job dependencies
  - Unclosed or empty `${{ ... }}` expressions (with string-literal-aware $O(N)$ scanning)
- **Audits CI supply-chain security**:
  - Script injection from untrusted `github.event.*` inputs in `run:` blocks (`GHA006`)
  - Unpinned third-party actions (`@v4` / `@main` instead of 40-char commit SHA, `GHA007`)
  - `pull_request_target` + untrusted PR head checkout (`GHA008`)
  - Missing or overly broad `permissions: write-all` (`GHA009`)
- **Validates `workflow_dispatch` schemas & payloads** (including comma-separated multi-choice inputs, `actions/runner#2076`)
- **Local DAG & Matrix Simulator** (`--simulate`): computes parallel execution waves and exact matrix expansion counts without pushing a commit.
- **SARIF v2.1.0 & JSON output**: plugs straight into GitHub Code Scanning.

## Quick Start

```bash
npx gha-guard
npx gha-guard .github/workflows/ci.yml --simulate
npx gha-guard --dispatch '{"env":"prod","targets":"api,web"}'
npx gha-guard --format sarif > results.sarif
```

## Rules

| Rule | Severity | Category | Description |
| :--- | :--- | :--- | :--- |
| `GHA001` | error | correctness | Invalid YAML syntax or missing `on` / `jobs` |
| `GHA002` | error | correctness | Unclosed or empty `${{ ... }}` expression |
| `GHA003` | error | correctness | `env` context used in reusable workflow `jobs.<id>.uses` |
| `GHA004` | error | correctness | `secrets` in `if:` or undeclared `needs.<job>` reference |
| `GHA005` | error | dag | Missing `needs` target or circular dependency cycle |
| `GHA006` | warning | security | Potential script injection via `github.event.*` in `run:` |
| `GHA007` | warning | security | Third-party action not pinned to a 40-char commit SHA |
| `GHA008` | error | security | `pull_request_target` checking out untrusted PR head |
| `GHA009` | warning | security | Missing top-level `permissions` or `write-all` |
| `GHA010` | warning | correctness | Job missing `timeout-minutes` (defaults to 360 min) |
| `GHA011` | error | dispatch | Invalid `workflow_dispatch` input schema or payload |
| `GHA012` | warning | dag | Matrix `exclude` references unknown matrix key |

## Use as a GitHub Action

```yaml
- uses: day7post/gha-guard@v1
  with:
    strict: 'true'
    simulate: 'true'
```

## Development

```bash
npm install
npm test
npm run bench
```

See [docs/INVARIANTS.md](docs/INVARIANTS.md) for the formal invariant proofs and property-based test suite.
