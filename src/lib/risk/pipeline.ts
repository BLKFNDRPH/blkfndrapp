import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { getProjects } from "@/lib/data/projects";
import { getBuilderRecord } from "@/lib/data/builder-record";
import { simulate, vaultClient } from "@/lib/stellar-clients";
import { IS_PRACTICE_NETWORK } from "@/lib/network";
import type { BuilderRecord } from "@/lib/builder-record";
import { listingInput, vaultTermsInput, type VaultInfoSource } from "@/lib/risk/inputs";
import { buildRiskReport, RULES_ONLY } from "@/lib/risk/build";
import { askModel } from "@/lib/risk/model";
import { RISK_REPORT_SCHEMA_VERSION } from "@/lib/risk/report";
import { RULES_VERSION } from "@/lib/risk/rules";
import { anchorReport, anchorUnavailable } from "@/lib/risk/anchor";
import { createAnonClient } from "@/lib/supabase/anon";
import { canonicalHash } from "@/lib/canonical-json";
import { unslothBase } from "@/lib/ai/unsloth";
import { maxReportsPerDay, planRun } from "@/lib/risk/run-plan";
import { FeeOverLimitError } from "@/lib/fee-limit";

/**
 * The risk pipeline (Sprint 2, item 1.2): for each listed vault, read its three
 * inputs, score them, store the report, and anchor its hash.
 *
 * A vault whose three inputs, rules version and model are unchanged since its
 * latest report is skipped, so a scheduled run writes nothing new until a
 * listing, a builder's record or a vault's terms change. `force` writes a new
 * report anyway.
 *
 * Anchoring is a second step over every stored report that has no anchor yet,
 * so a report stored while the registry was unreachable is anchored next run.
 *
 * Bounded (week 2 audit): only vaults the public can see are scored, so a
 * listing still awaiting approval, or hidden, costs no model call and no
 * anchor (R-2). The model is asked only when something changed (R-7). No more
 * than RISK_MAX_REPORTS_PER_DAY reports are stored in 24 hours, force aside
 * (R-2). And one run at a time in this process, so the scheduled run and a
 * re-run cannot both write a report for one change (R-9). An anchor that costs
 * more than RISK_MAX_ANCHOR_FEE_XLM is left for a later run.
 */

export interface RiskRunOptions {
  dryRun?: boolean;
  /** Only this vault. */
  vault?: string;
  force?: boolean;
  /** Skip the anchor step. */
  noAnchor?: boolean;
}

export interface RiskRunVault {
  vault: string;
  projectId: string;
  outcome: "written" | "unchanged" | "error" | "would-write" | "not-listed" | "deferred";
  hash?: string;
  score?: number;
  band?: string;
  model?: string;
  detail?: string;
}

export interface RiskRunResult {
  checked: number;
  written: number;
  anchored: number;
  /** Why reports were left unanchored: not configured, or the fee is over the limit. */
  anchorSkipped: string | null;
  vaults: RiskRunVault[];
  anchorErrors: { hash: string; error: string }[];
}

const LOCK = Symbol.for("blkfndr.risk.pipeline");

/** One run at a time: each waits for the one before it, whoever started it. */
export function runRiskPipeline(opts: RiskRunOptions = {}): Promise<RiskRunResult> {
  const slot = globalThis as unknown as Record<symbol, Promise<unknown> | undefined>;
  const run = (slot[LOCK] ?? Promise.resolve()).then(
    () => runOnce(opts),
    () => runOnce(opts),
  );
  slot[LOCK] = run.catch(() => undefined);
  return run;
}

/** The vaults a signed-out visitor can see, read as one. */
async function publicVaults(): Promise<Set<string>> {
  const anon = createAnonClient();
  const seen = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await anon
      .from("projects")
      .select("vault_address")
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(`Could not read the public listings: ${error.message}`);
    for (const p of data ?? []) if (p.vault_address) seen.add(p.vault_address);
    if (!data || data.length < 1000) return seen;
  }
}

