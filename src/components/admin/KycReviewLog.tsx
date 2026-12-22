"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, History, Loader2, RefreshCw } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { cn } from "@/lib/utils";
import { getKycReviewLogAction } from "@/app/actions";
import { ACTION_LABEL, agreementSummary, type ReviewLogEntry } from "@/lib/kyc/review-log";
import { REASON_TEXT } from "@/lib/kyc/precheck-view";
import type { ReasonCode } from "@/lib/kyc/precheck";

/**
 * The KYC review log (Sprint 2, item 3.1): every decision on an identity
 * check, who made it, and how it compared with the AI pre-check's advice.
 * KYC reviewers and owners; the server checks the role on every read.
 */

const RECOMMENDATION_LABEL = {
  "looks-fine": "Looks fine",
  "needs-attention": "Needs attention",
  incomplete: "Incomplete",
} as const;

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

function AgreementBadge({ agrees }: { agrees: boolean | null }) {
  if (agrees === null) return null;
  return (
    <Badge
      variant="outline"
      className={cn(
        "text-xs",
        agrees
          ? "border-green-300 text-green-800 dark:border-green-800/50 dark:text-green-300"
          : "border-amber-300 text-amber-900 dark:border-amber-800/50 dark:text-amber-300",
      )}
    >
      {agrees ? "Went with the AI" : "Overruled the AI"}
    </Badge>
  );
}

export function ReviewLogEntryRow({ entry, showCase = true }: { entry: ReviewLogEntry; showCase?: boolean }) {
  return (
    <li className="space-y-1.5 px-6 py-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">{ACTION_LABEL[entry.action]}</span>
        <AgreementBadge agrees={entry.aiAgrees} />
        <span className="text-xs text-muted-foreground">
          {when(entry.createdAt)} · {entry.reviewerEmail || "a removed reviewer"}
          {showCase && (entry.kycRequestId ? ` · check ${entry.kycRequestId.slice(0, 8)}` : " · account deleted")}
        </span>
      </div>
      {entry.aiRecommendation && (
        <p className="text-xs text-muted-foreground">
          AI advice: {RECOMMENDATION_LABEL[entry.aiRecommendation]}
          {entry.aiReasons.length > 0 &&
            ` · ${entry.aiReasons.map((r) => REASON_TEXT[r as ReasonCode] ?? r).join("; ")}`}
        </p>
      )}
      {entry.rejectionReason && <p className="text-xs">Reason given to the applicant: {entry.rejectionReason}</p>}
      {entry.note && <p className="text-xs">Reviewer&apos;s note: {entry.note}</p>}
    </li>
  );
}

/** One check's history, on an opened case. */
export function CaseHistory({ kycRequestId }: { kycRequestId: string }) {
  const [entries, setEntries] = useState<ReviewLogEntry[] | null>(null);

  useEffect(() => {
    let live = true;
    getKycReviewLogAction({ kycRequestId }).then((res) => {
      if (live) setEntries(res.success ? res.entries : []);
    });
    return () => {
      live = false;
    };
  }, [kycRequestId]);

  if (!entries || entries.length === 0) return null;
  return (
    <section aria-labelledby={`history-${kycRequestId}`} className="border-t border-border/60">
      <h3 id={`history-${kycRequestId}`} className="flex items-center gap-2 px-6 pt-5 text-sm font-semibold md:px-8">
        <History className="h-4 w-4" aria-hidden="true" />
        Earlier decisions on this check
      </h3>
      <ul className="divide-y">
        {entries.map((e) => (
          <ReviewLogEntryRow key={e.id} entry={e} showCase={false} />
        ))}
      </ul>
    </section>
  );
}

export function KycReviewLog() {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<ReviewLogEntry[]>([]);
  const [more, setMore] = useState(false);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (before?: number) => {
    setState("loading");
    const res = await getKycReviewLogAction(before ? { before } : {});
    if (!res.success) {
      setError(res.error);
      setState("failed");
      return;
    }
    setEntries((prev) => (before ? [...prev, ...res.entries] : res.entries));
    setMore(res.more);
    setState("ready");
  }, []);

  useEffect(() => {
    if (open && state === "idle") load();
  }, [open, state, load]);

  const summary = agreementSummary(entries);

  return (
    <Card className="overflow-hidden">
      <CardHeader
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen(!open);
          }
        }}
        className="flex cursor-pointer flex-row items-center justify-between gap-3 space-y-0"
      >
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2 text-lg">
            <History className="h-5 w-5" aria-hidden="true" />
            Review log
          </CardTitle>
          <CardDescription>
            Every decision on an identity check, newest first, and how it compared with the AI
            pre-check. Applicants never see this.
          </CardDescription>
        </div>
        <ChevronDown className={cn("h-5 w-5 shrink-0 transition-transform", open && "rotate-180")} aria-hidden="true" />
      </CardHeader>

      {open && (
        <CardContent className="border-t p-0">
          {state === "failed" ? (
            <p role="alert" className="px-6 py-8 text-center text-sm text-destructive">
              {error}
            </p>
          ) : state !== "ready" && entries.length === 0 ? (
            <p className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Reading the log…
            </p>
          ) : entries.length === 0 ? (
            <p className="px-6 py-8 text-center text-sm text-muted-foreground">
              No decisions logged yet. The log starts with the first decision after it was switched on.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b px-6 py-3 text-xs text-muted-foreground">
                <span>
                  {summary.compared === 0
                    ? "None of these decisions had AI advice to compare with."
                    : `Of the ${summary.compared} decision${summary.compared === 1 ? "" : "s"} shown that had AI advice, ${summary.agreed} went with it and ${summary.overruled} overruled it.`}
                </span>
                <Button variant="ghost" size="sm" onClick={() => load()} disabled={state === "loading"} aria-label="Refresh the review log">
                  <RefreshCw className={cn("h-4 w-4", state === "loading" && "animate-spin")} aria-hidden="true" />
                </Button>
              </div>
              <ul className="divide-y">
                {entries.map((e) => (
                  <ReviewLogEntryRow key={e.id} entry={e} />
                ))}
              </ul>
              {more && (
                <div className="border-t px-6 py-3 text-center">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={state === "loading"}
                    onClick={() => load(entries[entries.length - 1]?.id)}
                  >
                    {state === "loading" && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                    Show older
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      )}
    </Card>
  );
}
