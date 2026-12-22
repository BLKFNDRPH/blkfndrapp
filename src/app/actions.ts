"use server";

import { after } from "next/server";
import {
  improveListingQuality,
  type ImproveListingQualityInput,
  type ImproveListingQualityOutput,
} from "@/ai/flows/improve-listing-quality";
import { requireCaller, requireAdmin, requireWalletOwnerOrAdmin, authFailure } from "@/lib/auth/guards";
import { setMilestoneProof, getProjectByVault } from "@/lib/data/projects";
import { notify, notifyAdmins } from "@/lib/data/notifications";
import { getSecret } from "@/lib/secrets";
import {
  submitOwnKyc,
  attachOwnKycWallet,
  getOwnSubmission,
  listSubmissionsForReview,
  getSubmissionForReview,
  decideSubmission,
  attestSubmission,
  revokeSubmissionAttestation,
  myManagedAttestor,
  KycDetailsError,
} from "@/lib/data/kyc";
import type { KycRulesField } from "@/lib/kyc/rules";
import { ALREADY_DECIDED_MESSAGE, CHANGED_MESSAGE, NOTE_REQUIRED_MESSAGE } from "@/lib/kyc/review-log";

const REVIEWER_MESSAGES = [NOTE_REQUIRED_MESSAGE, ALREADY_DECIDED_MESSAGE, CHANGED_MESSAGE];
import { listReviewLog } from "@/lib/data/kyc-review-log";
import { readVaultState } from "@/lib/vault-state";

// Every export here is a public HTTP endpoint. Each one guards itself, and the
// database confines what it can reach even if one forgets.

export async function runImproveListingQuality(
  input: ImproveListingQualityInput,
): Promise<ImproveListingQualityOutput | null> {
  // A model call costs GPU time — signed-in callers only.
  try {
    await requireCaller();
  } catch {
    return null;
  }

  try {
    return await improveListingQuality(input);
  } catch (error) {
    console.error("AI analysis failed:", error);
    return null;
  }
}

// ── KYC ────────────────────────────────────────────────────────────────────

type ActionResult<T = unknown> =
  | ({ success: true } & (T extends unknown ? T : never))
  | { success: false; error: string };

export async function submitKycRequest(
  input: unknown,
): Promise<
  | { success: true }
  | { success: false; error: string; fields?: Partial<Record<KycRulesField, string>> }
> {
  try {
    await submitOwnKyc(input);
    // The AI pre-check (item 2.2), advice for the reviewer, after the answer:
    // the applicant is not kept waiting on a model.
    const { precheckEnabled, runKycPrecheck } = await import("@/lib/data/kyc-precheck");
    if (precheckEnabled()) {
      const { userId } = await requireCaller();
      after(() => runKycPrecheck(userId).then(() => undefined));
    }
    return { success: true as const };
  } catch (error) {
    if (error instanceof KycDetailsError) {
      return { success: false, error: error.message, fields: error.fields };
    }
    return (
      authFailure(error) ?? {
        success: false,
        error: error instanceof Error ? error.message : "Could not submit.",
      }
    );
  }
}

/**
 * "Remind me on a computer", from a phone, where wallets don't work yet: a note
 * in the caller's own notifications that links back to the wallet setup, so it
 * is waiting in the bell when they sign in on a computer. There is no mailer,
 * so this is the honest version of "email me the link".
 *
 * Only ever to the caller, and only to a path on this site: a link that starts
 * with one slash and carries no scheme or host.
 */
export async function remindMeToSetUpWallet(
  path: string,
): Promise<{ success: true; emailedTo: string | null } | { success: false; error: string }> {
  try {
    const caller = await requireCaller();
    const url =
      typeof path === "string" && /^\/(?!\/)[A-Za-z0-9/_?=&.%-]*$/.test(path) ? path : "/profile?tab=wallet";
    // Emailed too, when email is set up: they asked for it, so it isn't behind
    // a switch. The notification emails cron sends it within the minute.
    await notify({
      userId: caller.userId,
      title: "Set up your wallet on a computer",
      caption: "Open BLKFNDR on a computer and follow this link to finish setting up your wallet.",
      url,
      email: "account",
    });
    const emailedTo = caller.email && (await getSecret("resend_api_key")) ? caller.email : null;
    return { success: true as const, emailedTo };
  } catch (error) {
    return authFailure(error) ?? { success: false, error: "Couldn't save the reminder. Try again." };
  }
}

