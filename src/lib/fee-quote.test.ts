import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Account,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  type rpc,
} from "@stellar/stellar-sdk";
import { priceTransaction } from "./fee-quote.ts";

const tx = () =>
  new TransactionBuilder(new Account(Keypair.random().publicKey(), "1"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo: 1000 }))
    .setSorobanData(new SorobanDataBuilder().build())
    .setTimeout(60)
    .build();

const serverQuoting = (resourceFee: string) =>
  ({
    simulateTransaction: async () => ({
      _parsed: true,
      id: "1",
      latestLedger: 1,
      events: [],
      minResourceFee: resourceFee,
      transactionData: new SorobanDataBuilder().setResourceFee(resourceFee),
    }),
  }) as unknown as rpc.Server;

test("the price is what the built transaction bids", async () => {
  const { fee, build } = await priceTransaction(serverQuoting("418562"), tx());
  assert.equal(fee, 418_662n);
  assert.equal(BigInt(build().fee), fee);
});

test("a price too high to build at all is still a price, not an error", async () => {
  // 22 Dec 2026, one report anchor on Testnet. A transaction's fee stops at 429 XLM.
  const { fee, build } = await priceTransaction(serverQuoting("207638087040"), tx());
  assert.equal(fee, 207_638_087_140n);
  assert.throws(build, /uint32/);
});

test("a failed simulation is an error", async () => {
  const server = { simulateTransaction: async () => ({ error: "HostError: no" }) } as unknown as rpc.Server;
  await assert.rejects(priceTransaction(server, tx()), /HostError: no/);
});
