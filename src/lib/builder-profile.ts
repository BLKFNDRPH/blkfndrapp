import type { BuilderOutcome, BuilderRecord, ClosedVault } from "@/lib/builder-record";

/**
 * What the public builder profile says (Sprint 2, item 3.5), worked out from
 * the builder record. The reads are in src/lib/data/builder-profile.ts.
 *
 * Self-contained so node --test can load it.
 */

export const BUILDERS_PATH = "/builders";

/** "/builders/G…", the public profile of the wallet that opened a vault. */
export function builderHref(address: string): string {
  return `${BUILDERS_PATH}/${encodeURIComponent(address)}`;
}

/** A Stellar account or contract id, which must never be shown as a name. */
const LOOKS_LIKE_ADDRESS = /^[GC][A-Z2-7]{55}$/;

/** The builder's name from their listings, or null when none carries one. */
export function builderName(listings: readonly { creatorName?: string | null }[]): string | null {
  for (const { creatorName } of listings) {
    const name = creatorName?.trim();
    if (name && !LOOKS_LIKE_ADDRESS.test(name)) return name;
  }
  return null;
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/**
 * attested: on the identity registry now, and the ID behind it still runs.
 * none: not on the registry, or the ID has expired. unknown: it could not be
 * read, which is never shown as "not verified".
 */
export type IdentityStatus = "attested" | "none" | "unknown";

/** `lapsed` is null when the expiry could not be read. */
export function identityStatus(onRegistry: boolean | null, lapsed: boolean | null): IdentityStatus {
  if (onRegistry === null) return "unknown";
  if (!onRegistry) return "none";
  if (lapsed === null) return "unknown";
  return lapsed ? "none" : "attested";
}

const OUTCOME_COPY: Record<BuilderOutcome, { label: string; sentence: string }> = {
  completed: { label: "Completed", sentence: "Every stage was approved and paid." },
  "failed-with-forfeiture": {
    label: "Stopped early",
    sentence: "The project stopped after it was funded. The builder's deposit was shared among its stakeholders.",
  },
  "failed-to-fund": {
    label: "Goal not reached",
    sentence: "The deadline passed short of the goal. Stakes could be collected back.",
  },
};

export function outcomeCopy(outcome: BuilderOutcome) {
  return OUTCOME_COPY[outcome];
}

/** The four counts at the top of the record. */
export function recordCounts(record: BuilderRecord): { label: string; value: number }[] {
  const s = record.summary;
  return [
    { label: "Completed", value: s.completed },
    { label: "Stopped early", value: s.failedWithForfeiture },
    { label: "Goal not reached", value: s.failedToFund },
    { label: "Not closed yet", value: s.open },
  ];
}

/** Closed vaults, newest first: the record keeps them oldest first. */
export function closedNewestFirst(record: BuilderRecord): ClosedVault[] {
  return [...record.closed].reverse();
}
