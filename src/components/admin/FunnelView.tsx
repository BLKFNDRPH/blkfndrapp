"use client";

import { useCallback, useEffect, useState } from "react";
import { Filter, Loader2, RefreshCw, CircleAlert } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Button } from "../ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { cn } from "@/lib/utils";
import { getCampaignFunnelAction } from "@/actions/moderation";
import {
  STEP_LABEL,
  type BaselineMeasure,
  type CampaignFunnel,
  type FunnelSegment,
  type StepKey,
} from "@/lib/campaign/funnel";

/**
 * Sprint 2 item 2.6: how far the accounts made since the campaign baseline got
 * along the /campaign steps, and the platform against the baseline itself.
 * Counts only; no person is named here.
 */

const MEASURE_LABEL: Record<BaselineMeasure, string> = {
  accounts: "Accounts",
  linkedWallets: "Accounts with a linked wallet",
  kycApproved: "KYC-approved accounts",
  distinctStakers: "Distinct staker wallets",
  builderVaults: "Builder vaults",
  referredSignups: "Referred sign-ups",
};

/** What the share under each step is measured against. */
const PREVIOUS_LABEL: Partial<Record<StepKey, string>> = {
  "wallet-linked": "of accounts",
  "usdc-claimed": "of linked wallets",
  staked: "of linked wallets",
};

const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);

const sinceText = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }) + " UTC";

export function FunnelView() {
  const [funnel, setFunnel] = useState<CampaignFunnel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [segmentKey, setSegmentKey] = useState<"all" | "referred">("all");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getCampaignFunnelAction();
      if (res.success) setFunnel(res.funnel);
      else setError(res.error);
    } catch {
      setError("Could not read the campaign funnel.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const segment = funnel ? funnel[segmentKey] : null;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div className="space-y-1.5">
            <CardTitle className="flex items-center gap-2">
              <Filter className="h-5 w-5" aria-hidden="true" />
              Campaign funnel
            </CardTitle>
            <CardDescription>
              Accounts made since the campaign baseline
              {funnel ? ` (${sinceText(funnel.since)})` : ""}, and how far each got along the
              steps on /campaign. Each step counts the accounts that did it: staking does not
              need the practice USDC, so the last two are both measured against linked wallets.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <div role="group" aria-label="Which accounts" className="inline-flex rounded-lg border p-0.5">
              {(["all", "referred"] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={segmentKey === key}
                  onClick={() => setSegmentKey(key)}
                  className={cn(
                    "rounded-md px-3 py-1 text-sm font-medium transition-colors",
                    segmentKey === key
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {key === "all" ? "All" : "Referred"}
                </button>
              ))}
            </div>
            <Button variant="outline" size="sm" onClick={load} disabled={loading} aria-label="Refresh">
              <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} aria-hidden="true" />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {loading && !funnel ? (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Counting…
            </div>
          ) : error ? (
            <p role="alert" className="flex items-center gap-2 py-4 text-sm text-destructive">
              <CircleAlert className="h-4 w-4" aria-hidden="true" />
              {error}
            </p>
          ) : segment && funnel ? (
            <FunnelSteps segment={segment} referred={segmentKey === "referred"} funnel={funnel} />
          ) : null}
        </CardContent>
      </Card>

      {funnel && (
        <Card>
          <CardHeader>
            <CardTitle>Against the baseline</CardTitle>
            <CardDescription>
              The platform as a whole, all time, against the figures recorded before the campaign
              opened. Same measures as the baseline table in docs/sprint-2/progress.md.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Measure</TableHead>
                  <TableHead className="text-right">Baseline</TableHead>
                  <TableHead className="text-right">Now</TableHead>
                  <TableHead className="text-right">Change</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {funnel.baseline.map((row) => (
                  <TableRow key={row.key}>
                    <TableCell>{MEASURE_LABEL[row.key]}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.baseline}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.now}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {row.change > 0 ? `+${row.change}` : row.change}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function FunnelSteps({
  segment,
  referred,
  funnel,
}: {
  segment: FunnelSegment;
  referred: boolean;
  funnel: CampaignFunnel;
}) {
  const signups = segment.steps[0]?.count ?? 0;

  if (signups === 0) {
    return (
      <p className="py-4 text-sm text-muted-foreground">
        {referred
          ? "No referred account has been made since the baseline yet."
          : "No account has been made since the baseline yet."}
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <ol className="space-y-3">
        {segment.steps.map((step) => {
          const width = signups > 0 ? (step.count / signups) * 100 : 0;
          const against = PREVIOUS_LABEL[step.key];
          const detail = `${STEP_LABEL[step.key]}: ${step.count} of ${signups} accounts (${pct(step.ofSignups)})${
            against ? `, ${pct(step.ofPrevious)} ${against}` : ""
          }`;
          return (
            <li key={step.key} className="group" title={detail}>
              <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
                <span className="font-medium">{STEP_LABEL[step.key]}</span>
                <span className="tabular-nums">
                  <span className="font-semibold">{step.count}</span>
                  {against && (
                    <span className="ml-2 text-xs text-muted-foreground">
                      {pct(step.ofPrevious)} {against}
                    </span>
                  )}
                </span>
              </div>
              <div className="h-3 w-full rounded bg-muted" aria-hidden="true">
                <div
                  className="h-3 rounded bg-primary transition-[width,opacity] group-hover:opacity-80"
                  style={{ width: `${Math.max(width, step.count > 0 ? 1 : 0)}%` }}
                />
              </div>
            </li>
          );
        })}
      </ol>

      <div className="space-y-1 border-t pt-3 text-xs text-muted-foreground">
        {segment.stakedWithoutClaim > 0 && (
          <p>
            {segment.stakedWithoutClaim} of the stakers above never claimed practice USDC.
          </p>
        )}
        {!referred && (
          <p>
            {funnel.newStakerWallets} wallet{funnel.newStakerWallets === 1 ? "" : "s"} staked for the
            first time since the baseline
            {funnel.newStakerWalletsWithoutAccount > 0
              ? `, ${funnel.newStakerWalletsWithoutAccount} of them not linked to any account`
              : ""}
            .
          </p>
        )}
      </div>
    </div>
  );
}
