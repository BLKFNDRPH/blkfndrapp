import "server-only";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  requireCaller,
  requireKycReviewer,
  AuthError,
  KYC_REVIEWER_ROLES,
  type AuthedCaller,
} from "@/lib/supabase/auth";
import { isStellarAccount } from "@/lib/stellar-address";
import { signAttestation, signRevocation } from "@/lib/managed-wallet";
import { notify, notifyAdmins } from "@/lib/data/notifications";
import { computeDetailsHash } from "@/lib/kyc/details-hash";
import { renewalState, formatDay, RENEWAL_WINDOW_DAYS } from "@/lib/kyc/renewal";
import { WALLETLESS_APPROVAL_DAYS, WALLETLESS_EXPIRED_REASON } from "@/lib/kyc/walletless";
import { SELF_REVIEW_AUDIT_ACTION, SELF_REVIEW_MESSAGE, isSelfReview } from "@/lib/kyc/self-review";
import { ADDRESS_MAX, composeAddress, kycDetailProblems, kycServerToday, type KycRulesField } from "@/lib/kyc/rules";
import { identityClient, simulate } from "@/lib/stellar-clients";
import { currentPrecheck } from "@/lib/data/kyc-precheck";
import { PRECHECK_SUBJECT_COLUMNS, ownKycPath } from "@/lib/kyc/precheck-subject";
import { reviewAdvice, reviewLogFields, writeReviewLog, type ReviewAdvice } from "@/lib/data/kyc-review-log";
import { ALREADY_DECIDED_MESSAGE, CHANGED_MESSAGE, DECIDABLE_FROM, requireNote, type ReviewAction } from "@/lib/kyc/review-log";

/**
 * KYC data access.
 *
 * Every function here re-authorizes. None of them assume the caller already
 * did — that assumption is what produced an anonymous read of every identity
 * document in the Mongo version.
 *
 * Identity columns are not granted to any browser-facing role, so reading them
 * requires the service-role client. Those reads live in `getSubmissionForReview`
 * and nowhere else.
 */

/** What an applicant is allowed to learn about their own submission. */
const APPLICANT_COLUMNS =
  "id, user_id, stellar_address, document_type, document_expires_on, verified_until, status, rejection_reason, created_at, updated_at";

export interface ApplicantSubmission {
  id: string;
  user_id: string;
  /** The wallet this check clears, or null until the applicant attaches one. */
  stellar_address: string | null;
  document_type: string;
  document_expires_on: string | null;
  /** When the last approval runs out (src/lib/kyc/renewal.ts), or null if nothing is approved. */
  verified_until: string | null;
  status: "pending" | "approved" | "rejected";
  rejection_reason: string;
  created_at: string;
  updated_at: string;
}

const SubmissionInput = z.object({
  // Null when the applicant has no wallet yet: the documents are reviewed in
  // the meantime and the wallet is attached later (attachOwnKycWallet).
  stellarAddress: z.string().refine(isStellarAccount, "Not a Stellar account address").nullable(),
  fullName: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320),
  documentType: z.enum(["passport", "drivers_license", "national_id"]),
  documentPath: z.string().trim().min(1).max(1024),
  // The selfie for the pre-check's face comparison (Sprint 2, item 2.2).
  // Optional, so a form loaded before it existed still submits.
  selfiePath: z.string().trim().min(1).max(1024).nullish(),
  idNumber: z.string().trim().min(1).max(100),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD"),
  documentExpiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD"),
  // In parts from the current form. One line from a form loaded before the
  // parts existed, so a page open across the deploy can still submit.
  residentialAddress: z.union([
    z.string().trim().min(1).max(500),
    z.object({
      line1: z.string().max(ADDRESS_MAX.line1 * 2),
      district: z.string().max(ADDRESS_MAX.district * 2),
      city: z.string().max(ADDRESS_MAX.city * 2),
      province: z.string().max(ADDRESS_MAX.province * 2),
      postcode: z.string().max(ADDRESS_MAX.postcode * 2),
      country: z.string().max(ADDRESS_MAX.country * 2),
    }),
  ]),
  detailsHash: z.string().trim().length(64),
  consentGiven: z.literal(true, {
    error: "Consent is required to submit identity documents",
  }),
});

/** Details that can't be on a real document, by field, refused before anything is saved. */
export class KycDetailsError extends Error {
  constructor(readonly fields: Partial<Record<KycRulesField, string>>) {
    super("Some details need fixing. Nothing was sent for review.");
    this.name = "KycDetailsError";
  }
}

/**
 * Refuse an identity check for any wallet but the caller's linked one.
 *
 * A check names the wallet it clears. Once approved, that wallet is attested
 * on-chain and can launch vaults, so it has to be one the applicant has shown
 * they control. That is the wallet linked to their account, which only
 * linkWallet writes, after a signed challenge. Without this check, one person's
 * documents could clear somebody else's wallet. The write policies refuse it
 * too (20261006155050_kyc_wallet_optional_at_submit). Checking here first
 * gives the applicant a message they can act on instead of an RLS error.
 */
