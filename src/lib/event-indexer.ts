import dns from "node:dns";
import https from "node:https";

// grpc and some RPC providers misbehave on dual-stack hosts. Set before the
// Stellar SDK opens a connection.
if (typeof window === "undefined") {
  dns.setDefaultResultOrder("ipv4first");
  https.globalAgent.options.family = 4;
}

import { rpc, StrKey } from "@stellar/stellar-sdk";
import { getIPFSFetchUrls } from "./pinata-client";
import { SOROBAN_RPC_URL, FACTORY_ID, IDENTITY_ID } from "./stellar-clients";
import { REPORT_ANCHOR_ID } from "./risk/anchor";
import { parseAnchorEvent } from "./registry-events";
import { syncReportAnchor } from "./data/risk-reports";
import { collectEvents, cursorAfterPass, handleEvents, type EventStore } from "./indexer-scan";
import { readVaultState } from "./vault-state";
import { currencyForToken } from "./currencies";
import { LISTING_LIMITS, clampText } from "./listing-limits";
import { getCursor, setCursor, recordEvent, countAttempt, markHandled, markFailed } from "./data/events";
import { notifyForVaultEvent } from "./data/vault-notifications";
import { upsertProjectFromChain, upsertMilestones } from "./data/projects";
import { createAdminClient } from "./supabase/admin";
import type { Enums } from "./supabase/database.types";

/**
 * Reads contract events and mirrors them into Postgres.
 *
 * Two correctness problems the Mongo version had are gone by construction:
 *
 *   * an event was written with `processed: true` before its handler ran, so a
 *     handler that threw left it permanently marked done and never retried.
 *     `processed_at` is now set only on success, a failure is recorded, and a
 *     later pass retries it (see handleEvents in indexer-scan.ts).
 *   * the ledger cursor advanced to the highest ledger seen even when handlers
 *     threw, so failures silently skipped work. The cursor now advances only
 *     past events that were actually handled.
 */

const rpcServer = new rpc.Server(SOROBAN_RPC_URL);

/** How far back to start when there is no cursor. */
const COLD_START_LEDGERS = 10_000;

const VAULT_STATUS: Record<number, Enums<"project_status">> = {
  0: "raising",
  1: "funded",
  2: "active",
  3: "failed",
  4: "refunding",
  5: "completed",
};

export async function fetchMetadata(cid: string): Promise<any> {
  if (!cid || cid.trim() === "" || cid === "test_cid") return null;

  // Strict CID resolution only. The value arrives from an on-chain event any
  // project creator controls, so an absolute URL here would be an SSRF.
  const sources = getIPFSFetchUrls(cid);
  if (sources.length === 0) {
    console.warn(`[Indexer] Ignoring non-CID metadata reference: ${cid}`);
    return null;
  }

  // Each gateway is tried in turn. A refusal used to end the lookup silently,
  // which is how every project came to be listed as "Project #N".
  //
  // Redirects are not followed. On a cross-origin redirect fetch drops
  // Authorization but carries custom headers along, so following one would
  // hand the Gateway Key to whatever host it points at. Metadata is a single
  // file and no gateway redirects for it, so a 3xx counts as a refusal.
  for (const { url, headers } of sources) {
    const host = new URL(url).host;
    try {
      const response = await fetch(url, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        console.warn(`[Indexer] ${host} answered ${response.status} for metadata ${cid}`);
        continue;
      }

      // Anyone can pin anything at a CID; cap what we parse.
      const MAX_BYTES = 256 * 1024;
      if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) return null;
      const body = await response.text();
      if (body.length > MAX_BYTES) return null;

      return JSON.parse(body);
    } catch (err) {
      console.warn(`[Indexer] Could not fetch metadata ${cid} from ${host}:`, err);
    }
  }
  return null;
}

