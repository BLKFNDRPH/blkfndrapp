import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { createAnonClient } from "@/lib/supabase/anon";
import { createReadCache } from "@/lib/read-cache";
import { getProjects } from "@/lib/data/projects";
import { getBuilderRecord } from "@/lib/data/builder-record";
import { builderName, identityStatus, type IdentityStatus } from "@/lib/builder-profile";
import { attestedSince } from "@/lib/registry-events";
import { renewalState } from "@/lib/kyc/renewal";
import { IDENTITY_ID, identityClient, simulate } from "@/lib/stellar-clients";
import { isStellarAccount } from "@/lib/stellar-address";
import type { BuilderRecord } from "@/lib/builder-record";
import type { Project } from "@/lib/types";

/**
 * The public builder profile (Sprint 2, item 3.5).
 *
 * It says the same to everyone. Every listing is read as a signed-out visitor
 * would read it, whoever asks, so a hidden listing or a banned builder never
 * shows here, and one answer serves all. The name is the one the builder's
 * public listings already carry; `profiles` is not read, because matching any
 * wallet to a person is for signed-in users only (resolveAddresses).
 *
 * A wallet with no public listing has no profile, which is also what keeps
 * this page from spending a chain read on every address someone types.
 */

export interface BuilderProfile {
  address: string;
  name: string | null;
  avatarUrl: string | null;
  identity: { status: IdentityStatus; since: string | null };
  /** Newest first. Public ones only. */
  listings: Project[];
  /** Null when the registry could not be read, which is not "no history". */
  record: BuilderRecord | null;
}

const FRESH_MS = 30_000;
const STALE_MS = 5 * 60_000;
const reads = createReadCache(200);

async function readIdentity(address: string): Promise<BuilderProfile["identity"]> {
  const admin = createAdminClient();
  const [onRegistry, check, events] = await Promise.all([
    simulate(() => identityClient().is_kyc_approved({ address }), `is_kyc_approved(${address})`),
    // Only whether the ID behind the attestation has expired leaves this
    // function. The date itself is not public.
    admin.from("kyc_requests").select("verified_until").eq("stellar_address", address).maybeSingle(),
    admin
      .from("contract_events")
      .select("topic2, ledger_closed_at")
      .eq("contract_id", IDENTITY_ID ?? "")
      .eq("topic1", "IDENTITY")
      // Matches the wallet as a list entry (ATTEST) and on its own (REVOKE).
      .filter("payload", "cs", JSON.stringify(address))
      .order("ledger", { ascending: false })
      .order("event_id", { ascending: false })
      .limit(5),
  ]);

  const lapsed = check.error ? null : renewalState(check.data?.verified_until) === "lapsed";
  const status = identityStatus(onRegistry, lapsed);
  return { status, since: status === "attested" ? attestedSince(events.data ?? []) : null };
}

/** A builder's profile, or null when the wallet has no public listing. */
export async function readBuilderProfile(address: string): Promise<BuilderProfile | null> {
  if (!isStellarAccount(address)) return null;

  // getProjects answers [] when the database errors; an empty list is not kept.
  const all = await reads.cachedRead(
    "listings",
    FRESH_MS,
    async () => {
      const projects = await getProjects(createAnonClient());
      return projects.length > 0 ? projects : null;
    },
    { staleMs: STALE_MS },
  );
  const listings = (all ?? []).filter((p) => p.creatorAddress === address && !p.restriction?.hidden);
  if (listings.length === 0) return null;

  const [record, identity] = await Promise.all([
    // A null record is not kept, so the next visitor tries the registry again.
    reads.cachedRead(`record:${address}`, FRESH_MS, () => getBuilderRecord(address, createAnonClient()), {
      staleMs: STALE_MS,
    }),
    // Not served stale: a revoked attestation should leave the page promptly.
    reads.cachedRead(`identity:${address}`, FRESH_MS, () => readIdentity(address)),
  ]);

  return {
    address,
    name: builderName(listings),
    avatarUrl: listings.find((p) => p.creatorAvatar)?.creatorAvatar ?? null,
    identity,
    listings,
    record,
  };
}
