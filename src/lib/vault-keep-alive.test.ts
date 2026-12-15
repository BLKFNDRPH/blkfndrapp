import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { isOpenForFunding, vaultEntries, type VaultRow } from "./vault-keep-alive.ts";

const VAULT = "CCY65TPWXDJ5BHLCM5324NZL7TUXP746B53G6YDKEJ7GG2ZNFSAWKH2X";
const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const now = new Date("2026-12-15T16:00:00Z");
const row = (over: Partial<VaultRow>): VaultRow => ({
  vault_address: VAULT,
  status: "raising",
  currency: "USDC",
  funding_deadline: "2026-12-30T11:59:00Z",
  ...over,
});

test("only vaults still raising before their deadline are kept", () => {
  assert.equal(isOpenForFunding(row({}), now), true);
  assert.equal(isOpenForFunding(row({ funding_deadline: null }), now), true);
  assert.equal(isOpenForFunding(row({ funding_deadline: "2026-12-15T15:59:59Z" }), now), false);
  for (const status of ["funded", "failed", "refunding", "completed", null]) {
    assert.equal(isOpenForFunding(row({ status }), now), false, String(status));
  }
  assert.equal(isOpenForFunding(row({ vault_address: null }), now), false);
});

/** The contract and decoded key of a persistent contract-data ledger key. */
function describe(key: xdr.LedgerKey) {
  const d = key.contractData();
  assert.equal(d.durability().name, "persistent");
  const contract = Address.fromScAddress(d.contract()).toString();
  const k = d.key();
  return {
    contract,
    key: k.switch().name === "scvLedgerKeyContractInstance" ? "instance" : scValToNative(k),
  };
}

test("a raising vault keeps its instance, contributor list and token balance", () => {
  const entries = vaultEntries(VAULT, "project 9 vault", USDC);
  assert.deepEqual(
    entries.map((e) => [e.label, describe(e.key)]),
    [
      ["project 9 vault instance", { contract: VAULT, key: "instance" }],
      ["project 9 vault contributor list", { contract: VAULT, key: ["Contributors"] }],
      ["project 9 vault token balance", { contract: USDC, key: ["Balance", VAULT] }],
    ],
  );
});

test("instance and token balance keys are byte-identical to the ones a real stake restored", () => {
  // Copied from the read-write footprint of the 15 Dec 2026 stake on Testnet
  // (tx b8378ba0…), where both were archived and restored at the staker's cost.
  const fromChain = {
    instance: "AAAABgAAAAGx7s32uNPQnWJnd643K/zpd/+eD3ZvYGoifmNrLSyBZQAAABQAAAAB",
    balance:
      "AAAABgAAAAFQRc1ewHKado/VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQAAABAAAAABAAAAAgAAAA8AAAAHQmFsYW5jZQAAAAASAAAAAbHuzfa409CdYmd3rjcr/Ol3/54Pdm9gaiJ+Y2stLIFlAAAAAQ==",
  };
  const [instance, , balance] = vaultEntries(VAULT, "v", USDC);
  assert.equal(instance.key.toXDR("base64"), fromChain.instance);
  assert.equal(balance.key.toXDR("base64"), fromChain.balance);
});

test("without a configured token the balance entry is left out, the rest kept", () => {
  assert.deepEqual(
    vaultEntries(VAULT, "v", null).map((e) => e.label),
    ["v instance", "v contributor list"],
  );
});
