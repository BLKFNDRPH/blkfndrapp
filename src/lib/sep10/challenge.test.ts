import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, Networks, TransactionBuilder, WebAuth } from "@stellar/stellar-sdk";
import {
  buildChallenge,
  verifyChallenge,
  Sep10Error,
  type AccountSigners,
  type LoadAccount,
  type Sep10Config,
} from "./challenge.ts";

const server = Keypair.random();
const cfg: Sep10Config = {
  serverKeypair: server,
  networkPassphrase: Networks.TESTNET,
  homeDomain: "blkfndr.com",
  webAuthDomain: "blkfndr.com",
};
const notFound: LoadAccount = async () => null;

function sign(xdr: string, ...kps: Keypair[]): string {
  const tx = TransactionBuilder.fromXDR(xdr, cfg.networkPassphrase);
  for (const kp of kps) tx.sign(kp);
  return tx.toXDR();
}

async function rejects(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (err: unknown) => err instanceof Sep10Error && err.code === code);
}

test("the challenge follows SEP-10: seq 0, time bounds, '<home> auth' first, web_auth_domain, server-signed", () => {
  const user = Keypair.random();
  const tx = TransactionBuilder.fromXDR(buildChallenge(cfg, user.publicKey()), cfg.networkPassphrase);
  assert.ok(!("innerTransaction" in tx));
  assert.equal((tx as { sequence: string }).sequence, "0");
  assert.equal(tx.source, server.publicKey());
  const max = Number(tx.timeBounds!.maxTime);
  const min = Number(tx.timeBounds!.minTime);
  assert.equal(max - min, 15 * 60);
  const ops = (tx as unknown as { operations: Array<{ type: string; name: string; source?: string; value?: Buffer }> }).operations;
  assert.equal(ops[0].type, "manageData");
  assert.equal(ops[0].name, "blkfndr.com auth");
  assert.equal(ops[0].source, user.publicKey());
  const wad = ops.find((o) => o.name === "web_auth_domain");
  assert.ok(wad);
  assert.equal(wad.source, server.publicKey());
  assert.equal(wad.value!.toString(), "blkfndr.com");
  assert.equal(tx.signatures.length, 1);
});

test("a challenge signed by the client's own key verifies and names that address", async () => {
  const user = Keypair.random();
  const signed = sign(buildChallenge(cfg, user.publicKey()), user);
  const out = await verifyChallenge(cfg, signed, notFound);
  assert.equal(out.account, user.publicKey());
  assert.match(out.challengeHash, /^[0-9a-f]{64}$/);
  assert.ok(out.expiresAt > Date.now() / 1000);
});

test("item 4: a challenge signed by a different address is rejected", async () => {
  const user = Keypair.random();
  const other = Keypair.random();
  const signed = sign(buildChallenge(cfg, user.publicKey()), other);
  await rejects(verifyChallenge(cfg, signed, notFound), "not_signed_by_client");
});

test("item 4: an unsigned challenge is rejected", async () => {
  const user = Keypair.random();
  await rejects(verifyChallenge(cfg, buildChallenge(cfg, user.publicKey()), notFound), "not_signed_by_client");
});

test("item 4: an expired challenge is rejected", async () => {
  const user = Keypair.random();
  // Build one whose window has already closed (-1 s timeout is not allowed, so
  // backdate the clock while building).
  const realNow = Date.now;
  Date.now = () => realNow() - 16 * 60 * 1000;
  let xdr: string;
  try {
    xdr = buildChallenge(cfg, user.publicKey());
  } finally {
    Date.now = realNow;
  }
  await rejects(verifyChallenge(cfg, sign(xdr, user), notFound), "expired");
});

test("a challenge from a different server key is rejected", async () => {
  const user = Keypair.random();
  const forger = Keypair.random();
  const forged = WebAuth.buildChallengeTx(forger, user.publicKey(), "blkfndr.com", 900, Networks.TESTNET, "blkfndr.com");
  await rejects(verifyChallenge(cfg, sign(forged, user), notFound), "invalid_challenge");
});

test("a challenge for another home domain is rejected", async () => {
  const user = Keypair.random();
  const xdr = WebAuth.buildChallengeTx(server, user.publicKey(), "evil.example", 900, Networks.TESTNET, "blkfndr.com");
  await rejects(verifyChallenge(cfg, sign(xdr, user), notFound), "invalid_challenge");
});

test("a challenge with the wrong web_auth_domain is rejected", async () => {
  const user = Keypair.random();
  const xdr = WebAuth.buildChallengeTx(server, user.publicKey(), "blkfndr.com", 900, Networks.TESTNET, "evil.example");
  await rejects(verifyChallenge(cfg, sign(xdr, user), notFound), "invalid_challenge");
});

