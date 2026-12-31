export { analyzeWorkflowContent, mergeAnalysisResults } from './analyzer.js';
export { analyzeDag, expandMatrix, MAX_MATRIX_COMBINATIONS } from './dag.js';
export { scanExpressions, isUntrustedContextPath } from './expr.js';
export { formatPretty, formatJson, formatSarif } from './reporters.js';
export { RULES } from './rules.js';
export type {
  AnalyzeOptions,
  AnalysisResult,
  Diagnostic,
  JobSimulation,
  RuleCategory,
  RuleMeta,
  Severity,
  WorkflowSimulation,
} from './types.js';
