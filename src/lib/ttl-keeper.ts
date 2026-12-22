import "server-only";

import {
  Address,
  BASE_FEE,
  Keypair,
  Operation,
  SorobanDataBuilder,
  type Transaction,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import {
  ADMIN_ID,
  ATTESTATION_ID,
  FACTORY_ID,
  IDENTITY_ID,
  NETWORK_PASSPHRASE,
  OPERATIONS_ID,
  SOROBAN_RPC_URL,
  factoryClient,
  simulate,
} from "@/lib/stellar-clients";
import { instanceKey, vaultWasmHashFromFactory } from "@/lib/factory-vault-hash";
import { createAdminClient } from "@/lib/supabase/admin";
import { CURRENCIES, tokenAddressFor, type Currency } from "@/lib/currencies";
import { isOpenForFunding, vaultEntries, type VaultEntry } from "@/lib/vault-keep-alive";
import { REPORT_ANCHOR_ID } from "@/lib/risk/anchor";
import { priceTransaction } from "@/lib/fee-quote";
import {
  DEFAULT_KEEP_ALIVE_MAX_FEE_XLM,
  feeLimitStroops,
  formatXlm,
  spendWithin,
  type Quote,
} from "@/lib/fee-limit";

/**
 * Keeps the platform's shared contract storage alive.
 *
 * Soroban charges rent: every contract instance and every uploaded contract
 * code lives only until its TTL runs out, then it is archived and must be
 * restored -- and paid for again -- before anything can use it. Our contracts
 * extend their own entries by ~30 days whenever they are called, which works
 * for a busy contract and fails quietly for an idle one.
 *
 * The vault code is the case that bit. Uploaded on 9 Aug and then not used by
 * any vault, it expired, and from then on every launch had to restore 48 KB of
 * code and extend it for 30 days inside the builder's own transaction: ~60 of
 * the 84 XLM a launch cost when QA Trial #3 was re-simulated (172 XLM at the
 * time of the trial). Whoever launched first after a lapse paid to resurrect
 * code that every vault shares.
 *
 * So the platform keeps it alive instead. Daily, this reads the TTL of every
 * shared instance and code entry -- the factory, both registries, the admin
 * roster, the treasury, the Operations Vault, and the vault code the factory
 * deploys -- restores anything archived and tops up anything with less than 40
 * days left to 60. Both operations are permissionless; the key only pays the
 * fee, as with settle-stalled and ops-funding.
 *
 * Why 40 and not less: lapsing is not the only way a caller ends up paying.
 * The contracts call `extend_ttl(518_400, 518_400)`, so any call that finds an
 * entry with under 30 days left tops it back up to 30 and pays for every day
 * since the last top-up. With this threshold at 21 days, the factory and the
 * vault code spent most of their lives between 21 and 30 days, and the first
 * launch or stake after a quiet spell paid the platform's rent: Helios-1's
 * launch on 1 Oct paid 5.41 XLM, almost all of it three days of rent on the
 * factory's code and instance; AquaPure's, 2h40m later, paid 0.55. Kept above
 * 30 days, those calls extend nothing. The extra 10 days cover missed runs.
 *
 * The existing vaults' dependencies are kept too, read from the vaults
 * themselves: the code each one runs, and the factory and attestation registry
 * pinned into it at creation, which it calls when it closes. A vault never
 * changes code, so once the factory deploys newer code, or the platform moves
 * to new registries, nothing else names what older projects still run on. On 6
 * Oct the factory switched to `e9009410…` and `70e5f3a8…`, the code of every
 * project before it, dropped off this list.
 *
 * Project vaults that are still raising are on the list too: their instance,
 * their contributor list and their balance in the token contract. A vault
 * extends these only when called, so one left idle for a month lapses and its
 * next staker pays to restore it (src/lib/vault-keep-alive.ts). Once a vault
 * stops raising it is left to its own calls again, and each staker's own
 * balance is always theirs.
 *
 * The report-anchor registry is on the list for the same reason as the
 * factory: left under 30 days, its top-up lands on the next report anchored
 * and puts that anchor over its fee limit.
 *
 * One run spends at most KEEP_ALIVE_MAX_FEE_XLM. Rent moves with the network's
 * load (src/lib/fee-limit.ts), so what does not fit is left as it is, named in
 * the result, and tried again the next day.
 */

const LEDGERS_PER_DAY = 17_280; // 5-second ledgers
/**
 * The contracts' own `LEDGERS_TO_LIVE`: a call that finds less than this left
 * extends the entry to it, at the caller's expense. The highest of any
 * contract on the list (the treasury and Operations Vault only extend under a
 * day).
 */
const CONTRACT_SELF_EXTEND_LEDGERS = 518_400;
/** Anything with less than this left is topped up: 30 days plus 10 of margin. */
const THRESHOLD_LEDGERS = CONTRACT_SELF_EXTEND_LEDGERS + 10 * LEDGERS_PER_DAY;
/** ...to this. */
const TARGET_LEDGERS = 60 * LEDGERS_PER_DAY;
const days = (ledgers: number) => ledgers / LEDGERS_PER_DAY;
/**
 * Per-transaction read budget. Extending reads every entry it touches, and
 * the network caps disk reads per transaction, so large code entries are
 * batched apart.
 */
const MAX_BATCH_BYTES = 64 * 1024;
/** Most keys Soroban RPC's getLedgerEntries accepts in one call. */
const MAX_KEYS_PER_READ = 200;

type EntryState = "live" | "due" | "archived";

export interface KeptEntry {
  label: string;
  state: EntryState;
  /** Days of TTL left, or null when archived. */
  daysLeft: number | null;
  bytes: number;
}

export interface KeepAliveResult {
  status: "done" | "skipped" | "dry-run";
  detail: string;
  entries: KeptEntry[];
  restored: number;
  extended: number;
  /** Fees charged -- or, in a dry run, the simulated cost -- in XLM. */
  feeXlm: number;
  /** Most this run may spend, in XLM. */
  limitXlm: number;
  /** Entries left alone because their fee did not fit in the limit. */
  overLimit: { label: string; op: "restore" | "extend"; feeXlm: number }[];
}

interface Tracked {
  label: string;
  key: xdr.LedgerKey;
  bytes: number;
  liveUntil: number;
}

function codeKey(hash: Buffer): xdr.LedgerKey {
  return xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));
}