async function requireLinkedWallet(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  address: string,
) {
  const { data, error } = await supabase
    .from("profiles")
    .select("stellar_public_key")
    .eq("id", userId)
    .maybeSingle();

  if (error) throw new Error(`Could not save KYC submission: ${error.message}`);
  if (!data?.stellar_public_key || data.stellar_public_key !== address) {
    throw new Error(
      "Your verification can only be attached to the wallet set up on your account, and this one isn't. " +
        "Set it up from your profile's Wallet tab, or submit without a wallet and attach one later.",
    );
  }
}

/** The identity panel in the admin console. */
const IDENTITY_PANEL = "/admin?view=identity";

const DOCUMENTS_BUCKET = "kyc-documents";

/** The least time between two submissions of one check. */
const RESUBMIT_COOLDOWN_MS = 60_000;

/**
 * Delete the identity documents no submission needs any more.
 *
 * A decision clears a check's document_path, and a resubmission replaces it
 * (20261007134943_kyc_identity_deleted_after_decision), but the file is a
 * Storage object, which SQL cannot delete. kyc_documents_to_delete lists every
 * object no row points at: all of this applicant's straight away, and anyone
 * else's an hour after upload, which sweeps up what an abandoned upload, a
 * deleted account or a failed delete left behind.
 *
 * Never throws. It runs after the decision or submission is recorded, and a
 * failure here must not report that as failed. The next run deletes whatever
 * this one missed.
 */
async function deleteUnusedKycDocuments(userId: string) {
  const admin = createAdminClient();
  const { data: paths, error } = await admin.rpc("kyc_documents_to_delete", { for_user: userId });
  if (error) {
    console.error("[kyc] Could not list documents to delete:", error.message);
    return;
  }
  if (!paths?.length) return;

  const { error: removeError } = await admin.storage.from(DOCUMENTS_BUCKET).remove(paths);
  if (removeError) console.error("[kyc] Could not delete documents:", removeError.message);
}

/**
 * Tell the KYC reviewers a check is waiting, in the bell and by email. Nothing
 * told them before: a submission sat in the queue until someone happened to
 * open the panel.
 */
async function tellReviewers(title: string) {
  await notifyAdmins(
    title,
    "Documents are waiting to be checked. Review them from Identity Verification in the admin console.",
    undefined,
    KYC_REVIEWER_ROLES,
    { url: IDENTITY_PANEL, email: true },
  );
}

/**
 * File or resubmit the caller's own KYC.
 *
 * The row is written through the caller's own client, so RLS applies: the
 * insert policy pins user_id to the caller, forces status to pending, and
 * requires the address to be the caller's linked wallet. An argument claiming
 * to be someone else, or naming someone else's wallet, cannot get past the
 * database.
 *
 * Deliberately not an upsert. PostgREST compiles `.upsert()` into
 * INSERT ... ON CONFLICT DO UPDATE, and Postgres requires SELECT privilege on
 * every column that statement assigns. This role holds UPDATE but not SELECT on
 * the identity columns — the withholding that makes this table safe — so the
 * statement was refused outright, before RLS was consulted, and no submission
 * ever landed. A plain UPDATE carries no such requirement, so the two cases are
 * separated here.
 */
