import { createHash } from "node:crypto";

/**
 * What a pre-check was of (week 2 audit, K-3 and K-5).
 *
 * ownKycPath: a check may point only at a file the upload route filed for
 * that account, <own id>/document-<ms>.<ext> or <own id>/selfie-<ms>.<ext>.
 * The table has the same rule (20261222110000_kyc_audit_fixes.sql); this
 * gives the applicant a sentence instead of a constraint error, and guards
 * the server's own downloads.
 *
 * precheckSubject: a hash of the paths and details a pre-check read. Advice
 * is shown, and compared with a decision, only while the check still has the
 * subject it was given for. A change of any of them, however it was made,
 * retires the advice.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function ownKycPath(userId: string, path: unknown, kind: "document" | "selfie"): boolean {
  if (typeof path !== "string" || !UUID.test(userId)) return false;
  const ext = kind === "selfie" ? "(png|jpg|webp)" : "(png|jpg|webp|pdf)";
  return new RegExp(`^${userId}/${kind}-[0-9]{1,20}\\.${ext}$`).test(path);
}

export interface PrecheckSubjectRow {
  document_path: string | null;
  selfie_path: string | null;
  document_type: string | null;
  full_name: string | null;
  id_number: string | null;
  date_of_birth: string | null;
  document_expires_on: string | null;
}

/** The columns precheckSubject reads, for a select. */
export const PRECHECK_SUBJECT_COLUMNS =
  "document_path, selfie_path, document_type, full_name, id_number, date_of_birth, document_expires_on";

export function precheckSubject(row: PrecheckSubjectRow): string {
  // JSON of a fixed-order array: no value can run into the next.
  const parts = [
    "blkfndr.kyc-precheck-subject/1",
    row.document_path,
    row.selfie_path,
    row.document_type,
    row.full_name,
    row.id_number,
    row.date_of_birth,
    row.document_expires_on,
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