/** Every shared contract the platform depends on, by name. */
async function sharedContracts(): Promise<Array<[string, string]>> {
  const named: Array<[string, string | undefined]> = [
    ["factory", FACTORY_ID],
    ["identity registry", IDENTITY_ID],
    ["attestation registry", ATTESTATION_ID],
    ["admin roster", ADMIN_ID],
    ["operations vault", OPERATIONS_ID],
    ["report-anchor registry", REPORT_ANCHOR_ID],
  ];
  // Read rather than configured, like everywhere else the treasury is named:
  // the factory's fee wallet is the one that matters.
  const treasury = FACTORY_ID
    ? await simulate(() => factoryClient().get_fee_wallet(), "get_fee_wallet")
    : null;
  if (treasury) named.push(["treasury", String(treasury)]);
  return named.filter((n): n is [string, string] => Boolean(n[1]));
}

/** The factory and attestation registry a vault was created with, from its `Info`. */
function pinnedContracts(instance: xdr.ScContractInstance): {
  factory?: string;
  attestation?: string;
} {
  for (const entry of instance.storage() ?? []) {
    const k = entry.key();
    if (
      k.switch().name !== "scvVec" ||
      k.vec()?.length !== 1 ||
      k.vec()![0].switch().name !== "scvSymbol" ||
      k.vec()![0].sym().toString() !== "Info" ||
      entry.val().switch().name !== "scvMap"
    ) {
      continue;
    }
    const fields = entry.val().map() ?? [];
    const address = (name: string) => {
      const field = fields.find(
        (f) => f.key().switch().name === "scvSymbol" && f.key().sym().toString() === name,
      );
      return field && field.val().switch().name === "scvAddress"
        ? Address.fromScVal(field.val()).toString()
        : undefined;
    };
    return { factory: address("factory"), attestation: address("attestation_registry") };
  }
  return {};
}

/**
 * What the existing vaults run on: their code, and the factory and attestation
 * registry pinned into each, read from every vault the indexer has recorded.
 * Code is keyed by hash, contracts by address, each with a label.
 */
