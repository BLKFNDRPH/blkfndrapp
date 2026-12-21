import { test } from "node:test";
import assert from "node:assert/strict";
import { fingerprintSecret, idFingerprint } from "./fingerprint.ts";

/** Run with `npm test`. */

const SECRET = "s".repeat(32);

test("the same ID gives the same fingerprint however it was typed", () => {
  const a = idFingerprint(SECRET, "passport", "P1234567A");
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(idFingerprint(SECRET, " Passport ", "p-123 4567a"), a);
});

test("another document type, number or secret gives another fingerprint", () => {
  const a = idFingerprint(SECRET, "passport", "P1234567A");
  assert.notEqual(idFingerprint(SECRET, "national_id", "P1234567A"), a);
  assert.notEqual(idFingerprint(SECRET, "passport", "P1234567B"), a);
  assert.notEqual(idFingerprint("t".repeat(32), "passport", "P1234567A"), a);
});

test("a short secret or an empty number is refused", () => {
  assert.throws(() => idFingerprint("short", "passport", "P1"));
  assert.throws(() => idFingerprint(SECRET, "passport", " - "));
  assert.equal(fingerprintSecret({ KYC_FINGERPRINT_SECRET: "short" }), null);
  assert.equal(fingerprintSecret({}), null);
  assert.equal(fingerprintSecret({ KYC_FINGERPRINT_SECRET: SECRET }), SECRET);
});
