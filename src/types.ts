export type Severity = 'error' | 'warning' | 'info';

export type RuleCategory = 'correctness' | 'security' | 'dag' | 'dispatch';

export interface RuleMeta {
  id: string;
  title: string;
  severity: Severity;
  category: RuleCategory;
  description: string;
}

export interface Diagnostic {
  ruleId: string;
  severity: Severity;
  message: string;
  file: string;
  line: number;
  column: number;
  suggestion?: string;
}

export interface JobSimulation {
  id: string;
  needs: string[];
  wave: number;
  matrixCount: number;
  matrixSamples: Record<string, unknown>[];
  isReusable: boolean;
}

export interface WorkflowSimulation {
  file: string;
  name: string;
  triggers: string[];
  waves: string[][];
  jobs: JobSimulation[];
  totalCombinations: number;
}

export interface AnalysisResult {
  diagnostics: Diagnostic[];
  simulations: WorkflowSimulation[];
  filesScanned: number;
  durationMs: number;
}

export interface AnalyzeOptions {
  dispatchPayload?: Record<string, string>;
  simulate?: boolean;
}
