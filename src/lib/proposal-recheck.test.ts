import assert from "node:assert/strict";
import test from "node:test";
import { ProposalChangedError, whileProposalOpen } from "./proposal-recheck.ts";

type Open = { id: number } | null | undefined | Error;

/** Runs an action against a sequence of reads, recording what happened. */
async function attempt(shownId: number, reads: Open[]) {
  const log: string[] = [];
  const readOpen = async () => {
    log.push("read");
    const next = reads.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  const signer = {
    publicKey: "G",
    signTransaction: async (xdr: string) => {
      log.push("sign");
      return { signedTxXdr: `signed ${xdr}` };
    },
  };
  let error: unknown;
  let result: unknown;
  try {
    result = await whileProposalOpen(shownId, readOpen, signer, async (s) => {
      assert.equal(s.publicKey, "G");
      const signed = await s.signTransaction("tx");
      log.push("send");
      return signed;
    });
  } catch (e) {
    error = e;
  }
  return { log, error, result };
}

test("the same proposal is signed and sent, and the signature is unchanged", async () => {
  const r = await attempt(4, [{ id: 4 }, { id: 4 }]);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.log, ["read", "sign", "read", "send"]);
  assert.deepEqual(r.result, { signedTxXdr: "signed tx" });
});

test("a proposal replaced since the page loaded never reaches the wallet", async () => {
  const r = await attempt(4, [{ id: 5 }]);
  assert.ok(r.error instanceof ProposalChangedError);
  assert.match(r.error.message, /Proposal 4 was replaced by proposal 5/);
  assert.deepEqual(r.log, ["read"]);
});

test("a proposal replaced while the wallet was open is not sent", async () => {
  const r = await attempt(4, [{ id: 4 }, { id: 5 }]);
  assert.ok(r.error instanceof ProposalChangedError);
  assert.deepEqual(r.log, ["read", "sign", "read"]);
});

test("a proposal that is gone stops the action", async () => {
  for (const gone of [null, undefined]) {
    const r = await attempt(4, [gone]);
    assert.ok(r.error instanceof ProposalChangedError);
    assert.match(r.error.message, /no longer open/);
    assert.deepEqual(r.log, ["read"]);
  }
});

test("a failed read stops the action instead of passing", async () => {
  const before = await attempt(4, [new Error("rpc down")]);
  assert.match(String(before.error), /Couldn't check/);
  assert.deepEqual(before.log, ["read"]);
  const after = await attempt(4, [{ id: 4 }, new Error("rpc down")]);
  assert.match(String(after.error), /Couldn't check/);
  assert.deepEqual(after.log, ["read", "sign", "read"]);
});
