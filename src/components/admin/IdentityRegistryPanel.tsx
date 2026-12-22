"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { Client as IdentityClient } from "@/packages/blkfndr_identity/src";
import {
  getKycRequests,
  getKycSubmission,
  updateKycRequestStatus,
  attestKycAction,
  revokeKycAction,
  getMyManagedAttestorAction,
} from "@/app/actions";
import {
  Shield,
  RefreshCw,
  Loader2,
  CheckCircle,
  XCircle,
  UserCheck,
  FileCode,
  Copy,
  RotateCw,
  ZoomIn,
  ZoomOut,
  AlertTriangle
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "../ui/dialog";
import { cn } from "@/lib/utils";
import { namesDiffer } from "@/lib/kyc/rules";
import { NETWORK_PASSPHRASE, SOROBAN_RPC_URL } from "@/lib/network";
import { formatDay, renewalState } from "@/lib/kyc/renewal";
import { RecordCheckDialog, type RecordTarget } from "./RecordCheckDialog";
import { CaseDocument } from "./CaseDocument";
import { PrecheckSummary } from "./PrecheckSummary";
import { CaseHistory, KycReviewLog } from "./KycReviewLog";
import { REVIEW_NOTE_MAX, noteRequired } from "@/lib/kyc/review-log";
import type { PrecheckResult } from "@/lib/kyc/precheck";

const IDENTITY_ID = process.env.NEXT_PUBLIC_BLKFNDR_IDENTITY_CONTRACT_ID || "";

/**
 * A row in the review queue.
 *
 * Carries no identity data: listSubmissionsForReview selects around those
 * columns deliberately, so the queue can be listed without exposing anyone's
 * documents. Reviewing a case fetches them separately, one record at a time.
 */
interface QueueRow {
  id: string;
  user_id: string;
  /** Null when the applicant submitted before having a wallet. */
  stellar_address: string | null;
  document_type: string;
  document_expires_on: string | null;
  /** When the approval on the record runs out; set while one stands, even beside a renewal. */
  verified_until: string | null;
  status: "pending" | "approved" | "rejected";
  rejection_reason: string;
  created_at: string;
}

/** What opening a case adds. The only read of the identity columns anywhere.
 *  A decision deletes the document and, once the hash is final, the details,
 *  so on a decided case these are null. */
interface CaseDetail {
  full_name: string;
  /** The applicant's display name on the site, to compare with the document's. */
  account_name: string | null;
  email: string | null;
  id_number: string | null;
  date_of_birth: string | null;
  residential_address: string | null;
  document_expires_on: string | null;
  details_hash: string;
  /** Path in the private bucket; its extension says whether it is a PDF. */
  document_path?: string | null;
  /** Short-lived signed URL into the private bucket, minted server-side. */
  documentUrl: string | null;
  /** The selfie filed with the ID, signed the same way; null if none or decided. */
  selfieUrl?: string | null;
  /** The AI pre-check's advice (item 2.2), or null when none ran. */
  precheck?: (PrecheckResult & { createdAt: string }) | null;
  precheckChanged?: boolean;
  /** The check's version as read, sent back with a decision so a resubmission since is not decided unseen. */
  updated_at?: string;
  /** When it was read, so a reopened case whose signed URL has expired is read again. */
  fetchedAt: number;
}

/** Signed URLs last five minutes (getSubmissionForReview); re-read a little before. */
const CASE_FRESH_MS = 4 * 60 * 1000;

export function IdentityRegistryPanel() {
  const { toast } = useToast();

  const [loading, setLoading] = useState(false);
  const [kycRequests, setKycRequests] = useState<QueueRow[]>([]);
  // Whether the queue has been read. "No pending requests" is a claim about
  // the queue, so it shows only after a read succeeded, never after one failed.
  const [queueState, setQueueState] = useState<"loading" | "ready" | "failed">("loading");
  const [queueError, setQueueError] = useState<string | null>(null);

  // The managed attestor key the platform holds for this reviewer, and whether
  // the registry has appointed it. A KYC attestor approves through this key,
  // signed server-side — they never connect a wallet. Null means they have no
  // managed key, so attestation is offered to no one until an owner grants one.
  const [managedWallet, setManagedWallet] = useState<string | null>(null);
  const [managedAppointed, setManagedAppointed] = useState(false);

  // Case Review State. Details are fetched per case and cached by submission id,
  // so reopening a case does not re-read the identity columns.
  const [openCase, setOpenCase] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, CaseDetail>>({});
  const [loadingCase, setLoadingCase] = useState<string | null>(null);

  // Lightbox State
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [lightboxRotation, setLightboxRotation] = useState<number>(0);
  const [lightboxZoom, setLightboxZoom] = useState<number>(1);

  // Rejection State
  const [rejectionTarget, setRejectionTarget] = useState<string | null>(null);
  const [selectedRejectionReason, setSelectedRejectionReason] = useState<string>("Blurry/Low Quality");
  const [customReason, setCustomReason] = useState<string>("");

  // The reviewer's note for the review log, per case. Required when the
  // decision goes against the AI pre-check's advice; the server insists too.
  const [notes, setNotes] = useState<Record<string, string>>({});
  const noteFor = (id: string) => notes[id] ?? "";
  const adviceFor = (id: string) => details[id]?.precheck?.recommendation ?? null;

  const handleCopy = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    toast({
      title: "Copied to clipboard",
      description: `${label} has been copied to your clipboard.`,
    });
  };

  // A reviewer can attest once the platform holds a key for them and the
  // registry has appointed it. Both are true only for an appointed KYC attestor;
  // the server signs on their behalf, so no wallet is involved here.
  const canAttest = Boolean(managedWallet && managedAppointed);

  // Rejecting and opening a case only touch the database, which requireAdmin()
  // already gates server-side, so neither is held to the attestor roster — a
  // reviewer can always look at a case and turn away an obviously bad one.

  const fetchKycRequests = useCallback(async () => {
    const fail = (message: string) => {
      setQueueState("failed");
      setQueueError(message);
      toast({ title: "Failed to load KYC requests", description: message, variant: "destructive" });
    };
    setQueueState((s) => (s === "failed" ? "loading" : s));
    try {
      const res = await getKycRequests();
      if (res.success && res.requests) {
        setKycRequests(res.requests as QueueRow[]);
        setQueueState("ready");
        setQueueError(null);
      } else {
        fail((res as { error?: string }).error || "Unknown server error");
      }
    } catch (err: any) {
      console.error("Failed to fetch KYC requests:", err);
      fail(err?.message || String(err));
    }
  }, [toast]);

  // A tab opened before a deploy calls server actions the new build no longer
  // has, and every read fails until the page is reloaded.
  const staleTab = Boolean(queueError && /Server Action .* was not found on the server/i.test(queueError));

  useEffect(() => {
    fetchKycRequests();
  }, [fetchKycRequests]);

  // Load the reviewer's managed key and check whether the registry has appointed
  // it. The appointment read is a plain simulation — no signer — so it works for
  // anyone; only the key's existence gates whether attestation is offered.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { managedWallet: mine } = await getMyManagedAttestorAction();
      if (cancelled) return;
      setManagedWallet(mine);
      if (!mine || !IDENTITY_ID) {
        setManagedAppointed(false);
        return;
      }
      try {
        const client = new IdentityClient({
          contractId: IDENTITY_ID,
          rpcUrl: SOROBAN_RPC_URL,
          networkPassphrase: NETWORK_PASSPHRASE,
        });
        const sim = await client.is_attestor({ account: mine });
        if (!cancelled) setManagedAppointed(Boolean(sim.result));
      } catch {
        if (!cancelled) setManagedAppointed(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** Drop what was read of a case, so the next opening reads it again. */
  const forgetCase = (id: string) => {
    setDetails((prev) => {
      const rest = { ...prev };
      delete rest[id];
      return rest;
    });
    setOpenCase((open) => (open === id ? null : open));
  };

  /**
   * Open one case, pulling its identity data and a signed document URL.
   *
   * Deliberately per case rather than folded into the queue fetch: this is the
   * only call that reads the identity columns, and it should happen when a
   * reviewer opens a submission, not every time the list renders.
   */
  const openReview = useCallback(
    async (submissionId: string) => {
      if (openCase === submissionId) {
        setOpenCase(null);
        return;
      }
      setOpenCase(submissionId);
      // Reopened within the signed URL's life: nothing to re-read.
      const cached = details[submissionId];
      if (cached && Date.now() - cached.fetchedAt < CASE_FRESH_MS) return;

      setLoadingCase(submissionId);
      try {
        const res = await getKycSubmission(submissionId);
        if (res.success && res.request) {
          setDetails((prev) => ({
            ...prev,
            [submissionId]: { ...(res.request as Omit<CaseDetail, "fetchedAt">), fetchedAt: Date.now() },
          }));
        } else {
          toast({
            title: "Could not open submission",
            description: (res as { error?: string }).error || "Unknown server error",
            variant: "destructive",
          });
          setOpenCase(null);
        }
      } catch (err) {
        toast({
          title: "Could not open submission",
          description: err instanceof Error ? err.message : String(err),
          variant: "destructive",
        });
        setOpenCase(null);
      } finally {
        setLoadingCase(null);
      }
    },
    [openCase, details, toast],
  );

  // The reviewer approves; the server signs the attestation with the managed key
  // it holds for them. No wallet here — the whole point of the managed key. The
  // details hash the attestation commits to is read server-side from the
  // submission, so the reviewer does not thread it through the browser.
  // A submission with no wallet yet is approved on its documents alone; the
  // same call records it on-chain once the applicant attaches one, from the
  // approved list below.
  const handleApproveRequest = async (req: QueueRow) => {
    setLoading(true);
    try {
      const res = await attestKycAction(req.id, noteFor(req.id), details[req.id]?.updated_at);
      // Whatever happened, what was read is out of date now: read it again next time.
      forgetCase(req.id);
      if (res.success) {
        toast(
          res.address
            ? {
                title: "Attested and Approved",
                description: `KYC approved for ${res.address.slice(0, 6)}… on-chain.`,
              }
            : {
                title: "Documents approved",
                description:
                  "The applicant has no wallet yet and has been told to attach one within 30 days, or the approval ends. Record it on-chain from Approved Creators once they do.",
              },
        );
        fetchKycRequests();
      } else {
        toast({
          title: "Attestation Failed",
          description: res.error,
          variant: "destructive",
        });
      }
    } finally {
      setLoading(false);
    }
  };

  const handleRejectRequest = async (submissionId: string, reason: string) => {
    setLoading(true);
    try {
      const res = await updateKycRequestStatus(submissionId, "rejected", reason, noteFor(submissionId), details[submissionId]?.updated_at);
      forgetCase(submissionId);
      if (!res.success) throw new Error(res.error);
      toast({
        title: "Request Rejected",
        description: `The submission has been rejected. Reason: ${reason}`,
      });
      setRejectionTarget(null);
      setSelectedRejectionReason("Blurry/Low Quality");
      setCustomReason("");
      fetchKycRequests();
    } catch (err: any) {
      toast({
        title: "Rejection Failed",
        description: err.message || String(err),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const handleRevokeRequest = async (req: QueueRow) => {
    setLoading(true);
    try {
      const res = await revokeKycAction(req.id);
      if (res.success) {
        toast({
          title: "Attestation Revoked",
          description: res.address
            ? `KYC revoked for ${res.address.slice(0, 6)}… on-chain.`
            : "The approval is withdrawn. Nothing was on-chain yet.",
        });
        fetchKycRequests();
      } else {
        toast({
          title: "Revocation Failed",
          description: res.error,
          variant: "destructive",
        });
      }
    } finally {
      setLoading(false);
    }
  };

  const pendingList = kycRequests.filter((r) => r.status === "pending");
  // Approved checks, and turned-down renewals whose earlier approval still
  // stands on the record: that one may need revoking once it lapses.
  const approvedList = kycRequests.filter(
    (r) => r.status === "approved" || (r.status === "rejected" && r.verified_until !== null),
  );

  // The check whose record is open, or null.
  const [recordTarget, setRecordTarget] = useState<RecordTarget | null>(null);

  const [showApproved, setShowApproved] = useState(false);

  // Whether each approved wallet is on the public record. An approval given
  // before the applicant had a wallet is recorded only once they attach one and
  // a reviewer presses Record; this is how the list knows which those are.
  const [onRecord, setOnRecord] = useState<Record<string, boolean | null>>({});
  const approvedAddresses = approvedList
    .map((r) => r.stellar_address)
    .filter((a): a is string => Boolean(a))
    .join(",");
  useEffect(() => {
    if (!approvedAddresses || !IDENTITY_ID) return;
    let cancelled = false;
    const client = new IdentityClient({
      contractId: IDENTITY_ID,
      rpcUrl: SOROBAN_RPC_URL,
      networkPassphrase: NETWORK_PASSPHRASE,
    });
    Promise.all(
      approvedAddresses.split(",").map(async (address) => {
        try {
          const sim = await client.is_kyc_approved({ address });
          return [address, Boolean(sim.result)] as const;
        } catch {
          return [address, null] as const;
        }
      }),
    ).then((entries) => {
      if (!cancelled) setOnRecord(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, [approvedAddresses]);

  return (
    <div className="space-y-8">
      {/* ─── Primary Section: Pending KYC Requests ─── */}
      <Card className="border bg-card/60 backdrop-blur-sm overflow-hidden">
        <CardHeader className="border-b bg-muted/20 p-6">
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <CardTitle className="text-xl font-bold flex items-center gap-2">
                <Shield className="h-5 w-5 text-amber-500" /> Pending KYC Requests
              </CardTitle>
              <CardDescription className="text-sm">
                Review identity documents and verify creators on-chain.
              </CardDescription>
            </div>
            <div className="flex items-center gap-3">
              {!canAttest && (
                <Badge
                  variant="secondary"
                  className="text-[10px] uppercase tracking-wider font-semibold"
                  title={
                    managedWallet
                      ? "Your attestor key is not appointed yet. An owner appoints it under Admins → KYC Attestors."
                      : "You are not a KYC attestor. An owner grants attest access under Admins → KYC Attestors. You can still review and reject."
                  }
                >
                  {managedWallet ? "Key Not Appointed" : "Not an Attestor"}
                </Badge>
              )}
              <Button
                variant="outline"
                size="icon"
                className="h-9 w-9"
                onClick={fetchKycRequests}
                disabled={loading}
              >
                <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} />
              </Button>
            </div>
          </div>
        </CardHeader>

        <div className="flex-1 overflow-y-auto max-h-[75vh] p-6 md:p-8 space-y-6">
          {queueState === "failed" ? (
            <div role="alert" className="flex flex-col items-center justify-center py-24 text-center">
              <AlertTriangle className="h-12 w-12 text-destructive/70 mb-3" />
              <h3 className="text-base font-semibold text-foreground">
                Couldn&apos;t load the KYC requests
              </h3>
              <p className="text-sm text-muted-foreground max-w-md mt-1.5">
                {staleTab
                  ? "This page is from an earlier version of the app. Reload it to load the requests."
                  : "The queue could not be read, so whether anything is pending is unknown."}
              </p>
              {!staleTab && queueError && (
                <p className="text-xs text-muted-foreground max-w-md mt-2 break-words">{queueError}</p>
              )}
              <Button
                variant="outline"
                size="sm"
                className="mt-4"
                onClick={() => (staleTab ? window.location.reload() : fetchKycRequests())}
              >
                <RefreshCw className="mr-2 h-4 w-4" />
                {staleTab ? "Reload page" : "Try again"}
              </Button>
            </div>
          ) : queueState === "loading" && pendingList.length === 0 ? (
            <div role="status" className="flex items-center justify-center gap-2 py-24 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading requests…
            </div>
          ) : pendingList.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-24 text-center">
              <FileCode className="h-12 w-12 text-muted-foreground/50 mb-3" />
              <h3 className="text-base font-semibold text-foreground">No Pending Requests</h3>
              <p className="text-sm text-muted-foreground max-w-sm mt-1.5">
                All creator attestation submissions have been processed. New requests will appear here.
              </p>
            </div>
          ) : (
            pendingList.map((req) => {
              const detail = details[req.id];
              const isOpen = openCase === req.id;
              const isLoadingCase = loadingCase === req.id;
              const expiresOn = detail?.document_expires_on;
              const isExpired = !!expiresOn && new Date(expiresOn) < new Date();
              return (
              <div
                key={req.id}
                className="border border-border/80 bg-background/50 rounded-2xl overflow-hidden shadow-sm hover:shadow-md transition-shadow"
              >
                {/* Split-Pane: Data + Image (stack image above data on mobile) */}
                <div className="flex flex-col-reverse md:flex-row">
                  {/* Left Data Column */}
                  <div className="flex-1 p-6 md:p-8 space-y-6">
                    {/* Wallet Address Header */}
                    <div className="space-y-1.5">
                      {req.stellar_address ? (
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-sm font-bold text-foreground break-all select-all">
                            {req.stellar_address}
                          </span>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleCopy(req.stellar_address!, "Wallet address")}
                            className="h-6 w-6 hover:bg-muted text-muted-foreground rounded-md shrink-0"
                            title="Copy Wallet Address"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          <span className="font-semibold text-foreground">No wallet attached yet.</span>{" "}
                          Approving accepts the documents; there is nothing to record on-chain until the
                          applicant attaches a wallet, and you are notified when they do.
                        </p>
                      )}
                    </div>

                    {/* 2×2 Data Grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-10 gap-y-6">
                      {/* Top Row: Name and Email */}
                      <div className="space-y-1">
                        <span className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wider block">
                          Full Name
                        </span>
                        <p className="text-lg font-bold text-foreground leading-snug">
                          {detail?.full_name || (isOpen ? "—" : "Open the case to view")}
                        </p>
                        {detail?.account_name && (
                          namesDiffer(detail.full_name, detail.account_name) ? (
                            <p className="flex items-start gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              <span>
                                Differs from the name on the account: <span className="font-semibold">{detail.account_name}</span>.
                                Check the document is theirs.
                              </span>
                            </p>
                          ) : (
                            <p className="text-xs text-muted-foreground">Account name: {detail.account_name}</p>
                          )
                        )}
                      </div>
                      <div className="space-y-1">
                        <span className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wider block">
                          Email Address
                        </span>
                        <p className="text-base font-semibold text-foreground">
                          {detail?.email || (isOpen ? "—" : "Open the case to view")}
                        </p>
                      </div>

                      {/* Bottom Row: ID Type and Submission ID */}
                      <div className="space-y-1">
                        <span className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wider block">
                          ID Document Type
                        </span>
                        <p className="text-base font-semibold text-foreground capitalize">
                          {req.document_type?.replace("_", " ") || "N/A"}
                        </p>
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wider block">
                            Submission ID
                          </span>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleCopy(req.id, "Submission ID")}
                            className="h-4 w-4 hover:bg-muted text-muted-foreground rounded-md shrink-0"
                            title="Copy Submission ID"
                          >
                            <Copy className="h-2.5 w-2.5" />
                          </Button>
                        </div>
                        <p className="text-sm font-mono font-semibold text-foreground select-all break-all">
                          {req.id}
                        </p>
                      </div>
                    </div>

                    {/* Compliance Details Section */}
                    {detail && (detail.id_number || detail.date_of_birth || expiresOn || detail.residential_address) && (
                      <div className="border-t border-border/40 pt-5 space-y-4">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Compliance Data</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-10 gap-y-4">
                          {detail.id_number && (
                            <div className="space-y-1">
                              <span className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wider block">
                                ID Number
                              </span>
                              <p className="text-sm font-semibold font-mono text-foreground select-all">{detail.id_number}</p>
                            </div>
                          )}
                          {detail.date_of_birth && (
                            <div className="space-y-1">
                              <span className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wider block">
                                Date of Birth
                              </span>
                              <p className="text-sm font-semibold text-foreground">
                                {new Date(detail.date_of_birth).toLocaleDateString()}
                              </p>
                            </div>
                          )}
                          {expiresOn && (
                            <div className="space-y-1">
                              <span className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wider block">
                                ID Expiry Date
                              </span>
                              <div className="flex items-center gap-2">
                                <p className={cn(
                                  "text-sm font-semibold",
                                  isExpired ? "text-rose-500 font-bold" : "text-foreground"
                                )}>
                                  {new Date(expiresOn).toLocaleDateString()}
                                </p>
                                {isExpired && (
                                  <Badge variant="destructive" className="text-[9px] font-bold uppercase tracking-wider py-0.5 px-1.5 shrink-0 bg-rose-500/10 text-rose-500 border border-rose-500/20">
                                    Expired
                                  </Badge>
                                )}
                              </div>
                            </div>
                          )}
                          {detail.residential_address && (
                            <div className="space-y-1 sm:col-span-2">
                              <span className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wider block">
                                Residential Address
                              </span>
                              <p className="text-sm font-semibold text-foreground leading-relaxed whitespace-pre-wrap select-all">
                                {detail.residential_address}
                              </p>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Details Hash */}
                    {detail?.details_hash && (
                      <div className="space-y-1.5 border-t border-border/40 pt-4">
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] uppercase font-semibold text-muted-foreground tracking-wider">
                            Details Hash
                          </span>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleCopy(detail.details_hash, "Details hash")}
                            className="h-5 w-5 hover:bg-muted text-muted-foreground rounded-md"
                            title="Copy Details Hash"
                          >
                            <Copy className="h-3 w-3" />
                          </Button>
                        </div>
                        <span className="font-mono text-[11px] text-foreground/80 select-all break-all block py-2 px-3 bg-muted/40 rounded-lg border border-border/40">
                          {detail.details_hash}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Right Visual Column — Document Image */}
                  <div className="md:w-[260px] lg:w-[300px] shrink-0 flex flex-col items-center justify-center p-6 md:p-8 bg-muted/10 md:border-l border-b md:border-b-0 border-border/60">
                    {/* The document lives in a private bucket, not IPFS. The URL
                        is signed server-side and expires in five minutes, so it
                        arrives only with an opened case. It is shown from an
                        in-memory copy the browser doesn't cache, dropped when
                        the case closes (CaseDocument). */}
                    {isOpen && detail?.documentUrl ? (
                      <CaseDocument
                        signedUrl={detail.documentUrl}
                        isPdf={/\.pdf$/i.test(detail.document_path ?? "")}
                        onInspect={(objectUrl) => {
                          setLightboxRotation(0);
                          setLightboxZoom(1);
                          setLightboxImage(objectUrl);
                        }}
                      />
                    ) : (
                      <div className="w-full aspect-[4/3] flex flex-col items-center justify-center gap-2 bg-muted/30 border-2 border-dashed border-border/50 rounded-xl">
                        {isLoadingCase ? (
                          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                        ) : (
                          <span className="text-xs text-muted-foreground italic px-4 text-center">
                            {isOpen ? "No document uploaded" : "Open the case to load the document"}
                          </span>
                        )}
                      </div>
                    )}
                    {/* The selfie filed with the ID, shown the same way. */}
                    {isOpen && detail?.selfieUrl && (
                      <div className="mt-4 w-full space-y-1">
                        <p className="text-xs font-medium text-muted-foreground">Selfie</p>
                        <CaseDocument
                          signedUrl={detail.selfieUrl}
                          isPdf={false}
                          onInspect={(objectUrl) => {
                            setLightboxRotation(0);
                            setLightboxZoom(1);
                            setLightboxImage(objectUrl);
                          }}
                        />
                      </div>
                    )}
                  </div>
                </div>

                {isOpen && detail && <PrecheckSummary precheck={detail.precheck} changed={detail.precheckChanged} />}

                {/* The reviewer's note for the review log (item 3.1). */}
                {isOpen && detail && (() => {
                  const needed = noteRequired("approved", adviceFor(req.id));
                  return (
                    <div className="space-y-1.5 border-t border-border/60 px-6 py-5 md:px-8">
                      <label htmlFor={`note-${req.id}`} className="text-sm font-medium">
                        Note for the review log
                        <span className="ml-1 font-normal text-muted-foreground">
                          {needed
                            ? "· required to approve, because the AI marked this check for attention"
                            : adviceFor(req.id) === "looks-fine"
                              ? "· optional; required to turn it down, because the AI found nothing wrong"
                              : "· optional"}
                        </span>
                      </label>
                      <textarea
                        id={`note-${req.id}`}
                        value={noteFor(req.id)}
                        maxLength={REVIEW_NOTE_MAX}
                        onChange={(e) => setNotes((prev) => ({ ...prev, [req.id]: e.target.value }))}
                        placeholder="Why you decided as you did. Reviewers and owners read this; don't type ID numbers, names or dates."
                        className="w-full min-h-[64px] resize-y rounded-lg border border-border bg-background p-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                      />
                    </div>
                  );
                })()}

                {isOpen && <CaseHistory kycRequestId={req.id} />}

                {/* Footer Action Bar */}
                <div className="flex items-center justify-between gap-4 px-6 md:px-8 py-5 bg-muted/15 border-t border-border/60 flex-wrap">
                  <div className="flex items-center gap-3 flex-wrap">
                    <Badge variant="secondary" className="text-[10px] uppercase tracking-widest font-semibold text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20">
                      Awaiting Review
                    </Badge>
                    {/* An earlier approval stands for this wallet: approving
                        replaces its record with this document's. */}
                    {req.verified_until && (
                      <Badge variant="secondary" className="text-[10px] uppercase tracking-widest font-semibold">
                        Renewal · verified until {formatDay(req.verified_until)}
                      </Badge>
                    )}
                    <span className="text-xs text-muted-foreground font-medium">
                      Submitted: {req.created_at ? new Date(req.created_at).toLocaleString() : "Unknown"}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    {isExpired && (
                      <Badge variant="destructive" className="animate-pulse bg-rose-600 hover:bg-rose-600 border border-rose-500 text-white font-bold tracking-wider text-[10px] uppercase h-11 px-4 flex items-center gap-1.5">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        Expired Document
                      </Badge>
                    )}
                    <Button
                      variant="outline"
                      onClick={() => openReview(req.id)}
                      disabled={loading || isLoadingCase}
                      className="h-11 px-6 text-sm font-semibold"
                    >
                      {isLoadingCase && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      {isOpen ? "Close case" : "Open case"}
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => {
                        setSelectedRejectionReason("Blurry/Low Quality");
                        setCustomReason("");
                        setRejectionTarget(req.id);
                      }}
                      disabled={loading}
                      className="h-11 px-6 text-sm font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50 border-rose-200/50 dark:border-rose-500/20 dark:hover:bg-rose-500/10"
                    >
                      <XCircle className="mr-2 h-4 w-4" />
                      Reject
                    </Button>
                    <Button
                      onClick={() => handleApproveRequest(req)}
                      disabled={
                        loading ||
                        !canAttest ||
                        !detail ||
                        (noteRequired("approved", adviceFor(req.id)) && !noteFor(req.id).trim())
                      }
                      title={
                        !canAttest
                          ? managedWallet
                            ? "Your attestor key is not appointed yet. An owner appoints it under Admins → KYC Attestors."
                            : "You are not a KYC attestor. Ask an owner to add you under Admins → KYC Attestors."
                          : !detail
                            ? "Open the case first to review it before approving."
                            : noteRequired("approved", adviceFor(req.id)) && !noteFor(req.id).trim()
                              ? "The AI marked this check for attention. Write a note on why you approve it first."
                              : undefined
                      }
                      className="h-11 px-8 bg-accent hover:bg-accent/90 text-white text-sm font-semibold shadow-sm"
                    >
                      {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      <CheckCircle className="mr-2 h-4 w-4" />
                      {req.stellar_address ? "Approve & Attest" : "Approve documents"}
                    </Button>
                  </div>
                </div>
              </div>
              );
            })
          )}
        </div>
      </Card>

      {/* ─── Secondary Section: Approved Creators (Collapsible) ─── */}
      <Card className="border bg-card/60 backdrop-blur-sm overflow-hidden">
        <CardHeader
          className="py-4 px-6 cursor-pointer select-none hover:bg-muted/10 transition-colors"
          onClick={() => setShowApproved(!showApproved)}
        >
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <UserCheck className="h-4 w-4 text-primary" />
                Approved Creators
                <Badge variant="secondary" className="ml-1 text-[10px] font-bold">
                  {approvedList.length}
                </Badge>
              </CardTitle>
              <CardDescription className="text-xs">
                Active addresses approved to launch project vaults.
              </CardDescription>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground"
              onClick={(e) => { e.stopPropagation(); setShowApproved(!showApproved); }}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className={cn("transition-transform duration-200", showApproved ? "rotate-180" : "")}
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </Button>
          </div>
        </CardHeader>

        {showApproved && (
          <CardContent className="p-0 border-t">
            {approvedList.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-12">
                No approved creators found.
              </p>
            ) : (
              <div className="divide-y">
                {approvedList.map((req) => (
                  <div
                    key={req.id}
                    className="px-6 py-4 flex items-center justify-between gap-4 hover:bg-muted/5 transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      {/* Names are not in the queue payload, and an approved
                          creator is identified on-chain by address anyway. */}
                      {req.stellar_address ? (
                        <p className="text-sm font-semibold text-foreground font-mono truncate" title={req.stellar_address}>
                          {req.stellar_address}
                        </p>
                      ) : (
                        <p className="text-sm font-semibold text-muted-foreground">
                          Waiting for the applicant to attach a wallet
                        </p>
                      )}
                      <p className="text-xs text-muted-foreground truncate mt-0.5 capitalize">
                        {req.document_type?.replace("_", " ")}
                        {req.created_at ? ` · ${new Date(req.created_at).toLocaleDateString()}` : ""}
                        {req.stellar_address && onRecord[req.stellar_address] === false && (
                          <span className="normal-case font-semibold text-amber-600 dark:text-amber-400">
                            {" "}· Not on-chain yet
                          </span>
                        )}
                        {req.status === "rejected" && (
                          <span className="normal-case font-semibold text-muted-foreground"> · Renewal not accepted</span>
                        )}
                        {req.verified_until && renewalState(req.verified_until) === "lapsed" ? (
                          <span className="normal-case font-semibold text-rose-600 dark:text-rose-400">
                            {" "}· ID expired {formatDay(req.verified_until)}. Revoke unless renewed
                          </span>
                        ) : req.verified_until && renewalState(req.verified_until) === "due" ? (
                          <span className="normal-case font-semibold text-amber-600 dark:text-amber-400">
                            {" "}· ID expires {formatDay(req.verified_until)}
                          </span>
                        ) : null}
                      </p>
                    </div>
                    {req.stellar_address && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setRecordTarget({
                            id: req.id,
                            wallet: req.stellar_address!,
                            status: req.status,
                            verifiedUntil: req.verified_until,
                          })
                        }
                        className="h-9 px-4 text-xs font-semibold shrink-0"
                      >
                        See details
                      </Button>
                    )}
                    {/* Approved and not lapsed: a turned-down renewal's hash is the
                        document that was refused, and a lapsed one's ID has expired. */}
                    {req.status === "approved" &&
                      renewalState(req.verified_until) !== "lapsed" &&
                      req.stellar_address &&
                      onRecord[req.stellar_address] === false && (
                      <Button
                        size="sm"
                        onClick={() => handleApproveRequest(req)}
                        disabled={loading || !canAttest}
                        title={!canAttest ? "Recording needs an appointed managed attestor key." : undefined}
                        className="h-9 px-4 text-xs font-semibold shrink-0"
                      >
                        Record on-chain
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleRevokeRequest(req)}
                      disabled={loading || !canAttest}
                      title={!canAttest ? "Revoking needs an appointed managed attestor key." : undefined}
                      className="h-9 px-4 text-rose-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10 border border-rose-200/30 text-xs font-semibold shrink-0"
                    >
                      Revoke
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        )}
      </Card>

      {/* ─── Review log (item 3.1) ─── */}
      <KycReviewLog />

      <RecordCheckDialog target={recordTarget} onClose={() => setRecordTarget(null)} />

      {/* Lightbox Dialog */}
      <Dialog open={!!lightboxImage} onOpenChange={(open) => { if (!open) setLightboxImage(null); }}>
        <DialogContent className="max-w-4xl w-full h-[90vh] flex flex-col p-4 bg-background/95 backdrop-blur-md border border-border/80 rounded-2xl shadow-2xl">
          <DialogHeader className="flex flex-row items-center justify-between border-b pb-2 select-none">
            <div>
              <DialogTitle className="text-lg font-bold">Document Viewer</DialogTitle>
              <DialogDescription className="text-xs">
                Inspect document proof with zoom and rotation controls.
              </DialogDescription>
            </div>
          </DialogHeader>
          <div className="flex-1 overflow-hidden relative flex items-center justify-center bg-zinc-950/80 rounded-lg my-2 border border-border/40">
            <div
              className="transition-all duration-200 ease-out flex items-center justify-center"
              style={{
                transform: `rotate(${lightboxRotation}deg) scale(${lightboxZoom})`,
              }}
            >
              {/* The in-memory copy from CaseDocument. Not next/image: its
                  optimizer would fetch and cache the ID server-side. */}
              {lightboxImage && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={lightboxImage}
                  alt="Enlarged Document"
                  className="max-h-[60vh] max-w-full object-contain shadow-lg"
                />
              )}
            </div>
          </div>
          <DialogFooter className="flex items-center justify-between border-t pt-3 gap-4 sm:justify-between select-none">
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setLightboxZoom(prev => Math.max(0.5, prev - 0.25))}
                className="h-9 px-3 flex items-center gap-1"
              >
                <ZoomOut className="h-4 w-4" /> Zoom Out
              </Button>
              <span className="text-xs font-medium font-mono min-w-[3rem] text-center">
                {Math.round(lightboxZoom * 100)}%
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setLightboxZoom(prev => Math.min(3.0, prev + 0.25))}
                className="h-9 px-3 flex items-center gap-1"
              >
                <ZoomIn className="h-4 w-4" /> Zoom In
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setLightboxRotation(prev => (prev + 90) % 360)}
                className="h-9 px-3 flex items-center gap-1"
              >
                <RotateCw className="h-4 w-4" /> Rotate
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setLightboxImage(null);
                }}
                className="h-9 px-4"
              >
                Close
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rejection Reasons Dialog */}
      <Dialog open={!!rejectionTarget} onOpenChange={(open) => { if (!open) setRejectionTarget(null); }}>
        <DialogContent className="max-w-md w-full bg-background/95 backdrop-blur-md border border-border/80 rounded-2xl shadow-2xl p-6">
          <DialogHeader className="space-y-1.5">
            <DialogTitle className="text-lg font-bold flex items-center gap-2 text-rose-500">
              <XCircle className="h-5 w-5" /> Reject KYC Request
            </DialogTitle>
            <DialogDescription className="text-xs">
              Select a reason for rejecting this verification request. This reason will be displayed to the user.
            </DialogDescription>
          </DialogHeader>
          
          <div className="py-4 space-y-3">
            {[
              "Blurry/Low Quality",
              "Document Expired",
              "Name Mismatch",
              "Invalid Document Type",
              "Other"
            ].map((reason) => (
              <label
                key={reason}
                className={cn(
                  "flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-all hover:bg-muted/40",
                  selectedRejectionReason === reason
                    ? "border-primary bg-primary/5 font-medium text-foreground"
                    : "border-border/60 text-muted-foreground"
                )}
              >
                <input
                  type="radio"
                  name="rejectionReason"
                  value={reason}
                  checked={selectedRejectionReason === reason}
                  onChange={() => {
                    setSelectedRejectionReason(reason);
                  }}
                  className="h-4 w-4 text-primary focus:ring-primary border-gray-300"
                />
                <span className="text-xs">{reason}</span>
              </label>
            ))}

            {selectedRejectionReason === "Other" && (
              <div className="space-y-1.5 pt-1 animate-in fade-in-50 duration-200">
                <label className="text-[10px] uppercase font-bold tracking-wider text-muted-foreground">
                  Custom Reason Details
                </label>
                <textarea
                  placeholder="Type specific rejection details here..."
                  value={customReason}
                  onChange={(e) => setCustomReason(e.target.value)}
                  className="w-full min-h-[80px] p-2.5 text-xs rounded-lg border border-border focus:ring-1 focus:ring-primary focus:outline-none bg-background resize-none"
                />
              </div>
            )}

            {/* The reviewer's note for the review log, never shown to the
                applicant. Shared with the note box on the open case. */}
            {rejectionTarget && (
              <div className="space-y-1.5 border-t pt-3">
                <label htmlFor="reject-note" className="text-[10px] uppercase font-bold tracking-wider text-muted-foreground">
                  Note for the review log{" "}
                  {noteRequired("rejected", adviceFor(rejectionTarget))
                    ? "(required: the AI found nothing wrong)"
                    : "(optional, not shown to the applicant)"}
                </label>
                <textarea
                  id="reject-note"
                  value={noteFor(rejectionTarget)}
                  maxLength={REVIEW_NOTE_MAX}
                  onChange={(e) => setNotes((prev) => ({ ...prev, [rejectionTarget]: e.target.value }))}
                  placeholder="Why you are turning it down. Don't type ID numbers, names or dates."
                  className="w-full min-h-[64px] p-2.5 text-xs rounded-lg border border-border focus:ring-1 focus:ring-primary focus:outline-none bg-background resize-none"
                />
              </div>
            )}
          </div>

          <DialogFooter className="flex gap-2 sm:justify-end">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setRejectionTarget(null);
                setSelectedRejectionReason("Blurry/Low Quality");
                setCustomReason("");
              }}
              disabled={loading}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                if (rejectionTarget) {
                  const finalReason = selectedRejectionReason === "Other" ? customReason.trim() : selectedRejectionReason;
                  handleRejectRequest(rejectionTarget, finalReason || "Other");
                }
              }}
              disabled={
                loading ||
                (selectedRejectionReason === "Other" && !customReason.trim()) ||
                (!!rejectionTarget && noteRequired("rejected", adviceFor(rejectionTarget)) && !noteFor(rejectionTarget).trim())
              }
              className="text-xs"
            >
              {loading && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Confirm Rejection
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