export async function submitOwnKyc(input: unknown) {
  const caller = await requireCaller();
  const parsed = SubmissionInput.parse(input);

  // The form runs the same rules, but only this run counts: the action is a
  // public endpoint, and QA posted an under-age, expired, keyboard-mash check
  // straight past the form's (Cycle 7, BF-108).
  const problems = kycDetailProblems(parsed, kycServerToday());
  if (Object.keys(problems).length > 0) throw new KycDetailsError(problems);

  // Saved as one line, joined exactly as the browser joined it for the hash.
  const residentialAddress =
    typeof parsed.residentialAddress === "string"
      ? parsed.residentialAddress
      : composeAddress(parsed.residentialAddress);

  // The upload route files a document under the uploader's own id. Whatever a
  // check points at is deleted once it is decided, so a check must never point
  // at a file under someone else's.
  if (!ownKycPath(caller.userId, parsed.documentPath, "document")) {
    throw new Error("That document wasn't uploaded from your account. Upload it again.");
  }
  if (parsed.selfiePath && !ownKycPath(caller.userId, parsed.selfiePath, "selfie")) {
    throw new Error("That selfie wasn't taken from your account. Take it again.");
  }

  const supabase = await createClient();

  // rejection_reason is absent on purpose: the applicant has no grant on it.
  // A new row gets '' by default, and a resubmission is cleared by the
  // kyc_requests_clear_rejection_reason trigger.
  const details = {
    full_name: parsed.fullName,
    email: parsed.email,
    document_type: parsed.documentType,
    document_path: parsed.documentPath,
    // Null on a resubmission without one, so an earlier selfie is let go of.
    selfie_path: parsed.selfiePath ?? null,
    id_number: parsed.idNumber,
    date_of_birth: parsed.dateOfBirth,
    document_expires_on: parsed.documentExpiresOn,
    residential_address: residentialAddress,
    details_hash: parsed.detailsHash,
    consent_given: parsed.consentGiven,
    status: "pending" as const,
  };

  const { data: existing, error: readError } = await supabase
    .from("kyc_requests")
    .select("stellar_address, status, verified_until")
    .eq("user_id", caller.userId)
    .maybeSingle();

  if (readError) throw new Error(`Could not save KYC submission: ${readError.message}`);

  // One submission a minute. Each one emails every reviewer and starts a
  // pre-check, and nothing a person does by hand needs more (week 2 audit,
  // K-8). Read with the service role: the applicant has no grant on the time.
  if (existing?.status === "pending") {
    const { data: last } = await createAdminClient()
      .from("kyc_requests")
      .select("updated_at")
      .eq("user_id", caller.userId)
      .maybeSingle();
    if (last && Date.now() - new Date(last.updated_at).getTime() < RESUBMIT_COOLDOWN_MS) {
      throw new Error("You submitted a moment ago. Wait a minute, then submit again.");
    }
  }

  if (!existing) {
    if (parsed.stellarAddress) {
      await requireLinkedWallet(supabase, caller.userId, parsed.stellarAddress);
    }

    const { error } = await supabase
      .from("kyc_requests")
      .insert({ user_id: caller.userId, stellar_address: parsed.stellarAddress, ...details });

    if (error) {
      // The only unique key an applicant can collide with is another account's
      // stellar_address; their own row would have been found above.
      if (error.code === "23505") {
        throw new Error("That wallet already has an identity check on another account.");
      }
      // Until 20261006155050_kyc_wallet_optional_at_submit is applied, the
      // column is required and the policy compares it with the linked wallet,
      // so a check with no wallet is refused by one or the other.
      if (!parsed.stellarAddress && (error.code === "23502" || error.code === "42501")) {
        throw new Error(
          "Submitting before you have a wallet isn't switched on yet. Set up your wallet from your profile's Wallet tab, then submit.",
        );
      }
      throw new Error(`Could not save KYC submission: ${error.message}`);
    }
    // Uploads from an attempt that never got this far.
    await deleteUnusedKycDocuments(caller.userId);
    await tellReviewers("New identity check to review");
    return;
  }

  // An approved check is resubmitted only to renew it, from RENEWAL_WINDOW_DAYS
  // before the document it was approved on expires. The update policy has the
  // same rule; this says so in words instead of updating nothing.
  const renewing = existing.status === "approved";
  if (renewing && (renewalState(existing.verified_until) ?? "current") === "current") {
    throw new Error(
      existing.verified_until
        ? `Your identity check is already approved. You can renew it from ${RENEWAL_WINDOW_DAYS} days before your ID expires on ${formatDay(existing.verified_until)}.`
        : "Your identity check is already approved — there is nothing to resubmit.",
    );
  }

  // stellar_address carries no UPDATE grant, so a resubmission cannot move an
  // existing record onto a different wallet. Say so rather than accept the
  // form and silently keep the old address.
  if (existing.stellar_address) {
    if (existing.stellar_address !== parsed.stellarAddress) {
      throw new Error(
        `Your verification is attached to the wallet ending ${existing.stellar_address.slice(-4)}. Switch to that wallet and set it up on your account again to resubmit, or contact support to move it.`,
      );
    }
    // The address on file must still be linked: removing a wallet from the
    // account unlinks it, so someone resubmitting afterwards links it again
    // first.
    await requireLinkedWallet(supabase, caller.userId, existing.stellar_address);
  }

  const { error } = await supabase
    .from("kyc_requests")
    .update(details)
    .eq("user_id", caller.userId);

  if (error) throw new Error(`Could not save KYC submission: ${error.message}`);

  // The document this one replaces.
  await deleteUnusedKycDocuments(caller.userId);

  // A check first filed without a wallet, resubmitted now that there is one.
  if (!existing.stellar_address && parsed.stellarAddress) {
    await attachOwnKycWallet();
  }
  await tellReviewers(renewing ? "An identity check is being renewed" : "An identity check was resubmitted");
}

