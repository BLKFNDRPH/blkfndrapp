import { test } from "node:test";
import assert from "node:assert/strict";
import { ownKycPath, precheckSubject, type PrecheckSubjectRow } from "./precheck-subject.ts";

const ME = "00000000-0000-4000-8000-000000000004";
const OTHER = "00000000-0000-4000-8000-000000000003";

test("ownKycPath accepts only the names the upload route gives this account", () => {
  assert.equal(ownKycPath(ME, `${ME}/document-1766400000000.png`, "document"), true);
  assert.equal(ownKycPath(ME, `${ME}/document-1766400000000.pdf`, "document"), true);
  assert.equal(ownKycPath(ME, `${ME}/selfie-1766400000000.jpg`, "selfie"), true);
});

test("ownKycPath refuses another account, a climb out of the folder, and the wrong kind", () => {
  for (const [path, kind] of [
    [`${OTHER}/document-1.png`, "document"],
    [`${ME}/../${OTHER}/document-1.png`, "document"],
    [`${ME}/selfie-/../../${OTHER}/selfie-1.jpg`, "selfie"],
    [`${ME}/document-1.png`, "selfie"],
    [`${ME}/selfie-1.pdf`, "selfie"],
    [`${ME}/document-1.png?x=1`, "document"],
    [`${ME}/document-1.png\n`, "document"],
    [`${ME}/document-.png`, "document"],
    [`/${ME}/document-1.png`, "document"],
  ] as const) {
    assert.equal(ownKycPath(ME, path, kind), false, path);
  }
  assert.equal(ownKycPath(ME, null, "document"), false);
  assert.equal(ownKycPath(".*", ".*/document-1.png", "document"), false, "a user id that is not a uuid");
});

const row: PrecheckSubjectRow = {
  document_path: `${ME}/document-1.png`,
  selfie_path: `${ME}/selfie-1.jpg`,
  document_type: "passport",
  full_name: "Bob Example",
  id_number: "P1234567",
  date_of_birth: "1990-01-01",
  document_expires_on: "2031-01-01",
};

test("precheckSubject is stable and changes with any path or detail", () => {
  const base = precheckSubject(row);
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(precheckSubject({ ...row }), base);
  for (const key of Object.keys(row) as (keyof PrecheckSubjectRow)[]) {
    assert.notEqual(precheckSubject({ ...row, [key]: "changed" }), base, key);
    assert.notEqual(precheckSubject({ ...row, [key]: null }), base, `${key} null`);
  }
});

test("precheckSubject does not let one value run into the next", () => {
  assert.notEqual(
    precheckSubject({ ...row, full_name: "A", id_number: "B1" }),
    precheckSubject({ ...row, full_name: "AB", id_number: "1" }),
  );
});
