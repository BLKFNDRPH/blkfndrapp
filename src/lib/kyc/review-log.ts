/**
 * The KYC review log's rules (Sprint 2, item 3.1). Pure, shared by the server
 * and the reviewer panel, so the panel asks for a note exactly when the server
 * will insist on one.
 *
 * A decision is compared with the AI pre-check's advice of the documents on
 * file. Approving a check the pre-check marked "needs-attention", or turning
 * down one it marked "looks-fine", goes against the advice and needs the
 * reviewer's note (decision of 2026-12-21). "incomplete" is no advice either
 * way, and a revoke or a later on-chain recording is not a decision on the
 * documents, so neither is compared.
 */

export const REVIEW_ACTIONS = [
  "approved",
  "approved-awaiting-wallet",
  "recorded-on-chain",
  "rejected",
  "revoked",
] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

export type AiRecommendation = "looks-fine" | "needs-attention" | "incomplete";

export const REVIEW_NOTE_MAX = 500;

/** Whether the decision went with the advice; null when there is none to go by. */
export function aiAgreement(action: ReviewAction, recommendation: AiRecommendation | null): boolean | null {
  if (recommendation === null || recommendation === "incomplete") return null;
  if (action === "approved" || action === "approved-awaiting-wallet") return recommendation === "looks-fine";
  if (action === "rejected") return recommendation === "needs-attention";
  return null;
}

export function noteRequired(action: ReviewAction, recommendation: AiRecommendation | null): boolean {
  return aiAgreement(action, recommendation) === false;
}

/** The note as stored: trimmed, at most REVIEW_NOTE_MAX characters. */
export function cleanNote(note: unknown): string {
  return typeof note === "string" ? note.trim().slice(0, REVIEW_NOTE_MAX) : "";
}

export const NOTE_REQUIRED_MESSAGE =
  "This decision goes against the AI pre-check's advice. Write a short note on why before deciding.";

/** Throws when the note the decision needs is missing; returns the note to store. */
export function requireNote(action: ReviewAction, recommendation: AiRecommendation | null, note: unknown): string {
  const cleaned = cleanNote(note);
  if (noteRequired(action, recommendation) && cleaned.length === 0) throw new Error(NOTE_REQUIRED_MESSAGE);
  return cleaned;
}

export const ACTION_LABEL: Record<ReviewAction, string> = {
  approved: "Approved",
  "approved-awaiting-wallet": "Approved, waiting for a wallet",
  "recorded-on-chain": "Recorded on-chain",
  rejected: "Turned down",
  revoked: "Revoked",
};

export interface ReviewLogEntry {
  id: number;
  kycRequestId: string | null;
  reviewerEmail: string;
  action: ReviewAction;
  aiRecommendation: AiRecommendation | null;
  aiReasons: string[];
  aiAgrees: boolean | null;
  note: string;
  rejectionReason: string;
  createdAt: string;
}

export interface AgreementSummary {
  /** Decisions on the documents that had advice to go by. */
  compared: number;
  agreed: number;
  overruled: number;
}

export function agreementSummary(entries: ReviewLogEntry[]): AgreementSummary {
  const compared = entries.filter((e) => e.aiAgrees !== null);
  const agreed = compared.filter((e) => e.aiAgrees === true).length;
  return { compared: compared.length, agreed, overruled: compared.length - agreed };
}

/**
 * The statuses a check may be in for each action (week 2 audit, K-2). A
 * decision on the documents is made on a check under review, once. Recording
 * on-chain follows an approval; a revoke takes an approval off the record,
 * including the earlier approval a turned-down renewal still stands on.
 */
export const DECIDABLE_FROM: Record<ReviewAction, string[]> = {
  approved: ["pending"],
  "approved-awaiting-wallet": ["pending"],
  rejected: ["pending"],
  "recorded-on-chain": ["approved"],
  revoked: ["approved", "rejected"],
};

export const ALREADY_DECIDED_MESSAGE =
  "This check has already been decided. Refresh the list; it can be decided again once the applicant resubmits.";

export const CHANGED_MESSAGE =
  "This check changed while you were deciding it. Open the case again and review what is on file now.";
