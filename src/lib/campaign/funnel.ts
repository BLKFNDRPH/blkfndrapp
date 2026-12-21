/**
 * The campaign funnel (Sprint 2, item 2.6): how far the accounts made since the
 * campaign baseline got along the /campaign steps, and where the platform
 * stands against the baseline itself.
 *
 * Pure: the server reads the rows (src/lib/data/campaign-funnel.ts) and this
 * counts them, so the counting is tested without a database.
 *
 * The steps follow /campaign: create an account, link a wallet, claim practice
 * USDC, stake. Each step counts the accounts that did it, not only those that
 * did every step before it: someone with their own testnet USDC can stake
 * without claiming. Linking comes first for both of the others, because the
 * claim pays the linked wallet and a stake is matched to an account through
 * its linked wallet.
 */

/** The campaign baseline (plan item 1.5), read from live on 24 Nov 2026, 15:55 UTC. */
export const CAMPAIGN_BASELINE_AT = "2026-11-24T15:55:00Z";

export const CAMPAIGN_BASELINE = {
  accounts: 30,
  linkedWallets: 18,
  kycApproved: 16,
  distinctStakers: 15,
  builderVaults: 28,
  referredSignups: 0,
} as const;

export type BaselineMeasure = keyof typeof CAMPAIGN_BASELINE;

export interface FunnelAccount {
  id: string;
  createdAt: string;
  wallet: string | null;
}

export interface FunnelStake {
  wallet: string;
  /** When the stake's ledger closed (or was recorded, when that is unknown). */
  at: string;
}

export interface FunnelInput {
  /** Every account, not only the campaign's: the baseline measures need them all. */
  accounts: FunnelAccount[];
  referredIds: ReadonlySet<string>;
  /** Accounts with a paid practice-USDC claim. */
  claimedIds: ReadonlySet<string>;
  /** Accounts with an approved identity check. */
  kycApprovedIds: ReadonlySet<string>;
  /** Every indexed DEPOSIT/CONTRIB, all time. */
  stakes: FunnelStake[];
  builderVaults: number;
  /** Defaults to CAMPAIGN_BASELINE_AT. */
  since?: string;
}

export type StepKey = "signed-up" | "wallet-linked" | "usdc-claimed" | "staked";

export const STEP_LABEL: Record<StepKey, string> = {
  "signed-up": "Created an account",
  "wallet-linked": "Linked a wallet",
  "usdc-claimed": "Claimed practice USDC",
  staked: "Staked in a vault",
};

export interface FunnelStep {
  key: StepKey;
  count: number;
  /** Share of the accounts made in the window, 0–1; null when there are none. */
  ofSignups: number | null;
  /** Share of the step it follows from, 0–1; null for the first step or when that step is empty. */
  ofPrevious: number | null;
}

export interface FunnelSegment {
  steps: FunnelStep[];
  /** Stakers in this segment who never claimed practice USDC. */
  stakedWithoutClaim: number;
}

export interface BaselineRow {
  key: BaselineMeasure;
  baseline: number;
  now: number;
  change: number;
}

export interface CampaignFunnel {
  since: string;
  all: FunnelSegment;
  referred: FunnelSegment;
  /** Wallets whose first stake ever came in the window, account or not. */
  newStakerWallets: number;
  /** Of those, wallets no account has linked (wallet sign-in only, or never signed in). */
  newStakerWalletsWithoutAccount: number;
  baseline: BaselineRow[];
}

const share = (part: number, whole: number) => (whole > 0 ? part / whole : null);

function segment(
  accounts: FunnelAccount[],
  claimedIds: ReadonlySet<string>,
  walletsStakedInWindow: ReadonlySet<string>,
): FunnelSegment {
  const linked = accounts.filter((a) => a.wallet);
  const claimed = linked.filter((a) => claimedIds.has(a.id));
  const staked = linked.filter((a) => walletsStakedInWindow.has(a.wallet as string));

  const counts: Array<[StepKey, number, number | null]> = [
    ["signed-up", accounts.length, null],
    ["wallet-linked", linked.length, accounts.length],
    ["usdc-claimed", claimed.length, linked.length],
    // From linking, not from claiming: claiming is not required to stake.
    ["staked", staked.length, linked.length],
  ];

  return {
    steps: counts.map(([key, count, previous]) => ({
      key,
      count,
      ofSignups: share(count, accounts.length),
      ofPrevious: previous === null ? null : share(count, previous),
    })),
    stakedWithoutClaim: staked.filter((a) => !claimedIds.has(a.id)).length,
  };
}

export function buildCampaignFunnel(input: FunnelInput): CampaignFunnel {
  const since = input.since ?? CAMPAIGN_BASELINE_AT;
  const sinceMs = Date.parse(since);
  const inWindow = (iso: string) => Date.parse(iso) >= sinceMs;

  const cohort = input.accounts.filter((a) => inWindow(a.createdAt));
  const referred = cohort.filter((a) => input.referredIds.has(a.id));

  const firstStake = new Map<string, number>();
  const stakedInWindow = new Set<string>();
  for (const s of input.stakes) {
    const at = Date.parse(s.at);
    if (Number.isNaN(at)) continue;
    const prev = firstStake.get(s.wallet);
    if (prev === undefined || at < prev) firstStake.set(s.wallet, at);
    if (at >= sinceMs) stakedInWindow.add(s.wallet);
  }

  const linkedWallets = new Set(input.accounts.map((a) => a.wallet).filter((w): w is string => Boolean(w)));
  const newStakers = [...firstStake].filter(([, at]) => at >= sinceMs).map(([wallet]) => wallet);

  const now: Record<BaselineMeasure, number> = {
    accounts: input.accounts.length,
    linkedWallets: linkedWallets.size,
    kycApproved: input.kycApprovedIds.size,
    distinctStakers: firstStake.size,
    builderVaults: input.builderVaults,
    referredSignups: input.referredIds.size,
  };

  return {
    since,
    all: segment(cohort, input.claimedIds, stakedInWindow),
    referred: segment(referred, input.claimedIds, stakedInWindow),
    newStakerWallets: newStakers.length,
    newStakerWalletsWithoutAccount: newStakers.filter((w) => !linkedWallets.has(w)).length,
    baseline: (Object.keys(CAMPAIGN_BASELINE) as BaselineMeasure[]).map((key) => ({
      key,
      baseline: CAMPAIGN_BASELINE[key],
      now: now[key],
      change: now[key] - CAMPAIGN_BASELINE[key],
    })),
  };
}

const G_ADDRESS = /^G[A-Z2-7]{55}$/;

/**
 * The staker's wallet from a DEPOSIT/CONTRIB payload, [project id, wallet,
 * amount, total] as the vault emits it. Null for anything else, so a payload
 * of another shape is skipped rather than miscounted.
 */
export function stakerFromPayload(payload: unknown): string | null {
  if (!Array.isArray(payload)) return null;
  const wallet = payload[1];
  return typeof wallet === "string" && G_ADDRESS.test(wallet) ? wallet : null;
}