async function vaultDependencies(
  server: rpc.Server,
): Promise<{ contracts: Map<string, string>; codes: Map<string, string> }> {
  const { data, error } = await createAdminClient().from("projects").select("vault_address");
  if (error) throw new Error(`Could not list the vaults: ${error.message}`);
  const vaults = [...new Set((data ?? []).map((r) => r.vault_address).filter(Boolean))];

  const contracts = new Map<string, string>();
  const codes = new Map<string, string>();
  for (let i = 0; i < vaults.length; i += MAX_KEYS_PER_READ) {
    const { entries } = await server.getLedgerEntries(
      ...vaults.slice(i, i + MAX_KEYS_PER_READ).map(instanceKey),
    );
    for (const entry of entries) {
      const instance = entry.val.contractData().val().instance();
      const executable = instance.executable();
      if (executable.switch().name === "contractExecutableWasm") {
        codes.set(executable.wasmHash().toString("hex"), "existing vault code");
      }
      const pinned = pinnedContracts(instance);
      if (pinned.factory) contracts.set(pinned.factory, "earlier factory");
      if (pinned.attestation) contracts.set(pinned.attestation, "earlier attestation registry");
    }
  }
  return { contracts, codes };
}

/** The token contract a vault holds its stakes in, or null when not configured. */
function tokenFor(currency: string | null): string | null {
  if (!currency || !(CURRENCIES as readonly string[]).includes(currency)) return null;
  try {
    return tokenAddressFor(currency as Currency);
  } catch {
    return null;
  }
}

/**
 * The entries of every vault still raising (see src/lib/vault-keep-alive.ts):
 * its instance, its contributor list and its token balance. Entries that do
 * not exist yet are skipped without a warning; a vault with no stakers has no
 * contributor list.
 */
async function openVaultEntries(server: rpc.Server): Promise<Tracked[]> {
  const { data, error } = await createAdminClient()
    .from("projects")
    .select("project_id, vault_address, status, currency, funding_deadline")
    .eq("status", "raising");
  if (error) throw new Error(`Could not list the raising vaults: ${error.message}`);

  const now = new Date();
  const wanted = new Map<string, VaultEntry>();
  for (const row of data ?? []) {
    if (!isOpenForFunding(row, now)) continue;
    for (const entry of vaultEntries(row.vault_address!, `project ${row.project_id} vault`, tokenFor(row.currency))) {
      wanted.set(entry.key.toXDR("base64"), entry);
    }
  }

  const keys = [...wanted.values()].map((e) => e.key);
  const tracked: Tracked[] = [];
  for (let i = 0; i < keys.length; i += MAX_KEYS_PER_READ) {
    const { entries } = await server.getLedgerEntries(...keys.slice(i, i + MAX_KEYS_PER_READ));
    for (const entry of entries) {
      const found = wanted.get(entry.key.toXDR("base64"));
      if (!found) continue;
      tracked.push({
        label: found.label,
        key: found.key,
        bytes: entry.val.toXDR().length,
        liveUntil: entry.liveUntilLedgerSeq ?? 0,
      });
    }
  }
  return tracked;
}

/** Read the instances, follow them to their code, and record every TTL. */
async function collect(server: rpc.Server): Promise<Tracked[]> {
  const [named, pinned, vaults] = await Promise.all([
    sharedContracts(),
    vaultDependencies(server),
    openVaultEntries(server),
  ]);
  // A contract the platform still names keeps its name; one only older vaults
  // reach is added under theirs.
  const ids = new Set(named.map(([, id]) => id));
  const contracts = [
    ...named,
    ...[...pinned.contracts]
      .filter(([id]) => !ids.has(id))
      .map(([id, label]): [string, string] => [label, id]),
  ];
  const instances = await server.getLedgerEntries(...contracts.map(([, id]) => instanceKey(id)));
  const byKey = new Map(instances.entries.map((e) => [e.key.toXDR("base64"), e]));

  const tracked: Tracked[] = [];
  const codes = new Map<string, string>(); // hash hex -> label

  for (const [name, id] of contracts) {
    const key = instanceKey(id);
    const entry = byKey.get(key.toXDR("base64"));
    if (!entry) {
      console.warn(`[keep-alive] no instance found for ${name} ${id}`);
      continue;
    }
    tracked.push({
      label: `${name} instance`,
      key,
      bytes: entry.val.toXDR().length,
      liveUntil: entry.liveUntilLedgerSeq ?? 0,
    });

    const instance = entry.val.contractData().val().instance();
    const executable = instance.executable();
    if (executable.switch().name === "contractExecutableWasm") {
      const hex = executable.wasmHash().toString("hex");
      if (!codes.has(hex)) codes.set(hex, `${name} code`);
    }
    if (id === FACTORY_ID) {
      const vaultHash = vaultWasmHashFromFactory(instance);
      if (vaultHash) codes.set(vaultHash.toString("hex"), "vault code");
    }
  }
  for (const [hex, label] of pinned.codes) {
    if (!codes.has(hex)) codes.set(hex, label);
  }

  const codeKeys = [...codes.keys()].map((hex) => codeKey(Buffer.from(hex, "hex")));
  if (codeKeys.length > 0) {
    const codeEntries = await server.getLedgerEntries(...codeKeys);
    const codeByKey = new Map(codeEntries.entries.map((e) => [e.key.toXDR("base64"), e]));
    for (const key of codeKeys) {
      const entry = codeByKey.get(key.toXDR("base64"));
      const hex = key.contractCode().hash().toString("hex");
      if (!entry) {
        console.warn(`[keep-alive] code ${hex.slice(0, 8)}… not found`);
        continue;
      }
      tracked.push({
        label: `${codes.get(hex)} ${hex.slice(0, 8)}…`,
        key,
        bytes: entry.val.toXDR().length,
        liveUntil: entry.liveUntilLedgerSeq ?? 0,
      });
    }
  }
  // A vault instance is never also a shared instance, but dedupe by key anyway.
  const seen = new Set(tracked.map((t) => t.key.toXDR("base64")));
  for (const v of vaults) {
    if (!seen.has(v.key.toXDR("base64"))) tracked.push(v);
  }
  return tracked;
}

