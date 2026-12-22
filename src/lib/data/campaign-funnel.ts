import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { requirePlatformAdmin } from "@/lib/data/moderation";
import {
  buildCampaignFunnel,
  stakerFromPayload,
  type CampaignFunnel,
  type FunnelStake,
} from "@/lib/campaign/funnel";

/**
 * Reads the rows the campaign funnel counts. Platform administrators only.
 *
 * Service role, after the role check: the referral and claim tables, the
 * identity checks and contract_events are all closed to browser roles. Only
 * ids, wallet addresses and timestamps are read; no name, email or identity
 * detail leaves the database.
 *
 * Every read is paged, because a plain select stops at the API's 1,000 rows
 * and a funnel that quietly stops counting at 1,000 accounts looks fine.
 */

const PAGE = 1000;
/** Far past any campaign's size; reaching it means something is wrong, not slow. */
const MAX_PAGES = 200;

async function readAll<T>(
  what: string,
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let i = 0; i < MAX_PAGES; i++) {
    const { data, error } = await page(i * PAGE, (i + 1) * PAGE - 1);
    if (error) throw new Error(`Could not read ${what}: ${error.message}`);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
  throw new Error(`Could not read ${what}: more than ${MAX_PAGES * PAGE} rows.`);
}

export async function getCampaignFunnel(): Promise<CampaignFunnel> {
  await requirePlatformAdmin();
  const db = createAdminClient();

  const [accounts, referrals, claims, approved, events, vaults] = await Promise.all([
    readAll("accounts", (from, to) =>
      db.from("profiles").select("id, created_at, stellar_public_key").order("id").range(from, to),
    ),
    readAll("referrals", (from, to) =>
      db.from("campaign_referrals").select("referred_user_id").order("id").range(from, to),
    ),
    readAll("claims", (from, to) =>
      db.from("campaign_usdc_claims").select("user_id").eq("status", "paid").order("id").range(from, to),
    ),
    readAll("identity checks", (from, to) =>
      db.from("kyc_requests").select("user_id").eq("status", "approved").order("id").range(from, to),
    ),
    readAll("stakes", (from, to) =>
      db
        .from("contract_events")
        .select("payload, ledger_closed_at, created_at")
        .eq("topic1", "DEPOSIT")
        .eq("topic2", "CONTRIB")
        .order("id")
        .range(from, to),
    ),
    db.from("projects").select("project_id", { count: "exact", head: true }),
  ]);
  if (vaults.error) throw new Error(`Could not count vaults: ${vaults.error.message}`);

  const stakes: FunnelStake[] = [];
  for (const e of events) {
    const wallet = stakerFromPayload(e.payload);
    if (wallet) stakes.push({ wallet, at: e.ledger_closed_at ?? e.created_at });
  }

  return buildCampaignFunnel({
    accounts: accounts.map((a) => ({ id: a.id, createdAt: a.created_at, wallet: a.stellar_public_key })),
    referredIds: new Set(referrals.map((r) => r.referred_user_id)),
    claimedIds: new Set(claims.map((c) => c.user_id).filter((id): id is string => Boolean(id))),
    kycApprovedIds: new Set(approved.map((k) => k.user_id).filter((id): id is string => Boolean(id))),
    stakes,
    builderVaults: vaults.count ?? 0,
  });
}