/** Attach the caller's linked wallet to their own identity check, filed without one. */
export async function attachMyKycWallet(): Promise<
  { success: true; address: string; status: "pending" | "approved" | "rejected" } | { success: false; error: string }
> {
  try {
    const { address, status } = await attachOwnKycWallet();
    return { success: true as const, address, status };
  } catch (error) {
    return (
      authFailure(error) ?? {
        success: false,
        error: error instanceof Error ? error.message : "Could not attach your wallet.",
      }
    );
  }
}

export async function getMyKycStatus(): Promise<ActionResult<{ request: Awaited<ReturnType<typeof getOwnSubmission>> }>> {
  try {
    return { success: true, request: await getOwnSubmission() };
  } catch (error) {
    return authFailure(error) ?? { success: false, error: "Could not read status." };
  }
}

export async function getKycRequests(
  status?: "pending" | "approved" | "rejected",
): Promise<ActionResult<{ requests: Awaited<ReturnType<typeof listSubmissionsForReview>> }>> {
  try {
    return { success: true, requests: await listSubmissionsForReview(status) };
  } catch (error) {
    return authFailure(error) ?? { success: false, error: "Could not list submissions." };
  }
}

export async function getKycSubmission(submissionId: string) {
  try {
    return { success: true, request: await getSubmissionForReview(submissionId) };
  } catch (error) {
    return authFailure(error) ?? { success: false, error: "Could not read submission." };
  }
}

export async function updateKycRequestStatus(
  submissionId: string,
  status: "approved" | "rejected",
  rejectionReason?: string,
  /** The reviewer's note, required when the decision goes against the AI pre-check. */
  note?: string,
  /** updated_at of the check as the reviewer's screen read it. */
  seen?: string,
): Promise<{ success: true } | { success: false; error: string }> {
  try {
    await decideSubmission(submissionId, status, rejectionReason, { review: { note, seen } });
    return { success: true as const };
  } catch (error) {
    // Said in the reviewer's words; anything else stays a plain failure.
    if (error instanceof Error && REVIEWER_MESSAGES.includes(error.message)) return { success: false, error: error.message };
    return authFailure(error) ?? { success: false, error: "Could not record decision." };
  }
}

/**
 * Approve and attest a submission with the reviewer's managed key — the
 * walletless path. The server signs the on-chain attestation; the reviewer never
 * connects Varial. Returns the address attested so the panel can refresh, or
 * null when the applicant has no wallet yet and only the documents were approved.
 */
export async function attestKycAction(
  submissionId: string,
  note?: string,
  seen?: string,
): Promise<{ success: true; address: string | null } | { success: false; error: string }> {
  try {
    const { address } = await attestSubmission(submissionId, note, seen);
    return { success: true as const, address };
  } catch (error) {
    return (
      authFailure(error) ?? {
        success: false,
        error: error instanceof Error ? error.message : "Could not attest submission.",
      }
    );
  }
}

/** Revoke a submission's attestation with the reviewer's managed key. */
export async function revokeKycAction(
  submissionId: string,
): Promise<{ success: true; address: string | null } | { success: false; error: string }> {
  try {
    const { address } = await revokeSubmissionAttestation(submissionId);
    return { success: true as const, address };
  } catch (error) {
    return (
      authFailure(error) ?? {
        success: false,
        error: error instanceof Error ? error.message : "Could not revoke attestation.",
      }
    );
  }
}

/** The managed attestor wallet the platform holds for the caller, or null. Lets
 *  the review queue offer walletless attestation only to those who have one. */
export async function getMyManagedAttestorAction(): Promise<{ managedWallet: string | null }> {
  try {
    return { managedWallet: await myManagedAttestor() };
  } catch {
    return { managedWallet: null };
  }
}

