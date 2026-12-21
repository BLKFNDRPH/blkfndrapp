/**
 * How a stored risk report reads on the project page (Sprint 2, item 2.1).
 *
 * The page shows the vault's latest report before the stake step: the band in
 * plain words, the findings a backer should weigh, and where to check that the
 * report is the one anchored on the ledger. Everything here is a pure function
 * of the report as /api/risk-reports serves it, so node --test can load it.
 */

import type { RiskBand, RiskFactor, RiskInput } from "./report.ts";

/** One report as /api/risk-reports?vault= returns it. */
export interface RiskReportEntry {
  hash: string;
  vault: string;
  projectId: string;
  score: number;
  band: string;
  generatedAt: string;
  anchor: { contract: string; seq: number; tx: string; anchoredAt: string } | null;
  report: {
    inputs?: { listing?: string };
    factors?: RiskFactor[];
    engine?: { model?: string; rules?: number };
  };
}

/** The route's whole answer. */
export interface RiskReportsResponse {
  vault: string;
  /** canonicalHash of the listing as it reads now. */
  listingHash: string | null;
  reports: RiskReportEntry[];
}

export interface BandCopy {
  label: string;
  /** One sentence under the band. */
  sentence: string;
  tone: "low" | "medium" | "high";
}

const BAND_COPY: Record<RiskBand, BandCopy> = {
  low: {
    label: "Lower risk",
    sentence: "Few warning signs in the listing, the builder's record and the vault's terms.",
    tone: "low",
  },
  medium: {
    label: "Medium risk",
    sentence: "Some warning signs. Read the findings below before you stake.",
    tone: "medium",
  },
  high: {
    label: "Higher risk",
    sentence: "Several warning signs. Read the findings below and only stake what you can afford to lose.",
    tone: "high",
  },
};

export function bandCopy(band: string): BandCopy | null {
  return band === "low" || band === "medium" || band === "high" ? BAND_COPY[band] : null;
}

const INPUT_LABEL: Record<RiskInput, string> = {
  listing: "Listing",
  "builder-record": "Builder's record",
  "vault-terms": "Vault terms",
};

export function inputLabel(input: string): string {
  return (INPUT_LABEL as Record<string, string>)[input] ?? input;
}

/**
 * Findings in the order a backer should read them: what raises the risk
 * first, then what lowers it, each in the report's own (sorted) order.
 */
export function orderedFactors(factors: readonly RiskFactor[] | undefined): RiskFactor[] {
  const list = [...(factors ?? [])];
  return [
    ...list.filter((f) => f.effect === "raises"),
    ...list.filter((f) => f.effect !== "raises"),
  ];
}

/**
 * Whether the latest report was written from an older version of the
 * listing. A re-run is queued when the listing changes; until it lands, the
 * page says the report predates the current copy rather than pass it off as
 * current. Unknown either way is not "stale".
 */
export function isStale(entry: RiskReportEntry | undefined, listingHash: string | null): boolean {
  const written = entry?.report.inputs?.listing;
  return Boolean(entry && listingHash && written && written !== listingHash);
}

/** Where a backer checks the anchor: the transaction on Stellar Expert. */
export function anchorTxUrl(explorerBase: string, tx: string): string {
  return `${explorerBase}/tx/${encodeURIComponent(tx)}`;
}

/** Where a backer reads the report's exact bytes, whose SHA-256 is the hash. */
export function reportBytesUrl(hash: string): string {
  return `/api/risk-reports/${encodeURIComponent(hash)}`;
}

/** "a3f9c1…7be2": enough to compare by eye, short enough for a phone. */
export function shortHash(hash: string): string {
  return hash.length > 14 ? `${hash.slice(0, 6)}…${hash.slice(-4)}` : hash;
}
