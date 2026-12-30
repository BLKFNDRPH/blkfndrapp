import assert from "node:assert/strict";
import { test } from "node:test";
import { builderHref, builderName, closedNewestFirst, identityStatus, outcomeCopy, recordCounts } from "./builder-profile.ts";
import { buildBuilderRecord } from "./builder-record.ts";

const BUILDER = "GAHZB3XQHP42PHAEM5MB2OQ4OWLYXQLW5B42TDFEQ5EWRCFHQMBCBAI7";

const attestation = (vault: string, outcome: number, closed_at: number) => ({
  builder: BUILDER,
  vault,
  project_id: 1,
  outcome,
  total_raised: 0,
  bond_posted: 0,
  milestones_total: 3,
  milestones_approved: outcome === 0 ? 3 : 0,
  closed_at,
});

test("a wallet address is never the builder's name", () => {
  assert.equal(builderName([{ creatorName: BUILDER }]), null);
  assert.equal(builderName([{ creatorName: BUILDER }, { creatorName: "  " }, { creatorName: " Ana " }]), "Ana");
  assert.equal(builderName([]), null);
  assert.equal(builderHref(BUILDER), `/builders/${BUILDER}`);
});

test("an unreadable identity check is unknown, and an expired ID is not verified", () => {
  assert.equal(identityStatus(true, false), "attested");
  assert.equal(identityStatus(true, true), "none");
  assert.equal(identityStatus(false, false), "none");
  assert.equal(identityStatus(null, false), "unknown");
  assert.equal(identityStatus(true, null), "unknown");
});

test("the counts cover every closed vault, and the newest result comes first", () => {
  const record = buildBuilderRecord(
    BUILDER,
    [attestation("A", 0, 100), attestation("B", 1, 200), attestation("C", 2, 300), attestation("D", 2, 400)],
    [{ id: "9", title: "Open one", status: "raising", vaultAddress: "E", creatorAddress: BUILDER }],
  );
  assert.deepEqual(recordCounts(record).map((c) => c.value), [1, 1, 2, 1]);
  assert.deepEqual(closedNewestFirst(record).map((v) => v.vault), ["D", "C", "B", "A"]);
  assert.deepEqual(record.closed.map((v) => v.vault), ["A", "B", "C", "D"], "the record itself is not reordered");
  assert.equal(outcomeCopy("failed-to-fund").label, "Goal not reached");
});
