import { EXPLORER_BASE, EXPLORER_EXPLAINER } from "@/lib/network";

/** The card's latest transaction, kept on screen because a toast disappears. */
export interface LastTransactionState {
  title: string;
  hash: string;
  ok: boolean;
}

export function LastTransaction({ tx }: { tx: LastTransactionState | null }) {
  if (!tx) return null;
  return (
    <p className={`text-sm ${tx.ok ? "text-muted-foreground" : "text-amber-500"}`}>
      {tx.title}.{" "}
      <a
        href={`${EXPLORER_BASE}/tx/${tx.hash}`}
        target="_blank"
        rel="noopener noreferrer"
        title={EXPLORER_EXPLAINER}
        className="underline"
      >
        View on Stellar Expert
      </a>
    </p>
  );
}