/**
 * Attach the caller's linked wallet to their own identity check, which was
 * filed without one.
 *
 * Through the service role, because stellar_address has no UPDATE grant: a
 * browser-facing role must never be able to point a check at a wallet. What
 * this writes is exactly what the write policies would accept on an insert --
 * the caller's linked wallet, which linkWallet sets only after a signed
 * challenge -- and only onto the caller's own row, and only while it has no
 * wallet, so it can never move a check from one wallet to another.
 *
 * The details hash is recomputed with the address, so the commitment the
 * attestation puts on-chain binds the details to this wallet, as it does for a
 * check filed with one. On an approved check, the same update deletes those
 * details: the hash is final once the wallet is in it.
 *
 * An approved check gets its wallet here and still needs a reviewer to record
 * it on-chain, so they are told.
 */
export async function attachOwnKycWallet(): Promise<{
  address: string;
  status: ApplicantSubmission["status"];
}> {
  const caller = await requireCaller();
  const supabase = await createClient();

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("stellar_public_key")
    .eq("id", caller.userId)
    .maybeSingle();
  if (profileError) throw new Error(`Could not attach your wallet: ${profileError.message}`);
  const linked = profile?.stellar_public_key ?? "";
  if (!isStellarAccount(linked)) {
    throw new Error("Set up your wallet from your profile's Wallet tab first, then attach it.");
  }

  const admin = createAdminClient();
  const { data: row, error } = await admin
    .from("kyc_requests")
    .select(
      "stellar_address, status, rejection_reason, verified_until, full_name, date_of_birth, document_type, id_number, document_expires_on, residential_address",
    )
    .eq("user_id", caller.userId)
    .maybeSingle();
  if (error) throw new Error(`Could not attach your wallet: ${error.message}`);
  if (!row) throw new Error("There's no identity check to attach a wallet to yet.");

  // A rejection deleted the details the hash is computed from. Resubmitting
  // brings them back and attaches the wallet in the same step.
  if (row.status === "rejected") {
    throw new Error(
      row.rejection_reason === WALLETLESS_EXPIRED_REASON
        ? `${WALLETLESS_EXPIRED_REASON}. Submit again, and your wallet is attached with it.`
        : "Your identity check wasn't accepted. Submit it again, and your wallet is attached with it.",
    );
  }

  // An approval whose ID has expired can't be recorded on-chain any more
  // (attestSubmission refuses it), so attaching would only tell the reviewers
  // about something they can't act on. The applicant verifies again instead.
  if (row.status === "approved" && renewalState(row.verified_until) === "lapsed") {
    throw new Error(
      `Your ID expired on ${formatDay(row.verified_until!)}, so this approval can't be completed. Verify again with a current one, and your wallet is attached with it.`,
    );
  }

  if (row.stellar_address) {
    if (row.stellar_address === linked) {
      return { address: linked, status: row.status as ApplicantSubmission["status"] };
    }
    throw new Error(
      `Your verification is already attached to the wallet ending ${row.stellar_address.slice(-4)}.`,
    );
  }

  const detailsHash = await computeDetailsHash({
    fullName: row.full_name,
    dateOfBirth: row.date_of_birth ?? "",
    documentType: row.document_type,
    idNumber: row.id_number ?? "",
    documentExpiresOn: row.document_expires_on ?? "",
    residentialAddress: row.residential_address ?? "",
    stellarAddress: linked,
  });

  const { data: updated, error: updateError } = await admin
    .from("kyc_requests")
    .update({ stellar_address: linked, details_hash: detailsHash })
    .eq("user_id", caller.userId)
    .is("stellar_address", null)
    .select("status")
    .maybeSingle();
  if (updateError) {
    if (updateError.code === "23505") {
      throw new Error("That wallet already has an identity check on another account.");
    }
    throw new Error(`Could not attach your wallet: ${updateError.message}`);
  }
  if (!updated) throw new Error("Your verification changed while the wallet was being attached. Reload and try again.");

  if (updated.status === "approved") {
    await notifyAdmins(
      "An approved identity check is ready to record on-chain",
      "An applicant approved without a wallet has attached one. Record it on-chain from the identity panel so they can open a vault.",
      undefined,
      KYC_REVIEWER_ROLES,
      { url: IDENTITY_PANEL, email: true },
    );
  }

  return { address: linked, status: updated.status as ApplicantSubmission["status"] };
}

/**
 * Status of the caller's own submission.
 *
 * Returns status fields only — the column grants make anything else
 * unreadable through this client regardless of what is asked for.
 */
export async function getOwnSubmission(): Promise<ApplicantSubmission | null> {
  const caller = await requireCaller();

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("kyc_requests")
    .select(APPLICANT_COLUMNS)
    .eq("user_id", caller.userId)
    .maybeSingle();

  if (error) throw new Error(`Could not read KYC status: ${error.message}`);
  return (data as ApplicantSubmission | null) ?? null;
}

