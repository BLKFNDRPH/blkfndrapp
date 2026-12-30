import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { getProjectByVault } from "@/lib/data/projects";
import { canonicalHash } from "@/lib/canonical-json";
import { listingInput } from "@/lib/risk/inputs";

/**
 * Public reads of stored risk reports.
 *
 * The table is server-only, so reads go through the service client; what the
 * caller may see is decided here instead, by the listing: a report is served
 * only when the caller can see the listing for its vault (RLS on projects,
 * through getProjectByVault with the caller's session). A hidden listing's
 * report answers as if it did not exist.
 */

export interface StoredRiskReport {
  hash: string;
  vault: string;
  projectId: string;
  score: number;
  band: string;
  generatedAt: string;
  /** The canonical bytes, exactly as hashed. */
  json: string;
  anchor: { contract: string; seq: number; tx: string; anchoredAt: string } | null;
}

const COLUMNS =
  "report_hash, vault_address, project_id, score, band, generated_at, report_json, anchor_contract, anchor_seq, anchor_tx, anchored_at";

type Row = {
  report_hash: string;
  vault_address: string;
  project_id: string;
  score: number;
  band: string;
  generated_at: string;
  report_json: string;
  anchor_contract: string | null;
  anchor_seq: number | null;
  anchor_tx: string | null;
  anchored_at: string | null;
};

function toStored(row: Row): StoredRiskReport {
  return {
    hash: row.report_hash,
    vault: row.vault_address,
    projectId: row.project_id,
    score: row.score,
    band: row.band,
    generatedAt: row.generated_at,
    json: row.report_json,
    anchor:
      row.anchor_tx && row.anchor_contract && row.anchor_seq !== null && row.anchored_at
        ? { contract: row.anchor_contract, seq: row.anchor_seq, tx: row.anchor_tx, anchoredAt: row.anchored_at }
        : null,
  };
}

/**
 * Fill in a report's anchor from the registry's own event, when the pipeline
 * did not: its database write was lost, or it could only note that the hash was
 * already there ("recovered", with no transaction). A report the pipeline did
 * record is left alone, and so is an anchor for a hash that is not ours.
 */
export async function syncReportAnchor(anchor: {
  contract: string;
  vault: string;
  hash: string;
  seq: number;
  tx: string | null;
  /** Epoch seconds. */
  anchoredAt: number;
}): Promise<void> {
  if (!anchor.tx) return;
  const { error } = await createAdminClient()
    .from("risk_reports")
    .update({
      anchor_contract: anchor.contract,
      anchor_seq: anchor.seq,
      anchor_tx: anchor.tx,
      anchored_at: new Date(anchor.anchoredAt * 1000).toISOString(),
    })
    .eq("report_hash", anchor.hash)
    .eq("vault_address", anchor.vault)
    .or("anchor_tx.is.null,anchor_tx.eq.recovered");
  if (error) throw new Error(`Could not record the anchor of ${anchor.hash}: ${error.message}`);
}

async function visible(vault: string): Promise<boolean> {
  return (await getProjectByVault(vault)) !== undefined;
}

export async function getRiskReportByHash(hash: string): Promise<StoredRiskReport | null> {
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const { data, error } = await createAdminClient()
    .from("risk_reports")
    .select(COLUMNS)
    .eq("report_hash", hash)
    .maybeSingle();
  if (error) throw new Error(`Could not read risk report: ${error.message}`);
  if (!data || !(await visible(data.vault_address))) return null;
  return toStored(data);
}

/**
 * A vault's reports, newest first, with the hash of its listing as it reads
 * now: when that differs from the latest report's `inputs.listing`, the report
 * was written from an earlier version of the listing and a re-run is due.
 * Null when the caller cannot see the listing.
 */
export async function getRiskReportsForVault(
  vault: string,
  limit = 20,
): Promise<{ reports: StoredRiskReport[]; listingHash: string } | null> {
  if (!/^C[A-Z2-7]{55}$/.test(vault)) return null;
  const project = await getProjectByVault(vault);
  if (!project) return null;
  const { data, error } = await createAdminClient()
    .from("risk_reports")
    .select(COLUMNS)
    .eq("vault_address", vault)
    .order("generated_at", { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 100));
  if (error) throw new Error(`Could not read risk reports: ${error.message}`);
  return { reports: (data ?? []).map(toStored), listingHash: canonicalHash(listingInput(project)) };
}
