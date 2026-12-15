/**
 * Which project vaults the storage keep-alive also keeps, and which of their
 * ledger entries. Pure, so it is tested without the network or the database;
 * src/lib/ttl-keeper.ts does the reading and paying.
 *
 * A vault extends its own entries by ~30 days whenever it is called, so an
 * idle one lapses. When it does, the next staker restores it inside their own
 * transaction: on 15 Dec 2026 a stake into a vault last called on 15 Oct had
 * to restore the vault's instance, its balance in the USDC contract and the
 * staker's own balance. That restore is cheap (all 16 archived entries of the
 * 8 raising vaults simulate at ~0.63 XLM together), but it lands on whoever
 * stakes first, and on 15 Dec 6 of those 8 vaults were already archived.
 * (Most of that stake's 42.46 XLM fee was rent on the 48 KB vault code, which
 * the shared keep-alive covers when it runs.)
 *
 * So while a vault is still raising, the platform pays to keep the entries
 * every stake into it touches. A vault that has stopped raising is left to its
 * own calls, as before: funded vaults are called on every vote and release,
 * and a failed raise has no new stakers to charge.
 */
import { Address, xdr } from "@stellar/stellar-sdk";

export interface VaultRow {
  vault_address: string | null;
  status: string | null;
  currency: string | null;
  funding_deadline: string | null;
}

/**
 * Still taking stakes: the indexer says "raising" and the deadline has not
 * passed. A raising vault past its deadline is a failed raise the indexer has
 * not caught up with yet. No deadline at all is treated as open.
 */
export function isOpenForFunding(row: VaultRow, now: Date): boolean {
  if (row.status !== "raising" || !row.vault_address) return false;
  if (!row.funding_deadline) return true;
  const deadline = Date.parse(row.funding_deadline);
  return Number.isNaN(deadline) || deadline > now.getTime();
}

/** A persistent contract-data key. */
export function persistentKey(contractId: string, key: xdr.ScVal): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(),
      key,
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
}

/** A unit variant of a #[contracttype] enum, as the contract encodes it: Vec[Symbol]. */
const unitKey = (name: string) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)]);

export interface VaultEntry {
  label: string;
  key: xdr.LedgerKey;
}

/**
 * The entries every stake into this vault touches, apart from the staker's
 * own balance (theirs to keep, and restored only by their own next call):
 *
 * - the vault instance (state, terms, largest stakes, contributor count);
 * - `DataKey::Contributors`, the list each first-time staker is added to;
 * - the vault's balance in its currency's token contract, when the token is
 *   known.
 *
 * An entry that does not exist yet (no contributors so far) is simply not
 * found by the read and is skipped there.
 */
export function vaultEntries(
  vault: string,
  name: string,
  tokenId: string | null,
): VaultEntry[] {
  const entries: VaultEntry[] = [
    {
      label: `${name} instance`,
      key: xdr.LedgerKey.contractData(
        new xdr.LedgerKeyContractData({
          contract: new Address(vault).toScAddress(),
          key: xdr.ScVal.scvLedgerKeyContractInstance(),
          durability: xdr.ContractDataDurability.persistent(),
        }),
      ),
    },
    { label: `${name} contributor list`, key: persistentKey(vault, unitKey("Contributors")) },
  ];
  if (tokenId) {
    entries.push({
      label: `${name} token balance`,
      key: persistentKey(
        tokenId,
        xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), new Address(vault).toScVal()]),
      ),
    });
  }
  return entries;
}
