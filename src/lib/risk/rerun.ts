import "server-only";

import { runRiskPipeline } from "@/lib/risk/pipeline";
import { createRerunQueue, type RerunQueue } from "@/lib/risk/rerun-queue";
import { MAX_RERUNS_PER_PASS } from "@/lib/risk/run-plan";

/**
 * A fresh risk report for each vault whose listing changed (Sprint 2, item
 * 2.1). The indexer reports which vaults those are; its callers hand them here
 * from `after()`, so the indexer's answer does not wait on the model.
 *
 * Each re-run is the ordinary pipeline for one vault: it stores a report only
 * if an input changed, and anchors it. A re-run that fails (the model or the
 * RPC is down) is logged; the scheduled POST /api/risk-run picks the vault up
 * on its next run, since its inputs still differ from its latest report.
 */

const QUEUE = Symbol.for("blkfndr.risk.rerun");

// On globalThis, like the indexer's single-flight guard, so the route and the
// server action share one queue even if they load separate module copies.
function queue(): RerunQueue {
  const slot = globalThis as unknown as Record<symbol, RerunQueue | undefined>;
  return (slot[QUEUE] ??= createRerunQueue(async (vault) => {
    const result = await runRiskPipeline({ vault });
    const row = result.vaults[0];
    if (row?.outcome === "error") throw new Error(row.detail ?? "risk pipeline failed");
    if (row?.outcome === "written") {
      console.info(`[Risk] New report for ${vault} after a listing change: ${row.band} (${row.score}), ${row.hash}`);
    }
  }));
}

export async function rerunRiskForChangedListings(vaults: readonly string[] | undefined): Promise<void> {
  if (!vaults || vaults.length === 0) return;
  // A burst of new or changed listings is not a burst of model calls: the
  // first few run now, the scheduled run reaches the rest (audit R-2).
  if (vaults.length > MAX_RERUNS_PER_PASS) {
    console.warn(`[Risk] ${vaults.length} listings changed in one pass; re-running ${MAX_RERUNS_PER_PASS} now, the scheduled run takes the rest`);
  }
  const outcomes = await queue().enqueue(vaults.slice(0, MAX_RERUNS_PER_PASS));
  for (const o of outcomes) {
    if (!o.ok) console.warn(`[Risk] Re-run for ${o.vault} failed; the scheduled run will retry: ${o.error}`);
  }
}

/** The indexer's result, when it is a full pass that names changed listings. */
export function changedListings(result: unknown): string[] {
  const list = (result as { listingsChanged?: unknown } | null)?.listingsChanged;
  return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : [];
}