/**
 * The registries whose events are indexed beside the vaults' (Sprint 2, item
 * 3.6): risk-report anchors, and identity attestations and revocations.
 *
 * Reading starts at the cursor, so what they emitted before this shipped is not
 * in contract_events. Earlier anchors are in risk_reports, and the identity
 * registry itself answers whether a wallet is attested now.
 *
 * An id that is not a contract address is left out. The RPC refuses a whole
 * request over one bad id, which would stop the cursor for every project over a
 * mistyped variable.
 */
function watchedRegistries(): string[] {
  const registries = { "report-anchor": REPORT_ANCHOR_ID, identity: IDENTITY_ID };
  return Object.entries(registries).flatMap(([name, id]) => {
    if (!id) return [];
    if (StrKey.isValidContract(id)) return [id];
    console.warn(`[Indexer] The ${name} registry's id is not a contract address; its events are not indexed.`);
    return [];
  });
}

/** Every vault address we have seen, so their events are watched too. */
async function watchedContracts(): Promise<string[]> {
  if (!FACTORY_ID) return [];

  const admin = createAdminClient();
  const { data } = await admin.from("projects").select("vault_address");
  const vaults = (data ?? []).map((r) => r.vault_address).filter(Boolean);

  return Array.from(new Set([FACTORY_ID, ...watchedRegistries(), ...vaults]));
}

/**
 * The row as the indexer owns it — read with the service role, never through a
 * session.
 *
 * The scheduled run has no session, so a session read here ran as anon, and RLS
 * hides every project that is not public: hidden, awaiting consensus, or by a
 * banned builder. The row then looked absent, the fallback in syncVault
 * re-keyed it to its vault address and stamped it created now, and every
 * reference to its real project id — the consensus record, a stakeholder's
 * receipts, the link from a notification — quietly stopped matching it.
 */
async function indexedRow(vaultAddress: string) {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("projects")
    .select("project_id, title, created_on_chain_at")
    .eq("vault_address", vaultAddress)
    .maybeSingle();

  if (error) throw new Error(`Could not read project ${vaultAddress}: ${error.message}`);
  return data;
}

/** Refresh a project's figures from the ledger rather than from event payloads. */
async function syncVault(vaultAddress: string, ledger?: number) {
  const state = await readVaultState(vaultAddress);
  // Throw rather than return quietly. This event exists because a vault we
  // already know about changed, so being unable to read it is a failure, not an
  // absence — and treating it as an absence is what let the Contract-object bug
  // above drop every state change without a single failed count.
  if (!state) {
    throw new Error(
      `Vault ${vaultAddress} changed but could not be read; leaving the event unprocessed for retry`,
    );
  }

  const existing = await indexedRow(vaultAddress);

  const projectRowId = await upsertProjectFromChain({
    projectId: existing?.project_id ?? vaultAddress,
    // The upsert writes a title either way — it falls back to "Project #<id>" —
    // so leaving it out reset every listing's real title on its next deposit.
    ...(existing?.title ? { title: existing.title } : {}),
    vaultAddress,
    creatorAddress: state.creator,
    fundingGoalRaw: state.fundingGoalRaw,
    currentFundingRaw: state.currentFundingRaw,
    bondAmountRaw: String(BigInt(Math.round(state.bondAmount * 10_000_000))),
    releasedTotalRaw: String(BigInt(Math.round(state.releasedTotal * 10_000_000))),
    status: (VAULT_STATUS[-1] ?? state.status) as Enums<"project_status">,
    bondPosted: state.bondPosted,
    fundingDeadline: new Date(state.fundingDeadline),
    createdOnChainAt: existing?.created_on_chain_at
      ? new Date(existing.created_on_chain_at)
      : new Date(),
    ...(ledger !== undefined ? { lastUpdatedLedger: ledger } : {}),
  });

  await upsertMilestones(
    projectRowId,
    state.milestones.map((m) => ({
      milestoneId: m.id,
      amountRaw: String(BigInt(Math.round(m.amount * 10_000_000))),
      released: m.released,
    })),
  );
}

