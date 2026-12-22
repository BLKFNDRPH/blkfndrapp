import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_KEEP_ALIVE_MAX_FEE_XLM,
  DEFAULT_MAX_ANCHOR_FEE_XLM,
  FeeOverLimitError,
  MAX_TRANSACTION_FEE,
  feeLimitStroops,
  formatXlm,
  spendWithin,
} from "./fee-limit.ts";

test("a limit is read as XLM", () => {
  assert.equal(feeLimitStroops("2", "1"), 20_000_000n);
  assert.equal(feeLimitStroops(" 0.5 ", "1"), 5_000_000n);
  assert.equal(feeLimitStroops("0.0000001", "1"), 1n);
  assert.equal(feeLimitStroops("0", "1"), 0n);
});

test("an unset or mistyped limit is the default, never no limit", () => {
  for (const raw of [undefined, "", "  ", "-1", "1e9", "Infinity", "NaN", "1,000", "10 XLM", "0.00000001", "."]) {
    assert.equal(feeLimitStroops(raw, "1"), 10_000_000n, String(raw));
  }
  assert.equal(feeLimitStroops(undefined, DEFAULT_MAX_ANCHOR_FEE_XLM), 10_000_000n);
  assert.equal(feeLimitStroops(undefined, DEFAULT_KEEP_ALIVE_MAX_FEE_XLM), 500_000_000n);
});

test("the error names the price and the limit", () => {
  assert.equal(formatXlm(418_662n), "0.0418662");
  assert.equal(formatXlm(10_000_000n), "1");
  const e = new FeeOverLimitError("An anchor", 204_980_458_013n, 10_000_000n);
  assert.equal(e.message, "An anchor would cost up to 20498.0458013 XLM, over the limit of 1 XLM");
  assert.ok(e instanceof FeeOverLimitError);
});

/** Each item costs its own number; a batch costs their sum. */
function network(charged = (fee: bigint) => fee) {
  const sent: bigint[][] = [];
  const quote = async (batch: bigint[]) => {
    const fee = batch.reduce((a, b) => a + b, 0n);
    return {
      fee,
      send: async () => {
        sent.push(batch);
        return charged(fee);
      },
    };
  };
  return { sent, quote };
}

test("work inside the budget is sent as it was batched", async () => {
  const n = network();
  const r = await spendWithin([[3n, 2n], [4n]], 9n, n.quote);
  assert.deepEqual(n.sent, [[3n, 2n], [4n]]);
  assert.deepEqual(r, { done: [3n, 2n, 4n], overLimit: [], spent: 9n });
});

test("nothing is sent when every price is over the budget", async () => {
  const n = network();
  const r = await spendWithin([[300n, 200n], [400n]], 100n, n.quote);
  assert.deepEqual(n.sent, []);
  assert.equal(r.spent, 0n);
  assert.deepEqual(r.overLimit.map((o) => o.fee), [300n, 200n, 400n]);
});

test("one costly entry does not hold back the cheap ones in its batch", async () => {
  const n = network();
  const r = await spendWithin([[500n, 1n, 2n, 3n]], 10n, n.quote);
  assert.deepEqual(r.done, [1n, 2n, 3n]);
  assert.deepEqual(r.overLimit, [{ item: 500n, fee: 500n }]);
  assert.equal(r.spent, 6n);
});

test("the budget is for the whole run, counted in what was charged", async () => {
  // Bids of 6 each, charged 4: the second fits only because of the refund.
  const refunded = network(() => 4n);
  assert.equal((await spendWithin([[6n], [6n]], 10n, refunded.quote)).done.length, 2);
  const full = network();
  const r = await spendWithin([[6n], [6n]], 10n, full.quote);
  assert.equal(r.done.length, 1);
  assert.equal(r.overLimit.length, 1);
});

test("a transaction the network cannot take is never sent, whatever the budget", async () => {
  const n = network();
  const r = await spendWithin([[MAX_TRANSACTION_FEE + 1n], [MAX_TRANSACTION_FEE]], MAX_TRANSACTION_FEE * 10n, n.quote);
  assert.deepEqual(r.done, [MAX_TRANSACTION_FEE]);
  assert.equal(r.overLimit.length, 1);
});

test("a budget of 0 sends nothing, and no work is no quote", async () => {
  const n = network();
  assert.deepEqual((await spendWithin([[1n]], 0n, n.quote)).done, []);
  await spendWithin([[]], 5n, async () => assert.fail("quoted an empty batch"));
});
