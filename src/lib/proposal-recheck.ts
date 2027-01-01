/**
 * Make sure an owner signs for the proposal they were shown.
 *
 * approve and execute take no proposal id: they act on whichever proposal is
 * open when the transaction lands. An expired or carried proposal can be
 * replaced, so a page left open could approve one its owner never saw. Ids only
 * go up, so a different id means a different proposal.
 *
 * Only the contract could close this completely. What remains is a replacement
 * in the seconds between sending the transaction and the ledger accepting it.
 */

/** The open proposal is no longer the one on screen. */
export class ProposalChangedError extends Error {
  constructor(shownId: number, openId: number | null) {
    super(
      (openId === null
        ? `Proposal ${shownId} is no longer open.`
        : `Proposal ${shownId} was replaced by proposal ${openId}. Review the new one before you act on it.`) +
        " Nothing was sent.",
    );
    this.name = "ProposalChangedError";
  }
}

type SignTransaction = (xdr: string) => Promise<unknown>;

/**
 * Run a wallet action only while `shownId` is still the open proposal.
 *
 * Checked before the wallet opens, and again once it has signed but before the
 * transaction is sent, because a wallet window can sit open for minutes.
 * `readOpen` must throw when it can't read, so that a failed read stops the
 * action instead of passing for "no proposal".
 */
export async function whileProposalOpen<S extends { signTransaction?: SignTransaction }>(
  shownId: number,
  readOpen: () => Promise<{ id: number | bigint } | null | undefined>,
  signer: S,
  run: (signer: S) => Promise<unknown>,
): Promise<unknown> {
  const check = async () => {
    let open;
    try {
      open = await readOpen();
    } catch {
      throw new Error("Couldn't check that this proposal is still open. Nothing was sent. Try again.");
    }
    const openId = open ? Number(open.id) : null;
    if (openId !== shownId) throw new ProposalChangedError(shownId, openId);
  };

  const { signTransaction } = signer;
  if (!signTransaction) throw new Error("This transaction cannot be signed and sent.");

  await check();
  return run({
    ...signer,
    signTransaction: async (xdr: string) => {
      const signed = await signTransaction(xdr);
      await check();
      return signed;
    },
  });
}