/**
 * A metadata value as text: a string or a number, and nothing else.
 *
 * The document is the creator's, and its shape is no more trusted than its
 * length. `String()` throws on an object whose `toString` is not a function,
 * and Postgres refuses a NUL. Either made the DEPLOY handler fail on every
 * attempt, which holds every project's indexing behind it until the indexer
 * gives up on that DEPLOY.
 */
function metaText(value: unknown): string {
  const text = typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
  return text.replaceAll("\u0000", "");
}

/** A milestone id from the document; NaN unless it is a string or a number. */
function metaId(value: unknown): number {
  return typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
}

/** The document's milestone entries. Anything but a list of objects reads as none. */
function metaMilestones(metadata: any): Record<string, unknown>[] {
  const list = metadata?.milestones;
  return Array.isArray(list) ? list.filter((m) => m !== null && typeof m === "object") : [];
}

/**
 * The project copy a resolved metadata document supplies.
 *
 * Creator-supplied and never verified, so every text field is bounded here
 * rather than trusted. The form and the upload route keep a listing within
 * LISTING_LIMITS, but the factory is permissionless: anyone can pin their own
 * document and deploy a vault for it without either.
 */
function metadataFields(metadata: any) {
  return {
    title: clampText(metaText(metadata.title).trim(), LISTING_LIMITS.title) || undefined,
    tagline: clampText(metaText(metadata.tagline), LISTING_LIMITS.tagline),
    description: clampText(metaText(metadata.description), LISTING_LIMITS.description),
    category: clampText(metaText(metadata.category), LISTING_LIMITS.category) || "General",
    imageUrl: clampText(metaText(metadata.imageUrl), LISTING_LIMITS.imageUrl),
    location: clampText(metaText(metadata.location), LISTING_LIMITS.location),
  };
}

function milestoneCopy(metadata: any, milestoneId: number) {
  const meta = metaMilestones(metadata).find((x) => metaId(x.id) === milestoneId);
  const title = metaText(meta?.title);
  const description = metaText(meta?.description);
  return {
    ...(title ? { title: clampText(title, LISTING_LIMITS.milestoneTitle) } : {}),
    ...(description
      ? { description: clampText(description, LISTING_LIMITS.milestoneDescription) }
      : {}),
  };
}

/**
 * Name and avatar of the profiles linked to these wallets, keyed by address.
 *
 * The chain only knows the creator's address, so without this every listing
 * card named its creator by a 56-character key.
 */
async function creatorProfiles(addresses: string[]) {
  const byAddress = new Map<string, { display: string; avatar: string }>();
  const wanted = Array.from(new Set(addresses.filter(Boolean)));
  if (wanted.length === 0) return byAddress;

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("profiles")
    .select("stellar_public_key, display_name, avatar_url")
    .in("stellar_public_key", wanted);
  if (error) {
    console.warn("[Indexer] Could not read creator profiles:", error.message);
    return byAddress;
  }

  for (const p of data ?? []) {
    if (!p.stellar_public_key || !p.display_name) continue;
    byAddress.set(p.stellar_public_key, {
      display: String(p.display_name),
      avatar: String(p.avatar_url ?? ""),
    });
  }
  return byAddress;
}

/**
 * Name the creator of any project indexed before their profile was linked, or
 * before DEPLOY looked one up.
 */
export async function nameUnnamedCreators() {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("projects")
    .select("id, creator_address")
    .eq("creator_display", "")
    .limit(200);
  if (error) throw new Error(`Could not read unnamed creators: ${error.message}`);

  const profiles = await creatorProfiles((data ?? []).map((r) => r.creator_address));
  let named = 0;
  for (const row of data ?? []) {
    const profile = profiles.get(row.creator_address);
    if (!profile) continue;
    const { error: updateError } = await admin
      .from("projects")
      .update({ creator_display: profile.display, creator_avatar_url: profile.avatar })
      .eq("id", row.id);
    if (updateError) {
      console.warn(`[Indexer] Could not name the creator of ${row.id}: ${updateError.message}`);
      continue;
    }
    named++;
  }
  return named;
}

/** Projects still listed under the placeholder title, retried per run. */
const METADATA_RETRIES_PER_RUN = 5;

