import { test } from "node:test";
import assert from "node:assert/strict";
import {
  anchorTxUrl,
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
  assert.equal(
    anchorTxUrl("https://stellar.expert/explorer/testnet", "abc123"),
    "https://stellar.expert/explorer/testnet/tx/abc123",
  );
  assert.equal(reportBytesUrl(HASH("e")), `/api/risk-reports/${HASH("e")}`);
});

test("labels and short hashes", () => {
  assert.equal(inputLabel("builder-record"), "Builder's record");
  assert.equal(inputLabel("something-new"), "something-new");
  assert.equal(shortHash("0123456789abcdef0123"), "012345…0123");
  assert.equal(shortHash("short"), "short");
});