async function runOnce(opts: RiskRunOptions): Promise<RiskRunResult> {
  const admin = createAdminClient();
  const network = IS_PRACTICE_NETWORK ? "testnet" : "mainnet";

  const listings = (await getProjects(admin)).filter(
    (p) => p.vaultAddress && (!opts.vault || p.vaultAddress === opts.vault),
  );
  const listed = await publicVaults();

  // What is left of the day's allowance. A forced run is an operator's own.
  const cap = maxReportsPerDay(process.env.RISK_MAX_REPORTS_PER_DAY);
  let allowance = Infinity;
  if (!opts.force) {
    const { count, error } = await admin
      .from("risk_reports")
      .select("id", { count: "exact", head: true })
      .gte("generated_at", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
    if (error) throw new Error(`Could not count today's reports: ${error.message}`);
    allowance = Math.max(0, cap - (count ?? 0));
  }
  const modelConfigured = Boolean(unslothBase());
  const namedModel = process.env.UNSLOTH_MODEL?.trim() || null;

  const records = new Map<string, BuilderRecord | null>();
  const vaults: RiskRunVault[] = [];

  for (const listing of listings) {
    const vault = listing.vaultAddress!;
    const row: RiskRunVault = { vault, projectId: listing.id, outcome: "error" };
    vaults.push(row);
    if (!listed.has(vault)) {
      row.outcome = "not-listed";
      row.detail = "Not publicly listed (awaiting approval, or hidden)";
      continue;
    }
    try {
      const info = (await simulate(
        () => vaultClient(vault).get_info(),
        "get_info",
      )) as VaultInfoSource | null;
      if (!info) throw new Error("The vault did not answer get_info");
      const terms = vaultTermsInput(vault, info);

      if (!records.has(terms.creator)) {
        records.set(terms.creator, await getBuilderRecord(terms.creator, admin));
      }
      const record = records.get(terms.creator);
      // Null is "could not read", never "no history": score nothing rather
      // than score a builder as new.
      if (!record) throw new Error(`Could not read the builder record for ${terms.creator}`);

      const listingIn = listingInput(listing);

      // Before the model: is there anything to write?
      const { data: latest, error: latestError } = await admin
        .from("risk_reports")
        .select("listing_hash, builder_record_hash, vault_terms_hash, rules_version, report_json")
        .eq("vault_address", vault)
        .order("generated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latestError) throw new Error(`Could not read the latest report: ${latestError.message}`);
      const plan = planRun({
        force: Boolean(opts.force),
        sameInputs: Boolean(
          latest &&
            latest.listing_hash === canonicalHash(listingIn) &&
            latest.builder_record_hash === canonicalHash(record) &&
            latest.vault_terms_hash === canonicalHash(terms) &&
            latest.rules_version === RULES_VERSION,
        ),
        latestModel: latest ? (JSON.parse(latest.report_json).engine?.model ?? RULES_ONLY) : null,
        modelConfigured,
        namedModel,
      });
      if (plan === "unchanged") {
        row.outcome = "unchanged";
        continue;
      }
      if (allowance <= 0) {
        row.outcome = "deferred";
        row.detail = `The limit of ${cap} reports in 24 hours is reached; this vault waits for a later run`;
        continue;
      }

      let model: string | null = null;
      let findings: Awaited<ReturnType<typeof askModel>> = null;
      try {
        findings = await askModel(listingIn);
        model = findings?.model ?? null;
      } catch (error) {
        // The report says rules-only, which is true of it. The run says why.
        row.detail = `Model unavailable, rules only: ${String(error).slice(0, 200)}`;
      }
      // The latest report already says all the rules can: without the model's
      // answer there is nothing new to store.
      if (plan === "write-if-model-answers" && (!model || model === JSON.parse(latest!.report_json).engine?.model)) {
        row.outcome = "unchanged";
        continue;
      }

      const built = buildRiskReport({
        network,
        listing: listingIn,
        builderRecord: record,
        vaultTerms: terms,
        modelFindings: findings?.findings ?? [],
        model,
        generatedAt: Math.floor(Date.now() / 1000),
      });
      Object.assign(row, {
        hash: built.hash,
        score: built.report.score,
        band: built.report.band,
        model: built.report.engine.model,
      });

      if (opts.dryRun) {
        row.outcome = "would-write";
        continue;
      }

      const { error } = await admin.from("risk_reports").insert({
        vault_address: vault,
        project_id: built.report.subject.projectId,
        report_hash: built.hash,
        report_json: built.json,
        schema_version: RISK_REPORT_SCHEMA_VERSION,
        rules_version: RULES_VERSION,
        score: built.report.score,
        band: built.report.band,
        listing_hash: built.inputHashes.listing,
        builder_record_hash: built.inputHashes.builderRecord,
        vault_terms_hash: built.inputHashes.vaultTerms,
        generated_at: new Date(built.report.generatedAt * 1000).toISOString(),
      });
      if (error) throw new Error(`Could not store the report: ${error.message}`);
      row.outcome = "written";
      allowance--;
    } catch (error) {
      row.outcome = "error";
      row.detail = String(error).slice(0, 300);
    }
  }

  const result: RiskRunResult = {
    checked: vaults.length,
    written: vaults.filter((v) => v.outcome === "written").length,
    anchored: 0,
    anchorSkipped: opts.noAnchor ? "noAnchor" : opts.dryRun ? "dryRun" : anchorUnavailable(),
    vaults,
    anchorErrors: [],
  };
  if (result.anchorSkipped) return result;

  let pending = admin
    .from("risk_reports")
    .select("id, vault_address, report_hash")
    .is("anchor_tx", null)
    // Each anchor is a paid transaction: no more in one run than a day's reports.
    .order("id", { ascending: true })
    .limit(Math.min(100, Math.max(1, cap)));
  if (opts.vault) pending = pending.eq("vault_address", opts.vault);
  const { data: unanchored, error } = await pending;
  if (error) throw new Error(`Could not list unanchored reports: ${error.message}`);

  for (const r of unanchored ?? []) {
    try {
      const anchor = await anchorReport(r.vault_address, r.report_hash);
      const { error: updateError } = await admin
        .from("risk_reports")
        .update({
          anchor_contract: anchor.contract,
          anchor_seq: anchor.seq,
          anchor_tx: anchor.tx,
          anchored_at: new Date(anchor.anchoredAt * 1000).toISOString(),
        })
        .eq("id", r.id);
      if (updateError) throw new Error(`Anchored in ${anchor.tx} but not recorded: ${updateError.message}`);
      result.anchored++;
    } catch (e) {
      // The price is the network's, not this report's: the rest would be
      // quoted the same, so leave them all for the next run.
      if (e instanceof FeeOverLimitError) {
        result.anchorSkipped = `${e.message}. Trying again next run.`;
        break;
      }
      result.anchorErrors.push({ hash: r.report_hash, error: String(e).slice(0, 300) });
    }
  }
  return result;
}
