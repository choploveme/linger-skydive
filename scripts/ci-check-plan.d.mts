export interface CiPlan {
  code: boolean;
  docsOnly: boolean;
  changedCount: number;
}

export interface ParseChangedPathsOptions {
  nul?: boolean;
}

export function normalizeRepoPath(rawPath: string): string;
export function isDocsOnlyPath(rawPath: string): boolean;
export function parseChangedPaths(
  input: string,
  options?: ParseChangedPathsOptions,
): string[];
export function computeCiPlan(rawPaths: readonly string[]): CiPlan;
export function formatCiPlanGithubOutput(plan: CiPlan): string;
