/**
 * Send a transaction and report success only if Stellar says it succeeded.
 *
 * The SDK's signAndSend resolves as soon as the transaction has been processed,
 * whether it succeeded or failed, so awaiting it is not proof of anything. And
 * when the wait itself breaks, the transaction may still land, so that is
 * reported as unknown rather than as a failure.
 */

/** A transaction that reached the network without a confirmed success. */
export class NotConfirmedError extends Error {
  /** failed: processed and rejected. unknown: sent, outcome not seen. */
  outcome: "failed" | "unknown";
  hash: string;
  constructor(outcome: "failed" | "unknown", hash: string) {
    super(
      outcome === "failed"
        ? "Stellar processed this transaction but it failed, so nothing changed. The network fee may still have been charged."
        : "This transaction was sent, but Stellar hasn't confirmed it. Check it on Stellar before you try again.",
    );
    this.name = "NotConfirmedError";
    this.outcome = outcome;
    this.hash = hash;
  }
}

interface Sent {
  sendTransactionResponse?: { hash?: string };
  getTransactionResponse?: { status?: string };
}

interface Sendable {
  signAndSend?: (options: {
    watcher: { onSubmitted: (response?: { hash: string }) => void };
  }) => Promise<Sent>;
}

/** Resolves with the hash of a transaction that succeeded; throws otherwise. */
export async function sendAndConfirm(assembled: Sendable): Promise<{ hash: string }> {
  if (!assembled.signAndSend) {
    throw new Error("This transaction cannot be signed and sent.");
  }

  let hash: string | undefined;
  let sent: Sent;
  try {
    sent = await assembled.signAndSend({
      watcher: { onSubmitted: (response) => { hash = response?.hash; } },
    });
  } catch (error) {
    // Before submission it's an ordinary refusal; after, the outcome is open.
    if (hash) throw new NotConfirmedError("unknown", hash);
    throw error;
  }

  hash ??= sent.sendTransactionResponse?.hash;
  if (!hash) throw new Error("The network didn't return a transaction to check.");
  const status = sent.getTransactionResponse?.status;
  if (status === "SUCCESS") return { hash };
  throw new NotConfirmedError(status === "FAILED" ? "failed" : "unknown", hash);
}
