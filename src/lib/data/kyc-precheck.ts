import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { IS_PRACTICE_NETWORK } from "@/lib/network";
import { kycServerToday } from "@/lib/kyc/rules";
import { buildPrecheck, PrecheckResultSchema, type DocumentReading, type PrecheckResult, type ReasonCode, type SelfieReading } from "@/lib/kyc/precheck";
import { compareSelfie, readDocument, type Picture } from "@/lib/kyc/precheck-model";
import { fingerprintSecret, idFingerprint } from "@/lib/kyc/fingerprint";
import { ownKycPath, precheckSubject, type PrecheckSubjectRow } from "@/lib/kyc/precheck-subject";

/**
 * Runs the KYC AI pre-check on a pending submission and stores the result
 * (Sprint 2, item 2.2). Advice for the reviewer only: nothing here changes a
 * check's status, and the applicant never sees it.
 *
 * On Testnet only for now ("test submissions only" in the plan). Mainnet runs
 * it only with KYC_PRECHECK_MAINNET=1.
 *
 * Reads the submission and its pictures with the service role, as the review
 * does, and keeps the details it compares in memory. What is stored is the
 * result's codes and statuses and the ID fingerprint (see the migration,
 * 20261221120000_kyc_precheck.sql).
 */

const BUCKET = "kyc-documents";

/** Pre-checks one account's submissions get in an hour. */
const PRECHECKS_PER_HOUR = 5;

export function precheckEnabled(): boolean {
  return IS_PRACTICE_NETWORK || process.env.KYC_PRECHECK_MAINNET === "1";
}

const MIME_BY_EXT: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", pdf: "application/pdf" };

async function download(path: string): Promise<Picture> {
  const { data, error } = await createAdminClient().storage.from(BUCKET).download(path);
  if (error || !data) throw new Error(`Could not read ${path}: ${error?.message ?? "no file"}`);
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return { mime: MIME_BY_EXT[ext] ?? data.type, bytes: new Uint8Array(await data.arrayBuffer()) };
}

/**
 * A model step's error for the log. A reply that would not parse is named, not
 * quoted: the parser's message repeats the reply's first characters, which can
 * be a name off the document (week 2 audit, K-10).
 */
function logText(error: unknown): string {
  return failure(error) === "model-reply-invalid" ? "the model's reply did not match the schema" : String(error).slice(0, 300);
}

/** Why a model step gave nothing, as a reason code. */
function failure(error: unknown): ReasonCode {
  const name = (error as { name?: string })?.name;
  return name === "ZodError" || error instanceof SyntaxError ? "model-reply-invalid" : "model-unavailable";
}

export type PrecheckRun =
  | { outcome: "stored"; recommendation: PrecheckResult["recommendation"] }
  | { outcome: "skipped"; reason: string };

/**
 * Pre-check the submission filed by this user. Never throws: it runs after
 * the submission is saved, and a failure here must not report that as failed.
 */