// ── Indexer ────────────────────────────────────────────────────────────────

/**
 * Admin-only. The scheduled path is POST /api/indexer with INDEXER_SECRET;
 * this exists for manual reconciliation from the console.
 */
export async function triggerIndexerSync() {
  try {
    await requireAdmin();
    const { runIndexer } = await import("@/lib/event-indexer");
    const result = await runIndexer();
    // As in the scheduled route: changed listings get a fresh risk report.
    const { changedListings, rerunRiskForChangedListings } = await import("@/lib/risk/rerun");
    const changed = changedListings(result);
    if (changed.length > 0) after(() => rerunRiskForChangedListings(changed));
    return { success: true, result };
  } catch (error) {
    return authFailure(error) ?? { success: false, error: "Indexer run failed." };
  }
}

// ── Milestones ─────────────────────────────────────────────────────────────

const MILESTONE_NOT_FOUND =
  "We couldn't find this milestone in the project's records. Refresh the project and try again.";

export async function submitMilestoneProof(
  vaultAddress: string,
  milestoneId: number,
  proof: string,
) {
  try {
    // Public endpoint: the arguments are whatever the request carried.
    if (typeof vaultAddress !== "string" || typeof proof !== "string" || !Number.isInteger(milestoneId)) {
      return { success: false, error: "That proof request was malformed." };
    }

    // The vault itself, not the indexer's copy of it, which can lag: it names
    // the builder, and it is the current answer to whether this milestone can
    // still take proof. A failed read and a missing vault look the same here.
    const vault = await readVaultState(vaultAddress);
    if (!vault) {
      return { success: false, error: "We couldn't read this project's vault from the network. Try again in a moment." };
    }

    // Only the project's builder may submit delivery evidence for it.
    await requireWalletOwnerOrAdmin(vault.creator);

    // Proof is accepted exactly when the project dialog offers it: while the
    // vault is paying out milestones, for a milestone that has neither been
    // paid out nor failed. Past that point the proof is the record of what
    // stakeholders voted on, so it stays as it was.
    const milestone = vault.milestones.find((m) => m.id === milestoneId);
    if (!milestone) return { success: false, error: MILESTONE_NOT_FOUND };
    if (milestone.released) {
      return { success: false, error: "This milestone has been paid out, so its proof can no longer be changed." };
    }
    if (milestone.failed) {
      return { success: false, error: "This milestone has failed, so its proof can no longer be changed." };
    }
    // A failed milestone marks only itself; the vault closing ends the rest.
    if (vault.status !== "funded" && vault.status !== "active") {
      return {
        success: false,
        error:
          vault.status === "raising" || vault.status === "pending"
            ? "Proof can be added once this project reaches its goal."
            : "This project's vault has closed, so its proof can no longer be changed.",
      };
    }

    const ok = await setMilestoneProof(vaultAddress, milestoneId, proof);
    if (!ok) return { success: false, error: MILESTONE_NOT_FOUND };

    const project = await getProjectByVault(vaultAddress);
    const title = project?.title ?? vaultAddress;

    await notifyAdmins(
      "New milestone proof submitted",
      `Delivery proof for milestone #${milestoneId} of "${title}" is awaiting stakeholder review.`,
    );

    return { success: true as const };
  } catch (error) {
    return (
      authFailure(error) ?? {
        success: false,
        error: error instanceof Error ? error.message : "Could not submit proof.",
      }
    );
  }
}

// `notify` is intentionally NOT re-exported as an action. It is a no-auth
// service-role insert, so exposing it would let anyone send any user an
// arbitrary notification (in-app phishing). It must stay internal to the
// server-only data layer.

/**
 * The KYC review log (item 3.1), newest first: every check's, or one check's
 * history. KYC reviewers and owners.
 */
export async function getKycReviewLogAction(query?: { before?: number; kycRequestId?: string }) {
  try {
    return { success: true as const, ...(await listReviewLog(query ?? {})) };
  } catch (error) {
    return authFailure(error) ?? { success: false as const, error: "Could not read the review log." };
  }
}
