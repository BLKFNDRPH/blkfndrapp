/**
 * How a KYC pre-check result reads on the reviewer's screen. Each reason code
 * has one fixed sentence; nothing the model wrote is shown or stored.
 *
 * Self-contained so node --test can load it.
 */

import type { CheckStatus, ConsistencyField, FieldMatch, PrecheckResult, ReasonCode } from "./precheck.ts";

export const REASON_TEXT: Record<ReasonCode, string> = {
  "not-an-id-document": "The upload doesn't look like a government photo ID.",
  "type-differs": "The document looks like a different type from the one chosen.",
  unreadable: "The document is hard to read: blurred, cropped, glared or too small.",
  "no-photo-on-document": "No portrait photo was found on the document.",
  "signs-of-editing": "There may be signs of editing on the document.",
  "document-expired": "The expiry date read from the document has passed.",
  "pdf-not-read": "The document is a PDF, which the model can't read. Check it by eye.",
  "field-mismatch": "Some details typed don't match the document.",
  "field-unreadable": "Some details couldn't be read from the document.",
  "no-selfie": "No selfie was filed with this check.",
  "no-face-in-selfie": "No clear face was found in the selfie.",
  "selfie-of-screen-or-print": "The selfie may be a photo of a screen or a print.",
  "faces-differ": "The selfie may not be the person on the document.",
  "faces-unsure": "The model couldn't tell whether the selfie matches the document photo.",
  "face-compare-is-a-hint": "The faces look alike to the model. That is a hint only: compare them yourself.",
  "id-on-another-account": "The same ID number is on another account's check.",
  "no-fingerprint-secret": "The duplicate check is off: KYC_FINGERPRINT_SECRET is not set.",
  "model-unavailable": "The model didn't answer, so this wasn't checked.",
  "model-reply-invalid": "The model's answer didn't make sense, so this wasn't checked.",
};

export const CHECK_LABEL: Record<keyof PrecheckResult["checks"], string> = {
  document: "Document",
  consistency: "Details match",
  selfie: "Selfie",
  duplicate: "Duplicate ID",
};

export const FIELD_LABEL: Record<ConsistencyField, string> = {
  fullName: "Name",
  dateOfBirth: "Date of birth",
  idNumber: "Document number",
  documentExpiresOn: "Expiry date",
};

export const STATUS_LABEL: Record<CheckStatus, string> = {
  pass: "Looks fine",
  attention: "Look closer",
  unable: "Not checked",
};

export const MATCH_LABEL: Record<FieldMatch, string> = {
  match: "matches",
  mismatch: "differs",
  unreadable: "not read",
};

export const RECOMMENDATION_TEXT: Record<PrecheckResult["recommendation"], string> = {
  "looks-fine": "Nothing stood out. Review as usual.",
  "needs-attention": "Something needs a closer look before you decide.",
  incomplete: "Some checks couldn't run. Review those parts by eye.",
};

/** The fields that did not match, for a one-line summary. */
export function mismatchedFields(result: PrecheckResult): string[] {
  return (Object.entries(result.checks.consistency.fields) as [ConsistencyField, FieldMatch][])
    .filter(([, m]) => m === "mismatch")
    .map(([f]) => FIELD_LABEL[f]);
}