function stateOf(t: Tracked, latest: number): EntryState {
  // An archived entry is reported with no live-until ledger (0) or one in the
  // past.
  if (!t.liveUntil || t.liveUntil < latest) return "archived";
  return t.liveUntil - latest < THRESHOLD_LEDGERS ? "due" : "live";
}

/** Group keys so no transaction reads more than MAX_BATCH_BYTES. */
function batches(items: Tracked[]): Tracked[][] {
  const out: Tracked[][] = [];
  let current: Tracked[] = [];
  let size = 0;
  for (const item of [...items].sort((a, b) => b.bytes - a.bytes)) {
    if (current.length > 0 && size + item.bytes > MAX_BATCH_BYTES) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(item);
    size += item.bytes;
  }
  if (current.length > 0) out.push(current);
  return out;
}

function buildTx(
  account: Awaited<ReturnType<rpc.Server["getAccount"]>>,
  op: "restore" | "extend",
  keys: xdr.LedgerKey[],
) {
  const data =
    op === "restore"
      ? new SorobanDataBuilder().setReadWrite(keys).build()
      : new SorobanDataBuilder().setReadOnly(keys).build();
  return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(
      op === "restore"
        ? Operation.restoreFootprint({})
        : Operation.extendFootprintTtl({ extendTo: TARGET_LEDGERS }),
    )
    .setSorobanData(data)
    .setTimeout(60)
    .build();
}

/**
 * Simulate one batch and price it. Nothing is signed until `send` is called,
 * which signs, sends, waits, and returns the fee actually charged, in stroops
 * -- less than the fee bid, since Soroban refunds what the transaction did not
 * use.
 */
async function quote(
  server: rpc.Server,
  keypair: Keypair,
  op: "restore" | "extend",
  keys: xdr.LedgerKey[],
): Promise<Quote> {
  const account = await server.getAccount(keypair.publicKey());
  const { fee, build } = await priceTransaction(server, buildTx(account, op, keys));
  return { fee, send: () => submit(server, keypair, op, build()) };
}

async function submit(
  server: rpc.Server,
  keypair: Keypair,
  op: "restore" | "extend",
  prepared: Transaction,
): Promise<bigint> {
  prepared.sign(keypair);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`${op} was rejected: ${JSON.stringify(sent.errorResult ?? sent)}`);
  }
  const final = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`${op} ${sent.hash} ended ${final.status}`);
  }
  return BigInt(final.resultXdr.feeCharged().toString());
}