test("a challenge built for Mainnet is rejected on the server", async () => {
  const user = Keypair.random();
  const xdr = WebAuth.buildChallengeTx(server, user.publicKey(), "blkfndr.com", 900, Networks.PUBLIC, "blkfndr.com");
  const tx = TransactionBuilder.fromXDR(xdr, Networks.PUBLIC);
  tx.sign(user);
  await rejects(verifyChallenge(cfg, tx.toXDR(), notFound), "invalid_challenge");
});

test("muxed and contract addresses cannot ask for a challenge", () => {
  assert.throws(() => buildChallenge(cfg, "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAAAAAGZFQ"), Sep10Error);
  assert.throws(() => buildChallenge(cfg, "CBRUIRJXRU6NGHOSF5KMPUOFIXIANCPI43QC6JX2PKNOKD3QSAHPLINO"), Sep10Error);
  assert.throws(() => buildChallenge(cfg, "not an address"), Sep10Error);
});

test("a challenge carrying a memo is rejected", async () => {
  const user = Keypair.random();
  const xdr = WebAuth.buildChallengeTx(server, user.publicKey(), "blkfndr.com", 900, Networks.TESTNET, "blkfndr.com", "12345");
  await rejects(verifyChallenge(cfg, sign(xdr, user), notFound), "memo_not_supported");
});

test("garbage is rejected", async () => {
  await rejects(verifyChallenge(cfg, "AAAA", notFound), "invalid_challenge");
  await rejects(verifyChallenge(cfg, undefined, notFound), "invalid_challenge");
});

test("existing multisig account: MEDIUM threshold must be met by its own signers", async () => {
  const user = Keypair.random();
  const cosigner = Keypair.random();
  const stranger = Keypair.random();
  const summary: AccountSigners = {
    thresholds: { med_threshold: 2 },
    signers: [
      { key: user.publicKey(), weight: 1, type: "ed25519_public_key" },
      { key: cosigner.publicKey(), weight: 1, type: "ed25519_public_key" },
    ],
  };
  const load: LoadAccount = async () => summary;

  const challenge = buildChallenge(cfg, user.publicKey());
  await rejects(verifyChallenge(cfg, sign(challenge, user), load), "threshold_not_met");
  await rejects(verifyChallenge(cfg, sign(challenge, user, stranger), load), "not_signed_by_client");
  const ok = await verifyChallenge(cfg, sign(challenge, user, cosigner), load);
  assert.equal(ok.account, user.publicKey());
});

test("existing account whose master key was removed: the master key alone is not enough", async () => {
  const user = Keypair.random();
  const newSigner = Keypair.random();
  const load: LoadAccount = async () => ({
    thresholds: { med_threshold: 1 },
    signers: [
      { key: user.publicKey(), weight: 0, type: "ed25519_public_key" },
      { key: newSigner.publicKey(), weight: 1, type: "ed25519_public_key" },
    ],
  });
  const challenge = buildChallenge(cfg, user.publicKey());
  await assert.rejects(verifyChallenge(cfg, sign(challenge, user), load), Sep10Error);
  const ok = await verifyChallenge(cfg, sign(challenge, newSigner), load);
  assert.equal(ok.account, user.publicKey());
});

test("audit R-4: with a medium threshold of 0, a weight-0 signer still cannot sign in", async () => {
  const user = Keypair.random();
  const real = Keypair.random();
  const load: LoadAccount = async () => ({
    thresholds: { med_threshold: 0 },
    signers: [
      { key: user.publicKey(), weight: 0, type: "ed25519_public_key" },
      { key: real.publicKey(), weight: 1, type: "ed25519_public_key" },
    ],
  });
  const challenge = buildChallenge(cfg, user.publicKey());
  await assert.rejects(verifyChallenge(cfg, sign(challenge, user), load), Sep10Error);
  const ok = await verifyChallenge(cfg, sign(challenge, real), load);
  assert.equal(ok.account, user.publicKey());
});

test("audit R-4: an account with no weighted signer cannot sign in at all", async () => {
  const user = Keypair.random();
  const load: LoadAccount = async () => ({
    thresholds: { med_threshold: 0 },
    signers: [{ key: user.publicKey(), weight: 0, type: "ed25519_public_key" }],
  });
  const challenge = buildChallenge(cfg, user.publicKey());
  await rejects(verifyChallenge(cfg, sign(challenge, user), load), "threshold_not_met");
});
