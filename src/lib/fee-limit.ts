/**
 * Limits on what the scheduled jobs pay the network in fees.
 *
 * Soroban's storage rent is not a fixed price: it climbs steeply once the
 * network holds more than its target. On 22 Dec 2026 Testnet was 2% over, rent
 * was about 274 times its price at the target, and one report anchor that had
 * cost 0.04 XLM in November was quoted at about 20,500 XLM. The protocol stops
 * one transaction at about 429 XLM, which is still far more than any of these
 * jobs should pay, and a job that runs every hour can pay it again and again.
 *
 * So a job compares the fee it would bid with a limit before it signs, leaves
 * the work undone when the fee is over, and tries again on its next run.
 *
 * Self-contained so node --test can load it.
 */

const STROOPS_PER_XLM = 10_000_000n;

/** A transaction's fee is a 32-bit number of stroops: about 429 XLM. */
export const MAX_TRANSACTION_FEE = 4_294_967_295n;

/** Most one report anchor may cost. RISK_MAX_ANCHOR_FEE_XLM overrides. */
export const DEFAULT_MAX_ANCHOR_FEE_XLM = "1";

/** Most one keep-alive run may spend. KEEP_ALIVE_MAX_FEE_XLM overrides. */
export const DEFAULT_KEEP_ALIVE_MAX_FEE_XLM = "50";

function parseXlm(raw: string): bigint | null {
  const m = /^(\d{1,12})(?:\.(\d{1,7}))?$/.exec(raw.trim());
  return m ? BigInt(m[1]) * STROOPS_PER_XLM + BigInt((m[2] ?? "").padEnd(7, "0")) : null;
}

/**
 * A limit written in XLM, in stroops. Unset, or anything that is not a plain
 * amount, is the fallback: a typo must not take the limit off. 0 pays nothing.
 */
export function feeLimitStroops(raw: string | undefined, fallbackXlm: string): bigint {
  return parseXlm(raw ?? "") ?? parseXlm(fallbackXlm)!;
}

/** Stroops as XLM for a message: "0.0418662", "20498.0458". */
export function formatXlm(stroops: bigint): string {
  const whole = stroops / STROOPS_PER_XLM;
  const fraction = (stroops % STROOPS_PER_XLM).toString().padStart(7, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

/** Thrown before anything is signed, when a transaction would cost too much. */
export class FeeOverLimitError extends Error {
  readonly fee: bigint;
  readonly limit: bigint;

  constructor(what: string, fee: bigint, limit: bigint) {
    super(`${what} would cost up to ${formatXlm(fee)} XLM, over the limit of ${formatXlm(limit)} XLM`);
    this.name = "FeeOverLimitError";
    this.fee = fee;
    this.limit = limit;
  }
}

export interface Quote {
  /** The most the transaction can be charged, in stroops. */
  fee: bigint;
  /** Sign and send it. Resolves to the fee actually charged. */
  send: () => Promise<bigint>;
}

export interface BudgetResult<T> {
  done: T[];
  /** Left for a later run, each with what it was quoted on its own. */
  overLimit: { item: T; fee: bigint }[];
  /** Charged, in stroops. */
  spent: bigint;
}

/**
 * Send batches of work while their fees fit in `budget`. A batch that does not
 * fit is split in half and quoted again, so one costly entry does not hold
 * back the cheap ones that happened to share its transaction.
 */
export async function spendWithin<T>(
  batches: T[][],
  budget: bigint,
  quote: (batch: T[]) => Promise<Quote>,
): Promise<BudgetResult<T>> {
  const result: BudgetResult<T> = { done: [], overLimit: [], spent: 0n };
  const queue = batches.filter((b) => b.length > 0);
  while (queue.length > 0) {
    const batch = queue.shift()!;
    const { fee, send } = await quote(batch);
    if (fee <= budget - result.spent && fee <= MAX_TRANSACTION_FEE) {
      result.spent += await send();
      result.done.push(...batch);
    } else if (batch.length > 1) {
      const half = Math.ceil(batch.length / 2);
      queue.unshift(batch.slice(0, half), batch.slice(half));
    } else {
      result.overLimit.push({ item: batch[0], fee });
    }
  }
  return result;
}