/** The simulated cost of one batch, in stroops, without sending anything. */
async function estimate(
  server: rpc.Server,
  source: string,
  op: "restore" | "extend",
  keys: xdr.LedgerKey[],
): Promise<number> {
  const account = await server.getAccount(source);
  const sim = await server.simulateTransaction(buildTx(account, op, keys));
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${op} simulation failed: ${sim.error}`);
  return Number(sim.minResourceFee);
}

/**
 * One keep-alive pass.
 *
 * `dryRun` reads and simulates only: it reports what is due and roughly what
 * it would cost, and sends nothing. It still needs an existing account to
 * simulate from -- the submitter's, or `sourcePublicKey`.
 */
export async function runKeepAlive(
  options: { dryRun?: boolean; sourcePublicKey?: string } = {},
): Promise<KeepAliveResult> {
  const submitterSecret = process.env.OPS_FUNDING_SUBMITTER_SECRET;
  const keypair = submitterSecret ? Keypair.fromSecret(submitterSecret) : null;
  const source = options.sourcePublicKey ?? keypair?.publicKey();
  const limit = feeLimitStroops(process.env.KEEP_ALIVE_MAX_FEE_XLM, DEFAULT_KEEP_ALIVE_MAX_FEE_XLM);
  const none = { restored: 0, extended: 0, feeXlm: 0, limitXlm: Number(limit) / 10_000_000, overLimit: [] };

  if (!FACTORY_ID) {
    return { status: "skipped", detail: "NEXT_PUBLIC_BLKFNDR_FACTORY_CONTRACT_ID is not set.", entries: [], ...none };
  }
  if (!options.dryRun && !keypair) {
    return { status: "skipped", detail: "OPS_FUNDING_SUBMITTER_SECRET is not set.", entries: [], ...none };
  }

  const server = new rpc.Server(SOROBAN_RPC_URL);
  const latest = (await server.getLatestLedger()).sequence;
  const tracked = await collect(server);

  const entries: KeptEntry[] = tracked.map((t) => {
    const state = stateOf(t, latest);
    return {
      label: t.label,
      state,
      daysLeft: state === "archived" ? null : Math.round(days(t.liveUntil - latest) * 10) / 10,
      bytes: t.bytes,
    };
  });

  const archived = tracked.filter((t) => stateOf(t, latest) === "archived");
  const due = tracked.filter((t) => stateOf(t, latest) !== "live");

  if (due.length === 0) {
    return { status: options.dryRun ? "dry-run" : "skipped", detail: `All ${tracked.length} shared entries have at least ${days(THRESHOLD_LEDGERS)} days left.`, entries, ...none };
  }

  if (options.dryRun) {
    if (!source) {
      return { status: "dry-run", detail: `${due.length} of ${tracked.length} entries are due (${archived.length} archived). No source account to estimate the cost from.`, entries, ...none };
    }
    let stroops = 0;
    for (const batch of batches(archived)) stroops += await estimate(server, source, "restore", batch.map((t) => t.key));
    // Restored entries come back with a minimal TTL, so they are extended too.
    // Extending one that is still archived cannot be simulated, so the
    // estimate covers the entries that are merely due.
    for (const batch of batches(due.filter((t) => stateOf(t, latest) === "due"))) {
      stroops += await estimate(server, source, "extend", batch.map((t) => t.key));
    }
    return {
      status: "dry-run",
      detail: `${due.length} of ${tracked.length} entries are due (${archived.length} archived). Estimate excludes extending the restored entries. A run may spend ${formatXlm(limit)} XLM.`,
      entries,
      ...none,
      feeXlm: stroops / 10_000_000,
    };
  }

  const restore = await spendWithin(batches(archived), limit, (batch) =>
    quote(server, keypair!, "restore", batch.map((t) => t.key)),
  );
  // An entry still archived cannot be extended.
  const left = new Set(restore.overLimit.map((o) => o.item));
  const extend = await spendWithin(batches(due.filter((t) => !left.has(t))), limit - restore.spent, (batch) =>
    quote(server, keypair!, "extend", batch.map((t) => t.key)),
  );

  const overLimit = [
    ...restore.overLimit.map((o) => ({ label: o.item.label, op: "restore" as const, feeXlm: Number(o.fee) / 10_000_000 })),
    ...extend.overLimit.map((o) => ({ label: o.item.label, op: "extend" as const, feeXlm: Number(o.fee) / 10_000_000 })),
  ];
  if (overLimit.length > 0) {
    console.warn(`[keep-alive] ${overLimit.length} entries left: their fees do not fit in the ${formatXlm(limit)} XLM limit`, overLimit);
  }
  return {
    status: "done",
    detail:
      `Restored ${restore.done.length} and extended ${extend.done.length} of ${tracked.length} shared entries to ${days(TARGET_LEDGERS)} days.` +
      (overLimit.length > 0
        ? ` Left ${overLimit.length} for a later run: their fees do not fit in the limit of ${formatXlm(limit)} XLM a run.`
        : ""),
    entries,
    restored: restore.done.length,
    extended: extend.done.length,
    feeXlm: Number(restore.spent + extend.spent) / 10_000_000,
    limitXlm: none.limitXlm,
    overLimit,
  };
}
