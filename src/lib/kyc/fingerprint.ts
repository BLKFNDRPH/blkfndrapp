/**
 * The ID fingerprint the duplicate check compares (Sprint 2, item 2.2).
 *
 * A check's ID number is deleted once a reviewer decides, so finding the same
 * ID on a second account needs something that outlives the decision. This is
 * an HMAC-SHA256 of the document type and the normalised number under a
 * server secret (KYC_FINGERPRINT_SECRET). A plain hash would not do: ID
 * numbers are short and patterned, so anyone holding the table could hash
 * every possible number and read them back. Without the secret, the
 * fingerprint gives nothing away.
 *
 * Changing the secret makes every stored fingerprint stop matching, so it is
 * set once and kept.
 *
 * Self-contained so node --test can load it.
 */

import { createHmac } from "node:crypto";
import { normaliseIdNumber } from "./precheck.ts";

/** Fewer bytes than this is not a secret. */
export const MIN_SECRET_LENGTH = 32;

export function idFingerprint(secret: string, documentType: string, idNumber: string): string {
  if (secret.length < MIN_SECRET_LENGTH) throw new Error("KYC fingerprint secret is too short");
  const number = normaliseIdNumber(idNumber);
  if (!number) throw new Error("No ID number to fingerprint");
  return createHmac("sha256", secret)
    .update(`blkfndr.kyc-id/1\u001f${documentType.trim().toLowerCase()}\u001f${number}`, "utf8")
    .digest("hex");
}

/** The secret from the environment, or null when it is unset or too short. */
export function fingerprintSecret(env: Record<string, string | undefined> = process.env): string | null {
  const secret = env.KYC_FINGERPRINT_SECRET ?? "";
  return secret.length >= MIN_SECRET_LENGTH ? secret : null;
}
