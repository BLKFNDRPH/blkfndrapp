"use client";

import { Bot } from "lucide-react";
import { Badge } from "../ui/badge";
import { cn } from "@/lib/utils";
import type { PrecheckResult } from "@/lib/kyc/precheck";
import {
  CHECK_LABEL,
  FIELD_LABEL,
  MATCH_LABEL,
  REASON_TEXT,
  RECOMMENDATION_TEXT,
  STATUS_LABEL,
} from "@/lib/kyc/precheck-view";

/**
 * The AI pre-check's advice on an opened case (Sprint 2, item 2.2). Advice
 * only: the reviewer decides, and nothing here changes the case. A decision
 * against it needs the reviewer's note, kept in the review log (item 3.1).
 */

const STATUS_CLASS = {
  pass: "border-green-300 text-green-800 dark:border-green-800/50 dark:text-green-300",
  attention: "border-amber-300 text-amber-900 dark:border-amber-800/50 dark:text-amber-300",
  unable: "border-border text-muted-foreground",
} as const;

export function PrecheckSummary({
  precheck,
  changed = false,
}: {
  precheck: (PrecheckResult & { createdAt: string }) | null | undefined;
  /** The newest pre-check on file is of documents or details the check no longer holds. */
  changed?: boolean;
}) {
  return (
    <section aria-labelledby="precheck-title" className="space-y-3 px-6 py-5 md:px-8 border-t border-border/60">
      <h3 id="precheck-title" className="flex items-center gap-2 text-sm font-semibold">
        <Bot className="h-4 w-4" aria-hidden="true" />
        AI pre-check
        <span className="font-normal text-muted-foreground">· advice only, you decide</span>
      </h3>

      {!precheck && changed ? (
        <p role="status" className="rounded-md border border-amber-300 p-3 text-sm text-amber-900 dark:border-amber-800/50 dark:text-amber-300">
          The documents or details changed after the last pre-check ran, so its advice no longer applies. A
          resubmission gets a new one within a minute or two: close and reopen the case. If none appears, the
          change was made without resubmitting, so check this one with extra care.
        </p>
      ) : !precheck ? (
        <p className="text-sm text-muted-foreground">
          No pre-check for this submission. It runs on Testnet when a check is filed, and takes a minute or two.
        </p>
      ) : (
        <>
          <p className="text-sm">{RECOMMENDATION_TEXT[precheck.recommendation]}</p>
          <ul className="grid gap-3 sm:grid-cols-2">
            {(Object.keys(CHECK_LABEL) as (keyof PrecheckResult["checks"])[]).map((key) => {
              const check = precheck.checks[key];
              return (
                <li key={key} className="space-y-1.5 rounded-md border border-border/60 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{CHECK_LABEL[key]}</span>
                    <Badge variant="outline" className={cn("text-xs", STATUS_CLASS[check.status])}>
                      {STATUS_LABEL[check.status]}
                    </Badge>
                  </div>
                  {key === "consistency" && precheck.checks.consistency.status !== "unable" && (
                    <p className="text-xs text-muted-foreground">
                      {(Object.keys(FIELD_LABEL) as (keyof typeof FIELD_LABEL)[])
                        .map((f) => `${FIELD_LABEL[f]} ${MATCH_LABEL[precheck.checks.consistency.fields[f]]}`)
                        .join(" · ")}
                    </p>
                  )}
                  {check.reasons.length > 0 && (
                    <ul className="space-y-1 text-xs text-muted-foreground">
                      {check.reasons.map((r) => (
                        <li key={r}>{REASON_TEXT[r]}</li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted-foreground">
            Ran {new Date(precheck.createdAt).toLocaleString()}
            {precheck.model ? ` with ${precheck.model}` : ", no model answered"}.
          </p>
        </>
      )}
    </section>
  );
}