export async function runKycPrecheck(userId: string, attempt = 0): Promise<PrecheckRun> {
  try {
    if (!precheckEnabled()) return { outcome: "skipped", reason: "disabled on this network" };
    const admin = createAdminClient();
    const readRow = () =>
      admin
        .from("kyc_requests")
        .select("id, user_id, status, full_name, id_number, date_of_birth, document_expires_on, document_type, document_path, selfie_path")
        .eq("user_id", userId)
        .maybeSingle();
    const { data: row, error } = await readRow();
    if (error) throw new Error(`Could not read the submission: ${error.message}`);
    // Decided before the pre-check got to it: the details are gone, and the
    // advice would come too late anyway.
    if (!row || row.status !== "pending" || !row.document_path) {
      return { outcome: "skipped", reason: "no pending submission" };
    }
    // The table holds a check to its own account's uploads; this is the same
    // rule again before the service role fetches anything (audit K-5).
    if (!ownKycPath(userId, row.document_path, "document") || (row.selfie_path && !ownKycPath(userId, row.selfie_path, "selfie"))) {
      return { outcome: "skipped", reason: "the submission points at a file that is not its own" };
    }
    // Each pre-check is two model calls on large pictures. A check resubmitted
    // over and over gets a few an hour; past that the reviewer is told the
    // advice is not of what is on file (week 2 audit, K-8).
    if (attempt === 0) {
      const { count, error: countError } = await admin
        .from("kyc_prechecks")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .gte("created_at", new Date(Date.now() - 60 * 60 * 1000).toISOString());
      if (countError) throw new Error(`Could not count recent pre-checks: ${countError.message}`);
      if ((count ?? 0) >= PRECHECKS_PER_HOUR) return { outcome: "skipped", reason: "too many pre-checks for this account in the last hour" };
    }
    // What this pre-check is of. Checked again before the result is stored.
    const subject = precheckSubject(row);

    const typed = {
      fullName: row.full_name,
      dateOfBirth: row.date_of_birth ?? "",
      idNumber: row.id_number ?? "",
      documentExpiresOn: row.document_expires_on ?? "",
      documentType: row.document_type,
    };

    let model: string | null = null;

    // Document and consistency: one reading of the ID picture.
    const doc = await download(row.document_path);
    let document: DocumentReading | null = null;
    let documentUnable: ReasonCode | undefined;
    if (doc.mime === "application/pdf") {
      documentUnable = "pdf-not-read";
    } else {
      try {
        const read = await readDocument(doc);
        if (read) ({ model, reading: document } = read);
      } catch (e) {
        documentUnable = failure(e);
        console.warn(`[kyc-precheck] Document reading failed for ${row.id}:`, logText(e));
      }
    }

    // Selfie against the ID picture.
    let selfie: SelfieReading | null = null;
    let selfieUnable: ReasonCode | undefined;
    if (row.selfie_path) {
      if (doc.mime === "application/pdf") {
        selfieUnable = "pdf-not-read";
      } else {
        try {
          const read = await compareSelfie(await download(row.selfie_path), doc);
          if (read) {
            selfie = read.reading;
            model ??= read.model;
          }
        } catch (e) {
          selfieUnable = failure(e);
          console.warn(`[kyc-precheck] Selfie comparison failed for ${row.id}:`, logText(e));
        }
      }
    }

    // Duplicate: the same ID's fingerprint on any other account's pre-check.
    const secret = fingerprintSecret();
    let fingerprint: string | null = null;
    let otherAccounts: number | null = null;
    if (secret && typed.idNumber) {
      fingerprint = idFingerprint(secret, typed.documentType, typed.idNumber);
      const { data: others, error: dupError } = await admin
        .from("kyc_prechecks")
        .select("user_id")
        .eq("id_fingerprint", fingerprint)
        .neq("user_id", userId);
      if (dupError) throw new Error(`Could not look for duplicates: ${dupError.message}`);
      // Only accounts whose check is approved or under review count. A filing
      // that was turned down proves nothing about whose ID it is: anyone who
      // knows a number can type it into a junk check, and that must not mark
      // the real holder as a duplicate for good (week 2 audit, K-6).
      const ids = [...new Set((others ?? []).map((o) => o.user_id))];
      if (ids.length === 0) {
        otherAccounts = 0;
      } else {
        const { data: standing, error: standingError } = await admin
          .from("kyc_requests")
          .select("user_id")
          .in("user_id", ids.slice(0, 200))
          .in("status", ["approved", "pending"]);
        if (standingError) throw new Error(`Could not look for duplicates: ${standingError.message}`);
        otherAccounts = new Set((standing ?? []).map((s) => s.user_id)).size;
      }
    }

    const result = buildPrecheck({
      typed,
      document,
      documentUnable,
      hasSelfie: Boolean(row.selfie_path),
      selfie,
      selfieUnable,
      otherAccounts,
      model,
      // The earliest date anywhere, so an ID expiring today somewhere is not called expired.
      today: kycServerToday().forExpiry,
      ranAt: Math.floor(Date.now() / 1000),
    });

    // The model took a minute or two. If the documents or details changed
    // meanwhile, this result is of something the check no longer holds: drop
    // it, and pre-check what is there now, once (audit K-3).
    const { data: now, error: rereadError } = await readRow();
    if (rereadError) throw new Error(`Could not re-read the submission: ${rereadError.message}`);
    if (!now || now.status !== "pending" || precheckSubject(now) !== subject) {
      if (now?.status === "pending" && attempt < 1) return runKycPrecheck(userId, attempt + 1);
      return { outcome: "skipped", reason: "the submission changed while the pre-check ran" };
    }

    const { error: insertError } = await admin.from("kyc_prechecks").insert({
      kyc_request_id: row.id,
      user_id: userId,
      subject,
      id_fingerprint: fingerprint,
      rules_version: result.rules,
      model: result.model,
      recommendation: result.recommendation,
      result,
    });
    if (insertError) throw new Error(`Could not store the pre-check: ${insertError.message}`);
    return { outcome: "stored", recommendation: result.recommendation };
  } catch (error) {
    console.error("[kyc-precheck] Pre-check failed:", error);
    return { outcome: "skipped", reason: String(error).slice(0, 300) };
  }
}

/**
 * The pre-check of a submission as it stands now, for the reviewer. Caller has
 * authorised.
 *
 * A pre-check applies only while the check still holds the documents and
 * details it read (its subject). changedSince says the newest pre-check on
 * file is of something else: a resubmission whose own pre-check is still
 * running, or a change made after it ran. Throws when the read fails, so a
 * failed read is never taken for "no advice" (audit K-7).
 */
export async function currentPrecheck(
  kycRequestId: string,
  row: PrecheckSubjectRow,
): Promise<{ precheck: (PrecheckResult & { id: number; createdAt: string }) | null; changedSince: boolean }> {
  const { data, error } = await createAdminClient()
    .from("kyc_prechecks")
    .select("id, result, created_at, subject")
    .eq("kyc_request_id", kycRequestId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read the pre-check: ${error.message}`);
  // A decided check's documents and details are gone, so nothing applies to it.
  if (!data || !row.document_path) return { precheck: null, changedSince: false };
  if (data.subject !== precheckSubject(row)) return { precheck: null, changedSince: true };
  const parsed = PrecheckResultSchema.safeParse(data.result);
  return {
    precheck: parsed.success ? { ...parsed.data, id: data.id, createdAt: data.created_at } : null,
    changedSince: false,
  };
}