/** Queue for the admin console. Identity fields deliberately excluded. */
export async function listSubmissionsForReview(
  status?: "pending" | "approved" | "rejected",
) {
  await requireKycReviewer();

  const admin = createAdminClient();
  let query = admin
    .from("kyc_requests")
    .select("id, user_id, stellar_address, document_type, document_expires_on, verified_until, status, rejection_reason, created_at")
    .order("created_at", { ascending: true });

  if (status) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) throw new Error(`Could not list KYC submissions: ${error.message}`);
  return data ?? [];
}

/**
 * Full record for one submission, including identity fields and a short-lived
 * signed URL for the document.
 *
 * The only place identity data is read. Admin-only, one record at a time — a
 * reviewer opening a case, never a bulk export.
 */
export async function getSubmissionForReview(submissionId: string) {
  await requireKycReviewer();
  z.string().uuid().parse(submissionId);

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("kyc_requests")
    .select("*")
    .eq("id", submissionId)
    .maybeSingle();

  if (error) throw new Error(`Could not read KYC submission: ${error.message}`);
  if (!data) return null;

  // The name the applicant goes by on the site, beside the one on the
  // document, so the reviewer sees a mismatch (QA Cycle 7, BF-110). Not
  // essential to a review, so a failed read leaves it out.
  const { data: profile } = await admin
    .from("profiles")
    .select("display_name")
    .eq("id", data.user_id)
    .maybeSingle();
  const withAccount = { ...data, account_name: profile?.display_name ?? null };

  // The AI pre-check's advice (item 2.2), of the documents now on file. A
  // failed read shows as no advice here; a decision reads it again and stops
  // if that read fails.
  const { precheck, changedSince } = await currentPrecheck(data.id, data).catch((err) => {
    console.error("[kyc] Could not read the pre-check:", err instanceof Error ? err.message : err);
    return { precheck: null, changedSince: false };
  });
  const withPrecheck = { ...withAccount, precheck, precheckChanged: changedSince };

  // A decided check's document and selfie have been deleted.
  if (!data.document_path) return { ...withPrecheck, documentUrl: null, selfieUrl: null };

  // Long enough to review, short enough that a leaked URL expires quickly.
  const sign = async (path: string | null) => {
    if (!path) return null;
    const { data: signed, error: signError } = await admin.storage
      .from(DOCUMENTS_BUCKET)
      .createSignedUrl(path, 60 * 5);
    if (signError) console.error("[kyc] Could not sign a document URL:", signError.message);
    return signed?.signedUrl ?? null;
  };

  return {
    ...withPrecheck,
    documentUrl: await sign(data.document_path),
    selfieUrl: await sign(data.selfie_path),
  };
}

/**
 * Refuse a reviewer acting on their own identity check, and put the attempt on
 * the audit log. Called before anything is written, on-chain or off.
 */
async function refuseSelfReview(caller: AuthedCaller, submissionId: string, attempted: string): Promise<never> {
  const { error } = await createAdminClient().from("admin_audit_log").insert({
    action: SELF_REVIEW_AUDIT_ACTION,
    actor_id: caller.userId,
    target_email: (caller.email ?? "").toLowerCase(),
    detail: `${attempted} on their own submission ${submissionId}`,
  });
  // Logged rather than thrown: the refusal stands either way.
  if (error) console.error("[kyc] Could not write the self-review audit entry:", error.message);
  throw new AuthError(SELF_REVIEW_MESSAGE, 403);
}

/** A version stamp from the reviewer's screen, or null when none was sent. */
function seenVersion(seen: unknown): string | null {
  return typeof seen === "string" && seen.length > 0 && seen.length <= 64 ? seen : null;
}

