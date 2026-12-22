/**
 * What a pipeline run does with one vault, decided before the model is asked
 * (week 2 audit, R-2 and R-7).
 *
 * The model is the slow and costly step, and each stored report costs an
 * anchor transaction. So a vault whose inputs and rules are those of its
 * latest report is left alone without asking the model, and a model that is
 * down never turns a report with findings into a rules-only one.
 *
 * Self-contained so node --test can load it.
 */

export const RULES_ONLY_MODEL = "rules-only";

/** Reports stored in 24 hours before a run stops writing. RISK_MAX_REPORTS_PER_DAY overrides. */
export const DEFAULT_MAX_REPORTS_PER_DAY = 200;

/** Changed listings one indexer pass may queue; the scheduled run takes the rest. */
export const MAX_RERUNS_PER_PASS = 10;

export function maxReportsPerDay(raw: string | undefined): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isInteger(n) && n >= 0 ? n : DEFAULT_MAX_REPORTS_PER_DAY;
}

export type RunPlan =
  /** Nothing to do. */
  | "unchanged"
  /** Ask the model; write whatever comes of it, rules-only if it fails. */
  | "write"
  /** Ask the model; write only if it answers. The latest report already says all the rules can. */
  | "write-if-model-answers";

export function planRun(input: {
  force: boolean;
  /** The latest report has these three input hashes and this rules version. */
  sameInputs: boolean;
  /** engine.model of the latest report, or null when there is none. */
  latestModel: string | null;
  /** A model server is configured. */
  modelConfigured: boolean;
  /** UNSLOTH_MODEL, when set: the model the operator asked for by name. */
  namedModel: string | null;
}): RunPlan {
  if (input.force || !input.sameInputs || input.latestModel === null) return "write";
  if (!input.modelConfigured) return "unchanged";
  if (input.latestModel === RULES_ONLY_MODEL) return "write-if-model-answers";
  // Written with a model. Again only when the operator has named a different one.
  return input.namedModel && input.namedModel !== input.latestModel ? "write-if-model-answers" : "unchanged";
}
