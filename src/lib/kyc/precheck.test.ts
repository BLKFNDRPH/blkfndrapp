import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPrecheck,
  consistencyCheck,
  documentCheck,
  duplicateCheck,
  namesMatch,
  normaliseIdNumber,
  recommend,
  selfieCheck,
  type DocumentReading,
  type PrecheckInputs,
  type TypedDetails,
} from "./precheck.ts";
import { REASON_TEXT, mismatchedFields } from "./precheck-view.ts";
import { REASON_CODES } from "./precheck.ts";

/** Run with `npm test`. */

const typed: TypedDetails = {
  fullName: "Maria Clara Santos",
  dateOfBirth: "1990-04-12",
  idNumber: "P1234567A",
  documentExpiresOn: "2030-01-31",
  documentType: "passport",
};

const reading = (over: Partial<DocumentReading> = {}): DocumentReading => ({
  isIdentityDocument: true,
  documentType: "passport",
  readable: true,
  hasPortraitPhoto: true,
  signsOfEditing: false,
  fullName: "SANTOS, MARIA CLARA",
  dateOfBirth: "1990-04-12",
  idNumber: "P 1234567 A",
  documentExpiresOn: "2030-01-31",
  ...over,
});

const inputs = (over: Partial<PrecheckInputs> = {}): PrecheckInputs => ({
  typed,
  document: reading(),
  hasSelfie: true,
  selfie: { faceVisible: true, photoOfScreenOrPrint: false, samePerson: "yes" },
  otherAccounts: 0,
  model: "gemma-4-12b-it",
  today: "2026-12-21",
  ranAt: 1_797_800_000,
  ...over,
});

test("names match regardless of order, case, accents and a missing middle name", () => {
  assert.equal(namesMatch("Maria Clara Santos", "SANTOS, MARIA CLARA"), true);
  assert.equal(namesMatch("José Rizal", "Jose RIZAL"), true);
  assert.equal(namesMatch("Maria Santos", "Santos, Maria Clara"), true);
  assert.equal(namesMatch("Maria Santos", "Maria Reyes"), false);
  // One word is not enough to call two names the same person's.
  assert.equal(namesMatch("Santos", "Maria Santos"), false);
  assert.equal(namesMatch("", "Maria Santos"), false);
});

test("ID numbers compare without case, spaces or dashes", () => {
  assert.equal(normaliseIdNumber(" p-123 4567a "), "P1234567A");
});

test("a clean submission looks fine, and the selfie pass is marked as a hint", () => {
  const result = buildPrecheck(inputs());
  assert.equal(result.recommendation, "looks-fine");
  assert.deepEqual(result.checks.consistency.fields, {
    fullName: "match",
    dateOfBirth: "match",
    idNumber: "match",
    documentExpiresOn: "match",
  });
  assert.deepEqual(result.checks.selfie, { status: "pass", reasons: ["face-compare-is-a-hint"] });
});

test("the stored result carries no typed or read values", () => {
  const json = JSON.stringify(buildPrecheck(inputs({ document: reading({ idNumber: "X9999999" }) })));
  for (const value of ["Maria", "Santos", "1990-04-12", "P1234567A", "X9999999", "2030-01-31"]) {
    assert.ok(!json.includes(value), `result leaks ${value}`);
  }
});

test("document problems are each named", () => {
  const check = documentCheck(
    reading({ documentType: "national_id", readable: false, hasPortraitPhoto: false, signsOfEditing: true, documentExpiresOn: "2025-01-01" }),
    typed,
    "2026-12-21",
  );
  assert.equal(check.status, "attention");
  assert.deepEqual(check.reasons, ["type-differs", "unreadable", "no-photo-on-document", "signs-of-editing", "document-expired"]);
  assert.deepEqual(documentCheck(reading({ isIdentityDocument: false }), typed, "2026-12-21").reasons, ["not-an-id-document"]);
});

test("a detail that differs or can't be read is flagged per field", () => {
  const check = consistencyCheck(reading({ dateOfBirth: "1991-04-12", idNumber: null }), typed);
  assert.equal(check.status, "attention");
  assert.equal(check.fields.dateOfBirth, "mismatch");
  assert.equal(check.fields.idNumber, "unreadable");
  assert.deepEqual(check.reasons, ["field-mismatch", "field-unreadable"]);
  // A date the model wrote in another format counts as not read, not as a mismatch.
  assert.equal(consistencyCheck(reading({ dateOfBirth: "12/04/1990" }), typed).fields.dateOfBirth, "unreadable");
});

test("selfie outcomes", () => {
  assert.deepEqual(selfieCheck(null, false), { status: "unable", reasons: ["no-selfie"] });
  assert.deepEqual(selfieCheck(null, true, "model-reply-invalid"), { status: "unable", reasons: ["model-reply-invalid"] });
  assert.deepEqual(
    selfieCheck({ faceVisible: true, photoOfScreenOrPrint: true, samePerson: "no" }, true).reasons,
    ["selfie-of-screen-or-print", "faces-differ"],
  );
  // No face: whether it is the same person is moot.
  assert.deepEqual(selfieCheck({ faceVisible: false, photoOfScreenOrPrint: false, samePerson: "no" }, true).reasons, ["no-face-in-selfie"]);
  assert.deepEqual(selfieCheck({ faceVisible: true, photoOfScreenOrPrint: false, samePerson: "unsure" }, true).reasons, ["faces-unsure"]);
});

test("duplicates and a missing secret", () => {
  assert.deepEqual(duplicateCheck(2), { status: "attention", otherAccounts: 2, reasons: ["id-on-another-account"] });
  assert.deepEqual(duplicateCheck(null), { status: "unable", otherAccounts: 0, reasons: ["no-fingerprint-secret"] });
});

test("attention wins over unable, and unable makes it incomplete", () => {
  assert.equal(buildPrecheck(inputs({ otherAccounts: 1, document: null })).recommendation, "needs-attention");
  assert.equal(buildPrecheck(inputs({ document: null, documentUnable: "pdf-not-read" })).recommendation, "incomplete");
  const noModel = buildPrecheck(inputs({ document: null, selfie: null, model: null }));
  assert.equal(noModel.checks.document.reasons[0], "model-unavailable");
  assert.equal(recommend(noModel.checks), "incomplete");
});

test("every reason has a sentence for the reviewer", () => {
  for (const code of REASON_CODES) assert.ok(REASON_TEXT[code], `no text for ${code}`);
  const result = buildPrecheck(inputs({ document: reading({ fullName: "Someone Else", idNumber: "Z1" }) }));
  assert.deepEqual(mismatchedFields(result), ["Name", "Document number"]);
});