export async function decideSubmission(
  submissionId: string,
  decision: "approved" | "rejected",
  rejectionReason = "",
  options: {
    /** For an approval: whether it is on-chain yet, or waits for the applicant's wallet. */
    recorded?: boolean;
    /** What to tell the applicant, in place of the usual words for the decision. */
    notice?: { title: string; caption: string };
    /**
     * For the review log (item 3.1). action defaults to the decision; advice,
     * when the caller has already read it, saves reading it again. note is the
     * reviewer's, required when the decision goes against the AI's advice.
     */
    review?: {
      action?: ReviewAction;
      advice?: ReviewAdvice | null;
      note?: unknown;
      /** updated_at of the check as the reviewer's screen read it (audit K-4). */
      seen?: unknown;
    };
  } = {},
) {
  const caller = await requireKycReviewer();
  z.string().uuid().parse(submissionId);
  z.enum(["approved", "rejected"]).parse(decision);
  const recorded = options.recorded ?? true;

  const admin = createAdminClient();
  const reason = decision === "rejected" ? rejectionReason.slice(0, 500) : "";

  // The AI's advice of the documents on file, read before they are deleted
  // with the decision, and the note a decision against it needs, checked
  // before anything is written. The reviewer's own check skips both: it is
  // refused below, and that refusal is the one to show.
  const action: ReviewAction =
    options.review?.action ?? (decision === "rejected" ? "rejected" : recorded ? "approved" : "approved-awaiting-wallet");
  let advice = options.review?.advice;
  let note = "";
  const { data: before, error: beforeError } = await admin
    .from("kyc_requests")
    .select(`user_id, status, updated_at, ${PRECHECK_SUBJECT_COLUMNS}`)
    .eq("id", submissionId)
    .maybeSingle();
  if (beforeError) throw new Error(`Could not record KYC decision: ${beforeError.message}`);
  if (before && !isSelfReview(caller.userId, before.user_id)) {
    // A decision is made on a check under review, once. Deciding a decided
    // check again was how the note below could be stepped around: turn it
    // down, which agrees with "needs attention", then approve what is by then
    // a check with no documents and so no advice (week 2 audit, K-2).
    if (!DECIDABLE_FROM[action].includes(before.status)) throw new Error(ALREADY_DECIDED_MESSAGE);
    // The reviewer decided what their screen showed. If the applicant has
    // resubmitted since, that is not what is on file now (audit K-4).
    const seen = seenVersion(options.review?.seen);
    if (seen && seen !== before.updated_at) throw new Error(CHANGED_MESSAGE);
    if (advice === undefined) advice = await reviewAdvice(submissionId, before);
    note = requireNote(action, advice?.recommendation ?? null, options.review?.note);
  }

  // Returning the row serves two purposes: it confirms the update actually hit
  // a submission, and it yields the applicant to notify without a second read.
  // The reviewer's own check is excluded in the same statement, so there is no
  // window between checking whose it is and deciding it. Nor between reading
  // the check above and deciding it: a check resubmitted or decided in that
  // moment no longer has that status and time, and is left alone.
  //
  // The decision and its review-log entry are written together by
  // kyc_decide_logged (20261222120000): both, or neither (audit K-7).
  const { data: decided, error } = await admin.rpc("kyc_decide_logged", {
    p_request: submissionId,
    p_reviewer: caller.userId,
    p_reviewer_email: caller.email ?? "",
    p_status: decision,
    p_reason: reason,
    p_from: DECIDABLE_FROM[action],
    p_seen: before?.updated_at ?? null,
    p_action: action,
    ...reviewLogFields(action, advice ?? null, note),
  });
  const data = decided?.[0] ? { user_id: decided[0].applicant, verified_until: decided[0].approved_until } : null;

  if (error) throw new Error(`Could not record KYC decision: ${error.message}`);
  if (!data) {
    // Nothing matched: there is no such check, it is the reviewer's own, or it
    // changed since it was read a moment ago.
    const { data: own } = await admin.from("kyc_requests").select("user_id").eq("id", submissionId).maybeSingle();
    if (own && isSelfReview(caller.userId, own.user_id)) {
      await refuseSelfReview(caller, submissionId, decision === "approved" ? "Approve" : "Turn down");
    }
    if (own) throw new Error(CHANGED_MESSAGE);
    throw new Error("Could not record KYC decision: no such submission.");
  }

  // The decision cleared the identity details and the document's path
  // (kyc_requests_drop_identity_after_decision). This deletes the file.
  await deleteUnusedKycDocuments(data.user_id);

  // Tell the applicant. Without this the decision was visible only to someone
  // who thought to revisit the verification page and read a step indicator --
  // an approved creator had no way to learn they were cleared. notify()
  // swallows its own failures, so a notification problem cannot undo a
  // decision that is already recorded.
  //
  // A renewal turned down leaves the previous approval on the record until its
  // date (verified_until is kept), so the applicant hears that too.
  const stillUntil =
    decision === "rejected" && renewalState(data.verified_until) !== "lapsed" ? data.verified_until : null;
  await notify({
    userId: data.user_id,
    title:
      options.notice?.title ??
      (decision === "rejected"
        ? "We couldn't verify your document"
        : recorded
          ? "Identity verified"
          : "Identity approved: one step left"),
    caption:
      options.notice?.caption ??
      (decision === "rejected"
        ? (reason
            ? `${reason.replace(/[.\s]+$/, "")}. Upload a clearer copy and submit again.`
            : "Upload a clearer copy and submit again.") +
          (stillUntil ? ` Your current verification holds until ${formatDay(stillUntil)}.` : "")
        : recorded
          ? "You can open a vault for your project."
          : `A reviewer approved your documents. Set up a wallet and attach it on the verification page within ${WALLETLESS_APPROVAL_DAYS} days to finish.`),
    url: "/profile/kyc-attestation",
    // The applicant was told "we'll notify you by email".
    email: "account",
  });
}

