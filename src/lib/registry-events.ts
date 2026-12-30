/**
 * The registry events the indexer reads, as stored in contract_events.
 *
 * ANCHOR/RECORDED (blkfndr-report-anchor), its third topic first:
 *   [vault, seq, report_hash, schema_version, attestor, anchored_at]
 * IDENTITY/ATTEST (blkfndr-identity): [wallet, kyc_hash]
 * IDENTITY/REVOKE: the wallet alone, not in a list.
 *
 * Self-contained so node --test can load it.
 */

export interface AnchorEvent {
  vault: string;
  seq: number;
  /** Lower-case hex. */
  hash: string;
  schemaVersion: number;
  attestor: string;
  /** Epoch seconds. */
  anchoredAt: number;
}

/** An ANCHOR/RECORDED payload, or null when it is not one. */
export function parseAnchorEvent(payload: unknown): AnchorEvent | null {
  if (!Array.isArray(payload) || payload.length < 6) return null;
  const [vault, seq, hash, schemaVersion, attestor, anchoredAt] = payload;
  const parsed = {
    vault: String(vault),
    seq: Number(seq),
    hash: String(hash),
    schemaVersion: Number(schemaVersion),
    attestor: String(attestor),
    anchoredAt: Number(anchoredAt),
  };
  const whole = [parsed.seq, parsed.schemaVersion, parsed.anchoredAt].every(
    (n) => Number.isSafeInteger(n) && n >= 0,
  );
  if (!whole || !/^C[A-Z2-7]{55}$/.test(parsed.vault) || !/^[0-9a-f]{64}$/.test(parsed.hash)) return null;
  return parsed;
}

/** An identity event as contract_events returns it. */
export interface IdentityEventRow {
  topic2: string;
  ledger_closed_at: string | null;
}

/**
 * When the attestation that stands now was recorded, from a wallet's identity
 * events, newest first. Null when none is indexed or the newest is a revoke.
 */
export function attestedSince(rows: readonly IdentityEventRow[]): string | null {
  const latest = rows.find((r) => r.topic2 === "ATTEST" || r.topic2 === "REVOKE");
  return latest?.topic2 === "ATTEST" ? latest.ledger_closed_at : null;
}
