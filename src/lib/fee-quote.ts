import { rpc, type Transaction } from "@stellar/stellar-sdk";

/**
 * What a contract transaction would bid, read from its simulation alone.
 *
 * Not `prepareTransaction(tx).fee`: a transaction's fee is a 32-bit number of
 * stroops, about 429 XLM, and the SDK throws when the quote is higher. That is
 * exactly when a job needs to know the price, so it is priced first and built
 * only once the fee is accepted.
 */
export async function priceTransaction(
  server: Pick<rpc.Server, "simulateTransaction">,
  tx: Transaction,
): Promise<{ fee: bigint; build: () => Transaction }> {
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return {
    fee: BigInt(tx.fee) + BigInt(sim.minResourceFee),
    build: () => rpc.assembleTransaction(tx, sim).build() as Transaction,
  };
}