/**
 * Approve a submission by writing its attestation on-chain, signed by the
 * reviewer's platform-managed key — no wallet, no Varial.
 *
 * This is the walletless path a KYC attestor works through every day: they open
 * a case, decide, and the server signs the attestation with the key it holds for
 * them. The key must already be appointed on the registry — an owner does that
 * once, from their own wallet — or the chain rejects the write, which is the
 * error the reviewer sees.
 *
 * The chain write comes before the database decision on purpose: a failed attest
 * must not leave a submission marked approved that the ledger never recorded.
 */
export async function attestSubmission(submissionId: string, note?: unknown, seen?: unknown) {
  const caller = await requireKycReviewer();
  z.string().uuid().parse(submissionId);

  const email = (caller.email ?? "").toLowerCase();
  if (!email) throw new Error("Your account has no email to bind a signing key to.");

  const admin = createAdminClient();

  // Confirm the reviewer holds a managed key before touching the submission, so
  // someone without one gets a plain reason rather than a contract error.
  const { data: me } = await admin
    .from("platform_admins")
    .select("managed_wallet")
    .eq("email", email)
    .maybeSingle();
  if (!me?.managed_wallet) {
    throw new Error(
      "You do not have a managed attestor key. An owner grants one by adding you as a KYC Attestor.",
    );
  }

  const { data: sub, error } = await admin
    .from("kyc_requests")
    .select(`user_id, stellar_address, details_hash, status, verified_until, updated_at, ${PRECHECK_SUBJECT_COLUMNS}`)
    .eq("id", submissionId)
    .maybeSingle();
  if (error) throw new Error(`Could not read KYC submission: ${error.message}`);
  if (!sub) throw new Error("That submission does not exist.");
  // Before the chain write: decideSubmission would refuse too, but only after
  // the attestation had already gone on the record.
  if (isSelfReview(caller.userId, sub.user_id)) await refuseSelfReview(caller, submissionId, "Attest");
  // Before the chain write: what is about to be attested must be what the
  // reviewer's screen showed, not a resubmission that arrived since (audit K-4).
  const seenAt = seenVersion(seen);
  if (seenAt && seenAt !== sub.updated_at) throw new Error(CHANGED_MESSAGE);
  // Approved on its documents and still without a wallet: there is nothing to
  // record yet, and nothing new to tell the applicant or the review log.
  if (sub.status === "approved" && !sub.stellar_address) {
    throw new Error("This check is approved, but the applicant hasn't attached a wallet yet. It can be recorded on-chain once they do.");
  }
  // A turned-down check's hash commits to the document that was refused. It
  // can be recorded only after the applicant resubmits and it is approved.
  if (sub.status === "rejected") {
    throw new Error("This check was turned down, so there is nothing to record on-chain. It can be approved once the applicant submits again.");
  }
  // Recording an approval whose ID has expired would put a lapsed
  // verification back on the record. The applicant renews it instead.
  if (sub.status === "approved" && renewalState(sub.verified_until) === "lapsed") {
    throw new Error("The ID behind this approval has expired. The applicant needs to verify again with a current one.");
  }

  // For the review log: what this approval is, the AI's advice of the
  // documents, and the note a decision against it needs. Checked here, before
  // the chain write, so a missing note never leaves an attestation behind. An
  // approval already given that is only now recorded on-chain is not a new
  // decision on the documents, so it is not compared.
  const action: ReviewAction =
    sub.status === "approved" ? "recorded-on-chain" : sub.stellar_address ? "approved" : "approved-awaiting-wallet";
  const advice = action === "recorded-on-chain" ? null : await reviewAdvice(submissionId, sub);
  const review = { action, advice, note: requireNote(action, advice?.recommendation ?? null, note), seen: seenAt };

  // A renewal: a check under review that an earlier approval still stands for.
  const renewal = sub.status === "pending" && sub.verified_until !== null;
  const notice =
    renewal && sub.document_expires_on
      ? {
          title: "Identity verification renewed",
          caption: `Your verification now holds until ${formatDay(sub.document_expires_on)}.`,
        }
      : undefined;

  // Filed before the applicant had a wallet: the documents can be approved,
  // but there is no address to attest yet. attachOwnKycWallet tells the
  // reviewers when there is, and this same call then records it.
  if (!sub.stellar_address) {
    await decideSubmission(submissionId, "approved", "", { recorded: false, review });
    return { address: null, attestor: me.managed_wallet };
  }

  try {
    await signAttestation({
      keyRef: email,
      subject: sub.stellar_address,
      kycHashHex: sub.details_hash,
    });
  } catch (err) {
    // Any failure but "already attested" stops us marking it approved.
    const msg = err instanceof Error ? err.message : String(err);
    if (!/AlreadyAttested|#12/i.test(msg)) throw err;

    // The wallet is on the record already. Either an earlier attempt landed
    // there and its database write did not, so the record holds this hash and
    // the decision only needs syncing. Or this is a renewal, and the record
    // still holds the previous document's hash. The registry replaces one only
    // by a revoke and a fresh attest. If the attest fails after the revoke, the
    // check stays pending and a retry attests it from scratch.
    const onRecord = await recordedHash(sub.stellar_address);
    if (onRecord === null) throw new Error("Could not read the on-chain attestation for this wallet. Try again.");
    if (onRecord !== sub.details_hash.toLowerCase()) {
      await signRevocation({ keyRef: email, subject: sub.stellar_address });
      await signAttestation({ keyRef: email, subject: sub.stellar_address, kycHashHex: sub.details_hash });
    }
  }
  await decideSubmission(submissionId, "approved", "", { notice, review });

  return { address: sub.stellar_address, attestor: me.managed_wallet };
}

/** The hash on the public record for a wallet, as hex, or null when it can't be read. */
async function recordedHash(address: string): Promise<string | null> {
  const hash = await simulate(() => identityClient().get_attestation({ address }), `get_attestation(${address})`);
  // Typed as a Buffer, but a contract refusal (NotAttested) comes back as an
  // Err object, not a throw. Checked on testnet.
  return hash instanceof Uint8Array ? Buffer.from(hash).toString("hex") : null;
}

/** The managed attestor key the platform holds for the current reviewer, or
 *  null. The panel uses it to decide whether to offer walletless attestation. */
export async function myManagedAttestor(): Promise<string | null> {
  const caller = await requireKycReviewer();
  const email = (caller.email ?? "").toLowerCase();
  if (!email) return null;
  const admin = createAdminClient();
  const { data } = await admin
    .from("platform_admins")
    .select("managed_wallet")
    .eq("email", email)
    .maybeSingle();
  return data?.managed_wallet ?? null;
}

/**
 * Revoke a submission's attestation on-chain with the reviewer's managed key,
 * then mark it rejected. The mirror of attestSubmission.
 *
 * Also how a lapsed verification comes off the record: its ID expired and was
 * not renewed. A renewal still under review keeps its status, since approving
 * it records the wallet afresh.
 */
export async function revokeSubmissionAttestation(submissionId: string) {
  const caller = await requireKycReviewer();
  z.string().uuid().parse(submissionId);

  const email = (caller.email ?? "").toLowerCase();
  const admin = createAdminClient();
  const { data: me } = await admin
    .from("platform_admins")
    .select("managed_wallet")
    .eq("email", email)
    .maybeSingle();
  if (!me?.managed_wallet) {
    throw new Error("You do not have a managed attestor key.");
  }

  const { data: sub, error } = await admin
    .from("kyc_requests")
    .select("user_id, stellar_address, status, verified_until")
    .eq("id", submissionId)
    .maybeSingle();
  if (error) throw new Error(`Could not read KYC submission: ${error.message}`);
  if (!sub) throw new Error("That submission does not exist.");
  if (isSelfReview(caller.userId, sub.user_id)) await refuseSelfReview(caller, submissionId, "Revoke");

  // Nothing on-chain for a check that never had a wallet.
  if (sub.stellar_address) {
    try {
      await signRevocation({ keyRef: email, subject: sub.stellar_address });
    } catch (err) {
      // Already off the record. There is nothing to undo on-chain, and the row
      // is brought in line below.
      const msg = err instanceof Error ? err.message : String(err);
      if (!/NotAttested|#13/i.test(msg)) throw err;
    }
  }

  // Nothing stands on the record for this check any more.
  const { error: clearError } = await admin
    .from("kyc_requests")
    .update({ verified_until: null })
    .eq("id", submissionId);
  if (clearError) throw new Error(`Could not record the revocation: ${clearError.message}`);

  const lapsedOn = renewalState(sub.verified_until) === "lapsed" ? sub.verified_until : null;
  const lapsed = lapsedOn
    ? {
        title: "Your identity verification has lapsed",
        caption: `Your ID expired on ${formatDay(lapsedOn)}. Verify again with a current document to open vaults.`,
      }
    : null;

  if (sub.status === "pending") {
    // No decision on the renewal under review, so decideSubmission is not
    // called; the revoke still goes on the review log.
    await writeReviewLog({ caller, kycRequestId: submissionId, applicantId: sub.user_id, action: "revoked", advice: null });
    await notify({
      userId: sub.user_id,
      title: lapsed?.title ?? "Your identity verification was withdrawn",
      caption: "A reviewer is still checking the document you sent to renew it. You'll hear when they've decided.",
      url: "/profile/kyc-attestation",
      email: "account",
    });
  } else {
    await decideSubmission(submissionId, "rejected", "", { notice: lapsed ?? undefined, review: { action: "revoked" } });
  }

  return { address: sub.stellar_address };
}

export { AuthError };
