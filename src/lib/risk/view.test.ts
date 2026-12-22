import { test } from "node:test";
import assert from "node:assert/strict";
import {
  anchorUrl,
  findingSource,
  bandCopy,
  inputLabel,
  isStale,
  orderedFactors,
  reportBytesUrl,
  shortHash,
  type RiskReportEntry,
} from "./view.ts";

/** Run with `npm test`. */

const HASH = (c: string) => c.repeat(64);

const entry = (listing?: string): RiskReportEntry => ({
  hash: HASH("f"),
  vault: `C${"A".repeat(55)}`,
  projectId: "12",
  score: 40,
  band: "medium",
  generatedAt: "2026-12-01T00:00:00Z",
  anchor: null,
  report: { inputs: listing === undefined ? {} : { listing }, factors: [] },
});

test("every band has copy, and an unknown band has none", () => {
  assert.equal(bandCopy("low")?.tone, "low");
  assert.equal(bandCopy("medium")?.label, "Medium risk");
  assert.equal(bandCopy("high")?.tone, "high");
  assert.equal(bandCopy("severe"), null);
});

test("findings that raise the risk come first, each group keeping its order", () => {
  const factors = orderedFactors([
    { code: "clear-budget", input: "listing", effect: "lowers", detail: "a" },
    { code: "first-vault", input: "builder-record", effect: "raises", detail: "b" },
    { code: "posted-bond", input: "vault-terms", effect: "lowers", detail: "c" },
    { code: "single-stage", input: "vault-terms", effect: "raises", detail: "d" },
  ]);
  assert.deepEqual(factors.map((f) => f.detail), ["b", "d", "a", "c"]);
  assert.deepEqual(orderedFactors(undefined), []);
});

test("a report is stale only when both listing hashes are known and differ", () => {
  assert.equal(isStale(entry(HASH("a")), HASH("a")), false);
  assert.equal(isStale(entry(HASH("a")), HASH("b")), true);
  assert.equal(isStale(entry(HASH("a")), null), false);
  assert.equal(isStale(entry(undefined), HASH("b")), false);
  assert.equal(isStale(undefined, HASH("b")), false);
});

test("links point at the anchor transaction and the report's exact bytes", () => {
  const base = "https://stellar.expert/explorer/testnet";
  const contract = `C${"A".repeat(55)}`;
  assert.equal(anchorUrl(base, { tx: HASH("f"), contract }), `${base}/tx/${HASH("f")}`);
  // An anchor recovered from the ledger has no transaction id to link to.
  assert.equal(anchorUrl(base, { tx: "recovered", contract }), `${base}/contract/${contract}`);
  assert.equal(anchorUrl(base, { tx: "../account/x", contract }), `${base}/contract/${contract}`);
  assert.equal(reportBytesUrl(HASH("e")), `/api/risk-reports/${HASH("e")}`);
});

test("a model finding is labelled as the AI's reading of the builder's text", () => {
  assert.equal(findingSource("listing", "model-vague-budget"), "AI reading of the builder's own text");
  assert.equal(findingSource("listing", "description-short"), "Listing");
  assert.equal(findingSource("builder-record", "model-x"), "Builder's record");
});

test("labels and short hashes", () => {
  assert.equal(inputLabel("builder-record"), "Builder's record");
  assert.equal(inputLabel("something-new"), "something-new");
  assert.equal(shortHash("0123456789abcdef0123"), "012345…0123");
  assert.equal(shortHash("short"), "short");
});
