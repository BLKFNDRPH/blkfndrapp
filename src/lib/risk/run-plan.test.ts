import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_MAX_REPORTS_PER_DAY, maxReportsPerDay, planRun, RULES_ONLY_MODEL } from "./run-plan.ts";

const base = { force: false, sameInputs: true, latestModel: "gemma", modelConfigured: true, namedModel: null };

test("unchanged inputs with a model's report: the model is not asked again", () => {
  assert.equal(planRun(base), "unchanged");
  assert.equal(planRun({ ...base, namedModel: "gemma" }), "unchanged");
});

test("a model outage never rewrites a report as rules-only", () => {
  // Same inputs: the model is either not asked, or its failure writes nothing.
  assert.equal(planRun({ ...base, modelConfigured: false }), "unchanged");
  assert.equal(planRun({ ...base, latestModel: RULES_ONLY_MODEL }), "write-if-model-answers");
  assert.equal(planRun({ ...base, namedModel: "other" }), "write-if-model-answers");
});

test("a rules-only report stays when there is still no model", () => {
  assert.equal(planRun({ ...base, latestModel: RULES_ONLY_MODEL, modelConfigured: false }), "unchanged");
});

test("changed inputs, a first report, or force always write", () => {
  assert.equal(planRun({ ...base, sameInputs: false }), "write");
  assert.equal(planRun({ ...base, latestModel: null }), "write");
  assert.equal(planRun({ ...base, force: true }), "write");
});

test("the daily cap reads a whole number, else the default", () => {
  assert.equal(maxReportsPerDay(undefined), DEFAULT_MAX_REPORTS_PER_DAY);
  assert.equal(maxReportsPerDay(""), DEFAULT_MAX_REPORTS_PER_DAY);
  assert.equal(maxReportsPerDay("abc"), DEFAULT_MAX_REPORTS_PER_DAY);
  assert.equal(maxReportsPerDay("-1"), DEFAULT_MAX_REPORTS_PER_DAY);
  assert.equal(maxReportsPerDay("50"), 50);
  assert.equal(maxReportsPerDay("0"), 0);
});
