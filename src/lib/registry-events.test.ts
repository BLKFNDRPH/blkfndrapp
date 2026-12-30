import assert from "node:assert/strict";
import { test } from "node:test";
import { attestedSince, parseAnchorEvent } from "./registry-events.ts";

const VAULT = "CDP2DACVZYRRVU5DAP3PTARCTEQJG5ZYTAW7RV6HC7A5FXJKXV37EUTW";
const ATTESTOR = "GBT3SV7NYSEEEYN2IJBC7RQS4OTQTR5WXUMEDH2ZJSQLFQTTKP4MN6PP";
const HASH = "ab".repeat(32);

test("an anchor event is read whether its numbers are bigints or stored text", () => {
  const expected = { vault: VAULT, seq: 2, hash: HASH, schemaVersion: 1, attestor: ATTESTOR, anchoredAt: 1798000000 };
  assert.deepEqual(parseAnchorEvent([VAULT, 2, HASH, 1, ATTESTOR, 1798000000n]), expected);
  assert.deepEqual(parseAnchorEvent([VAULT, 2, HASH, 1, ATTESTOR, "1798000000"]), expected);
});

test("anything else is refused rather than half read", () => {
  assert.equal(parseAnchorEvent(null), null);
  // The event without its third topic: what the indexer stored before 3.6.
  assert.equal(parseAnchorEvent([2, HASH, 1, ATTESTOR, 1798000000]), null);
  assert.equal(parseAnchorEvent([VAULT, 2, "not a hash", 1, ATTESTOR, 1798000000]), null);
  assert.equal(parseAnchorEvent([VAULT, "x", HASH, 1, ATTESTOR, 1798000000]), null);
  assert.equal(parseAnchorEvent([ATTESTOR, 2, HASH, 1, ATTESTOR, 1798000000]), null);
});

test("an attestation is dated by the newest event, and a revoke ends it", () => {
  const attest = (at: string) => ({ topic2: "ATTEST", ledger_closed_at: at });
  const revoke = (at: string) => ({ topic2: "REVOKE", ledger_closed_at: at });
  assert.equal(attestedSince([]), null);
  assert.equal(attestedSince([attest("2026-12-29T09:00:00Z")]), "2026-12-29T09:00:00Z");
  assert.equal(attestedSince([revoke("2026-12-30T09:00:00Z"), attest("2026-12-29T09:00:00Z")]), null);
  // A renewal: revoked and attested again.
  assert.equal(
    attestedSince([attest("2027-01-02T09:00:01Z"), revoke("2027-01-02T09:00:00Z"), attest("2026-12-29T09:00:00Z")]),
    "2027-01-02T09:00:01Z",
  );
});
