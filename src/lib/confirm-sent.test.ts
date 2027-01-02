import assert from "node:assert/strict";
import test from "node:test";
import { NotConfirmedError, sendAndConfirm } from "./confirm-sent.ts";

const HASH = "ab".repeat(32);

/** An assembled transaction that is accepted, then ends with `status`. */
const ending = (status?: string) => ({
  signAndSend: async ({ watcher }: { watcher: { onSubmitted: (r?: { hash: string }) => void } }) => {
    watcher.onSubmitted({ hash: HASH });
    return { sendTransactionResponse: { hash: HASH }, getTransactionResponse: { status } };
  },
});

test("a successful transaction returns its hash", async () => {
  assert.deepEqual(await sendAndConfirm(ending("SUCCESS")), { hash: HASH });
});

test("a transaction that failed on Stellar is not a success", async () => {
  await assert.rejects(sendAndConfirm(ending("FAILED")), (e) =>
    e instanceof NotConfirmedError && e.outcome === "failed" && e.hash === HASH);
});

test("a missing or unfinished status is unknown, never success", async () => {
  for (const status of [undefined, "NOT_FOUND"]) {
    await assert.rejects(sendAndConfirm(ending(status)), (e) =>
      e instanceof NotConfirmedError && e.outcome === "unknown" && e.hash === HASH);
  }
});

test("losing the connection after sending is unknown, and keeps the hash", async () => {
  await assert.rejects(
    sendAndConfirm({
      signAndSend: async ({ watcher }) => {
        watcher.onSubmitted({ hash: HASH });
        throw new Error("fetch failed");
      },
    }),
    (e) => e instanceof NotConfirmedError && e.outcome === "unknown" && e.hash === HASH,
  );
});

test("an error before sending is passed on unchanged", async () => {
  const declined = new Error("You rejected the signature request");
  await assert.rejects(
    sendAndConfirm({ signAndSend: async () => { throw declined; } }),
    (e) => e === declined,
  );
  await assert.rejects(sendAndConfirm({}), /cannot be signed and sent/);
});