/**
 * Fill in copy for projects whose metadata did not resolve when DEPLOY was
 * handled. The event cursor moves on regardless, so without this a gateway
 * that was down or rate-limiting for one run left a project as "Project #N"
 * for good.
 *
 * A project still carrying `Project #<its id>` as its title is taken to be
 * unresolved. The few that are tried per run keep a CID that never resolves —
 * a test pin, say — from costing more than a handful of fetches each time.
 */
export async function resolvePendingMetadata(listingsChanged?: Set<string>) {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("projects")
    .select("id, project_id, title, metadata_cid, vault_address")
    .like("title", "Project #%")
    .neq("metadata_cid", "")
    .order("created_on_chain_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(`Could not read unresolved projects: ${error.message}`);

  const pending = (data ?? [])
    .filter((p) => p.title === `Project #${p.project_id}`)
    .slice(0, METADATA_RETRIES_PER_RUN);

  let resolved = 0;
  for (const project of pending) {
    const metadata = await fetchMetadata(project.metadata_cid);
    if (!metadata) continue;

    const fields = metadataFields(metadata);
    const { error: updateError } = await admin
      .from("projects")
      .update({
        ...(fields.title ? { title: fields.title } : {}),
        tagline: fields.tagline,
        description: fields.description,
        category: fields.category,
        image_url: fields.imageUrl,
        location: fields.location,
      })
      .eq("id", project.id);
    if (updateError) {
      console.warn(`[Indexer] Could not store metadata for project ${project.project_id}: ${updateError.message}`);
      continue;
    }

    for (const m of metaMilestones(metadata)) {
      const copy = milestoneCopy(metadata, metaId(m.id));
      if (Object.keys(copy).length === 0) continue;
      await admin
        .from("project_milestones")
        .update(copy)
        .eq("project_id", project.id)
        .eq("milestone_id", metaId(m.id));
    }
    if (project.vault_address) listingsChanged?.add(project.vault_address);
    resolved++;
  }
  return { pending: pending.length, resolved };
}

/**
 * `listingsChanged` collects the vaults whose listing copy this pass wrote, so
 * the caller can queue a fresh risk report for each (item 2.1).
 */
async function handleEvent(
  topic1: string,
  topic2: string,
  payload: any[],
  contractId: string,
  ledger: number,
  closedAt: string | undefined,
  txHash: string | null,
  listingsChanged: Set<string>,
) {
  const key = `${topic1}/${topic2}`;

  switch (key) {
    case "FACTORY/DEPLOY": {
      // [project_id, vault_address, creator, metadata_cid]
      const [projectId, vaultAddress, creator, metadataCid] = payload;
      const metadata = await fetchMetadata(String(metadataCid ?? ""));
      const creatorProfile = (await creatorProfiles([String(creator)])).get(String(creator));

      const state = await readVaultState(String(vaultAddress));
      if (!state) throw new Error(`Vault ${vaultAddress} is not readable`);

      // Denomination comes from the vault's token address, never from
      // `metadata.currency`. The column defaults to USDC and this handler used
      // to write nothing, so every vault was recorded as USDC no matter what it
      // held — the listing then misstated the asset a backer is asked to send.
      // An unconfigured token is left at the default and logged, not guessed.
      const currency = currencyForToken(state.token);
      if (!currency) {
        console.warn(
          `[Indexer] Vault ${vaultAddress} holds unconfigured token ${state.token}; ` +
            `currency left at the column default. Set the matching ` +
            `NEXT_PUBLIC_STELLAR_*_TOKEN_ID.`,
        );
      }

      const projectRowId = await upsertProjectFromChain({
        projectId: String(projectId),
        vaultAddress: String(vaultAddress),
        creatorAddress: String(creator),
        ...(creatorProfile
          ? { creatorDisplay: creatorProfile.display, creatorAvatarUrl: creatorProfile.avatar }
          : {}),
        // Unresolved metadata writes nothing, so a replay that cannot reach IPFS
        // does not overwrite copy an earlier run resolved. The row is listed as
        // "Project #N" until resolvePendingMetadata fills it in.
        ...(metadata ? metadataFields(metadata) : {}),
        metadataCid: String(metadataCid ?? ""),
        ...(currency ? { currency } : {}),
        fundingGoalRaw: state.fundingGoalRaw,
        currentFundingRaw: state.currentFundingRaw,
        bondAmountRaw: String(BigInt(Math.round(state.bondAmount * 10_000_000))),
        status: state.status as Enums<"project_status">,
        bondPosted: state.bondPosted,
        fundingDeadline: new Date(state.fundingDeadline),
        createdOnChainAt: closedAt ? new Date(closedAt) : new Date(),
        lastUpdatedLedger: ledger,
      });

      await upsertMilestones(
        projectRowId,
        state.milestones.map((m) => ({
          milestoneId: m.id,
          amountRaw: String(BigInt(Math.round(m.amount * 10_000_000))),
          released: m.released,
          ...milestoneCopy(metadata, m.id),
        })),
      );
      // Only once the copy is real: a "Project #N" placeholder is not worth a
      // report, and resolvePendingMetadata queues one when the copy arrives.
      if (metadata) listingsChanged.add(String(vaultAddress));
      return;
    }

    // Everything else is a state change on a vault we already know. Rather than
    // trusting the payload's numbers, re-read the vault — the event tells us
    // *when* to look, not *what* is true.
    case "VAULT/INIT":
    case "VAULT/FUNDED":
    case "VAULT/FAILED":
    case "BOND/POSTED":
    case "BOND/RETURNED":
    case "BOND/SLASHED":
    case "DEPOSIT/CONTRIB":
    case "DEPOSIT/REFUND":
    case "MILESTN/VOTEOPEN":
    case "MILESTN/APPROVE":
    case "MILESTN/RELEASE":
    case "MILESTN/FAILED":
    // settle_stalled moves the vault to refunding and emits only this; it was
    // missing here, so a stalled vault's row kept its old status.
    case "VAULT/STALLED":
      await syncVault(contractId, ledger);
      // After the re-read, so the project row is current. A notification
      // problem is logged and never fails the event.
      await notifyForVaultEvent(key, payload, contractId).catch((err) =>
        console.error(`[Indexer] Could not notify for ${key} on ${contractId}:`, err),
      );
      return;

    case "ATTEST/RECORDED":
      // The permanent record lives on chain and is read directly when needed.
      return;

    // The pipeline records an anchor itself once its transaction lands. When
    // that write is lost, the report stays "not anchored" on the project page
    // though its hash is on the ledger; the event fills it in.
    case "ANCHOR/RECORDED": {
      const anchor = parseAnchorEvent(payload);
      if (!anchor) throw new Error("ANCHOR/RECORDED did not carry the expected fields");
      await syncReportAnchor({ ...anchor, contract: contractId, tx: txHash });
      return;
    }

    // Recording the event is the work: it dates a builder's verification on
    // their public profile (data/builder-profile.ts). Nothing is written to
    // kyc_requests from here. A decision belongs to the reviewer, and a revoke
    // followed by an attest is how a renewal looks from the ledger.
    case "IDENTITY/ATTEST":
    case "IDENTITY/REVOKE":
      return;

    default:
      return;
  }
}

/** contract_events, as the pass in indexer-scan.ts uses it. */
const eventStore: EventStore = {
  record: (event) =>
    recordEvent({
      eventId: event.id,
      ledger: event.ledger,
      ledgerClosedAt: event.ledgerClosedAt,
      contractId: event.contractId,
      topic1: event.topic1,
      topic2: event.topic2,
      payload: event.payload,
    }),
  countAttempt,
  markHandled,
  markFailed,
};

const RUNNING_PASS = Symbol.for("blkfndr.indexer.pass");
type IndexerResult = Awaited<ReturnType<typeof indexOnce>>;

/**
 * One indexer pass, or the one already running.
 *
 * The cron starts a pass every minute and an admin's transaction starts one
 * too, so two can overlap. That used to be harmless: recording an event was
 * the claim on it, and only one pass could record it. A retry has no such
 * claim. A second pass would take an event the first was still handling for a
 * failed one, run it alongside, and spend one of its attempts. A caller that
 * arrives mid-pass now waits for that pass and gets its result.
 *
 * Kept on globalThis rather than in a module variable, so the guard holds even
 * if the route and the server action load separate copies of this module.
 */
export function runIndexer(): Promise<IndexerResult> {
  const slot = globalThis as unknown as Record<symbol, Promise<IndexerResult> | undefined>;
  const pass =
    slot[RUNNING_PASS] ??
    indexOnce().finally(() => {
      slot[RUNNING_PASS] = undefined;
    });
  slot[RUNNING_PASS] = pass;
  return pass;
}

async function indexOnce() {
  if (!FACTORY_ID) {
    return { success: false, error: "NEXT_PUBLIC_BLKFNDR_FACTORY_CONTRACT_ID is not set" };
  }

  let latestLedger = 0;
  let oldestLedger = 1;
  try {
    const health = await rpcServer.getHealth();
    latestLedger = health.latestLedger;
    oldestLedger = health.oldestLedger ?? 1;
  } catch (err) {
    return { success: false, error: `Could not reach RPC: ${String(err)}` };
  }

  const stored = await getCursor();
  let startLedger = stored !== null ? stored + 1 : latestLedger - COLD_START_LEDGERS;

  // RPC will not serve events older than its retention window. Start at its
  // edge rather than skipping further ahead than the window forces us to.
  if (startLedger < oldestLedger) startLedger = oldestLedger;
  // Caught up: nothing has closed since the last run.
  if (startLedger > latestLedger) {
    return { success: true, count: 0, failed: 0, currentLedger: stored };
  }

  // Vaults the factory deploys inside this range are read too; see collectEvents.
  const { events, scannedThrough } = await collectEvents({
    getEvents: (request) => rpcServer.getEvents(request as rpc.Api.GetEventsRequest),
    contractIds: await watchedContracts(),
    startLedger,
    latestLedger,
  });

  const listingsChanged = new Set<string>();

  // New events are handled and failed ones retried; see handleEvents.
  const { processed, failed, gaveUp, handledThrough, failedLedger } = await handleEvents({
    events,
    startLedger,
    store: eventStore,
    handle: (event) =>
      handleEvent(
        event.topic1,
        event.topic2,
        Array.isArray(event.payload) ? event.payload : [event.payload],
        event.contractId,
        event.ledger,
        event.ledgerClosedAt ?? undefined,
        event.txHash,
        listingsChanged,
      ),
  });

  const nextCursor = cursorAfterPass({ scannedThrough, handledThrough, failedLedger });
  const advanced = nextCursor >= startLedger;
  if (advanced) {
    await setCursor(nextCursor);
  }

  // Best effort: copy is cosmetic, and a gateway outage must not fail the run
  // that keeps balances and statuses current.
  let metadata: { pending: number; resolved: number } | { error: string };
  try {
    metadata = await resolvePendingMetadata(listingsChanged);
  } catch (err) {
    metadata = { error: String(err) };
    console.warn("[Indexer] Metadata retry pass failed:", err);
  }

  let creatorsNamed: number | { error: string };
  try {
    creatorsNamed = await nameUnnamedCreators();
  } catch (err) {
    creatorsNamed = { error: String(err) };
    console.warn("[Indexer] Creator naming pass failed:", err);
  }

  return {
    success: failed === 0,
    count: processed,
    failed,
    // Events skipped this pass after their last attempt. Each stays unprocessed.
    gaveUp,
    currentLedger: advanced ? nextCursor : stored,
    metadata,
    creatorsNamed,
    // Vaults whose listing copy this pass wrote; the caller queues a risk
    // report re-run for each (src/lib/risk/rerun.ts).
    listingsChanged: [...listingsChanged],
  };
}
