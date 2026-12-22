import "server-only";

import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireKycReviewer, type AuthedCaller } from "@/lib/supabase/auth";
import { currentPrecheck } from "@/lib/data/kyc-precheck";
import type { PrecheckSubjectRow } from "@/lib/kyc/precheck-subject";
import {
  aiAgreement,
  type AiRecommendation,
  type ReviewAction,
  type ReviewLogEntry,
} from "@/lib/kyc/review-log";

/**
 * The KYC review log on the server (Sprint 2, item 3.1). The table is
 * server-only (20261222100000_kyc_review_log.sql): written here with the
 * service role after the caller is known to be a reviewer, read here for
 * reviewers and owners.
 */

/** The AI pre-check's advice of the documents on file now, as the log keeps it. */
export interface ReviewAdvice {
  precheckId: number;
  recommendation: AiRecommendation;
  reasons: string[];
}

export async function reviewAdvice(kycRequestId: string, row: PrecheckSubjectRow): Promise<ReviewAdvice | null> {
  const { precheck } = await currentPrecheck(kycRequestId, row);
  if (!precheck) return null;
  const c = precheck.checks;
  return {
    precheckId: precheck.id,
    recommendation: precheck.recommendation,
    reasons: [...new Set([...c.document.reasons, ...c.consistency.reasons, ...c.selfie.reasons, ...c.duplicate.reasons])],
  };
}

/**
 * What the log keeps of the AI's advice for an action, as kyc_decide_logged's
 * arguments. A revoke and a recording on-chain are not decisions on the
 * documents, so they are not compared with the advice.
 */
export function reviewLogFields(action: ReviewAction, advice: ReviewAdvice | null, note: string) {
  const compared = action === "revoked" || action === "recorded-on-chain" ? null : advice;
  return {
    p_precheck: compared?.precheckId ?? null,
    p_ai_recommendation: compared?.recommendation ?? null,
    p_ai_reasons: compared?.reasons ?? [],
    p_ai_agrees: aiAgreement(action, compared?.recommendation ?? null),
    p_note: note,
  };
}

/**
 * Append one entry that goes with no change of status: a revoke while a
 * renewal is still under review. Decisions are logged by kyc_decide_logged, in
 * the same step as the decision. A failed write here is logged, not thrown: it
 * comes after the revocation is on-chain, and failing the request then would
 * report an error for something that stands.
 */
export async function writeReviewLog(entry: {
  caller: AuthedCaller;
  kycRequestId: string;
  applicantId: string;
  action: ReviewAction;
  advice: ReviewAdvice | null;
  note?: string;
  rejectionReason?: string;
}) {
  const compared = entry.action === "revoked" || entry.action === "recorded-on-chain" ? null : entry.advice;
  const agrees = aiAgreement(entry.action, compared?.recommendation ?? null);
  const { error } = await createAdminClient()
    .from("kyc_review_log")
    .insert({
      kyc_request_id: entry.kycRequestId,
      applicant_id: entry.applicantId,
      reviewer_id: entry.caller.userId,
      reviewer_email: (entry.caller.email ?? "").toLowerCase(),
      action: entry.action,
      precheck_id: compared?.precheckId ?? null,
      ai_recommendation: compared?.recommendation ?? null,
      ai_reasons: compared?.reasons ?? [],
      ai_agrees: agrees,
      note: entry.note ?? "",
      rejection_reason: (entry.rejectionReason ?? "").slice(0, 500),
    });
  if (error) console.error(`[kyc-review-log] Could not log ${entry.action} on ${entry.kycRequestId}:`, error.message);
}

const ListQuery = z.strictObject({
  /** Entries older than this id, for the next page. */
  before: z.number().int().positive().optional(),
  /** One check's history. */
  kycRequestId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

/** Newest first. KYC reviewers and owners. */
export async function listReviewLog(query: unknown = {}): Promise<{ entries: ReviewLogEntry[]; more: boolean }> {
  await requireKycReviewer();
  const { before, kycRequestId, limit = 50 } = ListQuery.parse(query);

  let q = createAdminClient()
    .from("kyc_review_log")
    .select("id, kyc_request_id, reviewer_email, action, ai_recommendation, ai_reasons, ai_agrees, note, rejection_reason, created_at")
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (before) q = q.lt("id", before);
  if (kycRequestId) q = q.eq("kyc_request_id", kycRequestId);

  const { data, error } = await q;
  if (error) throw new Error(`Could not read the review log: ${error.message}`);
  const rows = data ?? [];

  return {
    more: rows.length > limit,
    entries: rows.slice(0, limit).map((r) => ({
      id: r.id,
      kycRequestId: r.kyc_request_id,
      reviewerEmail: r.reviewer_email,
      // The table's check constraint holds it to REVIEW_ACTIONS.
      action: r.action as ReviewAction,
      aiRecommendation: (r.ai_recommendation as AiRecommendation | null) ?? null,
      aiReasons: r.ai_reasons ?? [],
      aiAgrees: r.ai_agrees,
      note: r.note,
      rejectionReason: r.rejection_reason,
      createdAt: r.created_at,
    })),
  };
}
