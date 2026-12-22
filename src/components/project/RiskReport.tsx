"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Check, Copy, ExternalLink, FileText, ShieldQuestion } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { EXPLORER_BASE, EXPLORER_EXPLAINER } from "@/lib/network";
import {
  anchorUrl,
  findingSource,
  bandCopy,
  inputLabel,
  isStale,
  orderedFactors,
  reportBytesUrl,
  shortHash,
  type RiskReportsResponse,
} from "@/lib/risk/view";

/**
 * The project's risk report, shown before the stake step (Sprint 2, item 2.1).
 *
 * The page reads the vault's latest stored report: a band and score, the
 * findings, when it was written, and its hash with the anchor transaction on
 * Stellar Expert, so a backer can check it is the report BLKFNDR published.
 * The card sits in the Overview tab; a one-line summary sits above the stake
 * button and links to it. Both read through one request per vault.
 */

type State =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; data: RiskReportsResponse };

// One read per vault per page view, shared by the card and the summary line.
const inFlight = new Map<string, Promise<RiskReportsResponse>>();

function readReports(vault: string): Promise<RiskReportsResponse> {
  let pending = inFlight.get(vault);
  if (!pending) {
    pending = fetch(`/api/risk-reports?vault=${encodeURIComponent(vault)}`)
      .then((res) => {
        if (!res.ok) throw new Error(`risk-reports answered ${res.status}`);
        return res.json() as Promise<RiskReportsResponse>;
      })
      .catch((error) => {
        // A failed read is retried on the next mount, not cached.
        inFlight.delete(vault);
        throw error;
      });
    inFlight.set(vault, pending);
  }
  return pending;
}

export function useRiskReport(vault: string | null | undefined): State {
  const [state, setState] = useState<State>({ status: "loading" });
  useEffect(() => {
    if (!vault) return;
    let active = true;
    setState({ status: "loading" });
    readReports(vault).then(
      (data) => active && setState({ status: "ready", data }),
      () => active && setState({ status: "error" }),
    );
    return () => {
      active = false;
    };
  }, [vault]);
  return state;
}

/** The id the summary line links to. */
export const RISK_REPORT_ANCHOR = "risk-report";

const TONE_CLASS = {
  low: "border-green-300 bg-green-50 text-green-800 dark:border-green-800/50 dark:bg-green-950/30 dark:text-green-300",
  medium:
    "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-300",
  high: "border-red-300 bg-red-50 text-red-800 dark:border-red-800/50 dark:bg-red-950/30 dark:text-red-300",
} as const;

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function CopyHash({ hash }: { hash: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-7 gap-1.5 px-2 font-mono text-xs"
      onClick={() => {
        navigator.clipboard?.writeText(hash).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      aria-label={copied ? "Report hash copied" : `Copy the report hash ${hash}`}
    >
      {shortHash(hash)}
      {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
    </Button>
  );
}

/** The full report, for the Overview tab. */
export function RiskReportCard({ vault }: { vault: string | null | undefined }) {
  const state = useRiskReport(vault);
  if (!vault) return null;

  return (
    <section id={RISK_REPORT_ANCHOR} aria-labelledby="risk-report-title" className="scroll-mt-24 border-t pt-4">
      <h2 id="risk-report-title" className="mb-2 font-semibold">
        Risk report
      </h2>
      <RiskReportBody state={state} />
    </section>
  );
}

function RiskReportBody({ state }: { state: State }) {
  if (state.status === "loading") {
    return (
      <div role="status" aria-live="polite" className="space-y-2">
        <div className="h-6 w-40 animate-pulse rounded bg-muted" />
        <div className="h-4 w-3/4 animate-pulse rounded bg-muted" />
        <span className="sr-only">Reading the risk report…</span>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        We couldn&apos;t read this project&apos;s risk report. Refresh the page to try again.
      </p>
    );
  }

  const latest = state.data.reports[0];
  if (!latest) {
    return (
      <p className="flex items-start gap-2 text-sm text-muted-foreground">
        <ShieldQuestion className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        Not assessed yet. BLKFNDR writes a risk report for every listed vault from its listing, the
        builder&apos;s record and the vault&apos;s terms; this one has not been written yet.
      </p>
    );
  }

  const copy = bandCopy(latest.band);
  const factors = orderedFactors(latest.report.factors);
  const stale = isStale(latest, state.data.listingHash);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {copy && (
          <Badge variant="outline" className={cn("text-sm", TONE_CLASS[copy.tone])}>
            {copy.label}
          </Badge>
        )}
        <span className="text-sm text-muted-foreground">
          Score {latest.score} of 100 · higher is riskier
        </span>
      </div>
      {copy && <p className="text-sm">{copy.sentence}</p>}

      {stale && (
        <p role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-300">
          The listing has changed since this report was written. A new report is on its way.
        </p>
      )}

      {factors.length > 0 && (
        <ul className="space-y-2" aria-label="Findings">
          {factors.map((f) => (
            <li key={`${f.input}/${f.code}/${f.detail}`} className="flex gap-2 text-sm">
              {f.effect === "raises" ? (
                <ArrowUp className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" aria-label="Raises the risk" />
              ) : (
                <ArrowDown className="mt-0.5 h-4 w-4 shrink-0 text-green-600 dark:text-green-400" aria-label="Lowers the risk" />
              )}
              <span>
                {f.detail} <span className="text-muted-foreground">({findingSource(f.input, f.code)})</span>
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="space-y-1.5 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
        <p>
          Written {formatDate(latest.generatedAt)} from the listing, the builder&apos;s record and the vault&apos;s
          terms. It is an automated assessment, not advice.
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="flex items-center gap-1">
            Report hash <CopyHash hash={latest.hash} />
          </span>
          <a
            href={reportBytesUrl(latest.hash)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground"
          >
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            Full report
          </a>
          {latest.anchor ? (
            <a
              href={anchorUrl(EXPLORER_BASE, latest.anchor)}
              target="_blank"
              rel="noopener noreferrer"
              title={EXPLORER_EXPLAINER}
              className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Anchored on Stellar, check on Stellar Expert
            </a>
          ) : (
            <span>Not anchored on Stellar yet</span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * One line above the stake button: the band, and a link to the full report.
 * Says nothing while loading or on error; the card in Overview says why.
 */
export function RiskSummaryLine({
  vault,
  onOpenReport,
}: {
  vault: string | null | undefined;
  onOpenReport: () => void;
}) {
  const state = useRiskReport(vault);
  if (!vault || state.status !== "ready") return null;
  const latest = state.data.reports[0];
  const copy = latest ? bandCopy(latest.band) : null;

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
      {copy ? (
        <Badge variant="outline" className={cn(TONE_CLASS[copy.tone])}>
          {copy.label}
        </Badge>
      ) : (
        <span>Risk not assessed yet.</span>
      )}
      <button
        type="button"
        onClick={onOpenReport}
        className="underline underline-offset-2 hover:text-foreground"
      >
        {copy ? "Read the risk report" : "About risk reports"}
      </button>
    </div>
  );
}
