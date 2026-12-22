import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NOTE_REQUIRED_MESSAGE,
  REVIEW_NOTE_MAX,
  agreementSummary,
  aiAgreement,
  cleanNote,
  noteRequired,
  requireNote,
  type ReviewLogEntry,
} from "./review-log.ts";

test("approving goes with 'looks-fine' and against 'needs-attention'", () => {
  assert.equal(aiAgreement("approved", "looks-fine"), true);
  assert.equal(aiAgreement("approved", "needs-attention"), false);
  assert.equal(aiAgreement("approved-awaiting-wallet", "looks-fine"), true);
  assert.equal(aiAgreement("approved-awaiting-wallet", "needs-attention"), false);
});

test("turning down goes with 'needs-attention' and against 'looks-fine'", () => {
  assert.equal(aiAgreement("rejected", "needs-attention"), true);
  assert.equal(aiAgreement("rejected", "looks-fine"), false);
});

test("no advice, 'incomplete', a revoke or a later recording are not compared", () => {
  assert.equal(aiAgreement("approved", null), null);
  assert.equal(aiAgreement("rejected", "incomplete"), null);
  assert.equal(aiAgreement("revoked", "looks-fine"), null);
  assert.equal(aiAgreement("recorded-on-chain", "needs-attention"), null);
});

test("a note is required exactly when the decision overrules the AI", () => {
  assert.equal(noteRequired("approved", "needs-attention"), true);
  assert.equal(noteRequired("rejected", "looks-fine"), true);
  assert.equal(noteRequired("approved", "looks-fine"), false);
  assert.equal(noteRequired("rejected", "needs-attention"), false);
  assert.equal(noteRequired("approved", "incomplete"), false);
  assert.equal(noteRequired("approved", null), false);
});

test("requireNote refuses a blank note when one is needed and trims what it keeps", () => {
  assert.throws(() => requireNote("approved", "needs-attention", ""), { message: NOTE_REQUIRED_MESSAGE });
  assert.throws(() => requireNote("approved", "needs-attention", "   \n "), { message: NOTE_REQUIRED_MESSAGE });
  assert.throws(() => requireNote("rejected", "looks-fine", undefined), { message: NOTE_REQUIRED_MESSAGE });
  assert.equal(requireNote("approved", "needs-attention", "  Photo is clear on the original.  "), "Photo is clear on the original.");
  assert.equal(requireNote("approved", "looks-fine", undefined), "");
});

test("cleanNote caps the length and ignores anything but a string", () => {
  assert.equal(cleanNote("x".repeat(REVIEW_NOTE_MAX + 50)).length, REVIEW_NOTE_MAX);
  assert.equal(cleanNote(42), "");
  assert.equal(cleanNote({ note: "x" }), "");
});

test("agreementSummary counts only decisions that had advice", () => {
  const e = (aiAgrees: boolean | null): ReviewLogEntry => ({
    id: 1,
    kycRequestId: null,
    reviewerEmail: "",
    action: "approved",
    aiRecommendation: null,
    aiReasons: [],
    aiAgrees,
    note: "",
    rejectionReason: "",
    createdAt: "2026-12-21T00:00:00Z",
  });
  assert.deepEqual(agreementSummary([e(true), e(true), e(false), e(null)]), { compared: 3, agreed: 2, overruled: 1 });
  assert.deepEqual(agreementSummary([]), { compared: 0, agreed: 0, overruled: 0 });
});

test("a check is decided once: no decision on the documents from a decided check", async () => {
  const { DECIDABLE_FROM } = await import("./review-log.ts");
  for (const action of ["approved", "approved-awaiting-wallet", "rejected"] as const) {
    assert.deepEqual(DECIDABLE_FROM[action], ["pending"], action);
  }
  // Recording follows an approval; it never turns a rejection into one.
  assert.deepEqual(DECIDABLE_FROM["recorded-on-chain"], ["approved"]);
  assert.ok(!DECIDABLE_FROM.revoked.includes("pending"));
});
