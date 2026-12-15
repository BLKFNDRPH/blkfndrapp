import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { signSession, verifySession } from "./session.ts";
import { buildStellarToml } from "./toml.ts";

const secret = "x".repeat(48);
const iss = "https://blkfndr.com";
const sub = Keypair.random().publicKey();

test("a session names the wallet address and verifies with the same secret", () => {
  const { token, claims } = signSession(secret, { iss, sub });
  assert.equal(claims.sub, sub);
  assert.ok(claims.jti);
  assert.ok(claims.exp > claims.iat);
  assert.deepEqual(verifySession(secret, token, { iss }), claims);
});

test("expired, wrong-secret, wrong-issuer and tampered sessions are rejected", () => {
  const now = 1_800_000_000;
  const { token } = signSession(secret, { iss, sub, now, ttl: 60 });
  assert.equal(verifySession(secret, token, { iss, now: now + 61 }), null);
  assert.equal(verifySession("y".repeat(48), token, { iss, now }), null);
  assert.equal(verifySession(secret, token, { iss: "https://evil.example", now }), null);

  const [h, , s] = token.split(".");
  const other = Buffer.from(JSON.stringify({ iss, sub: Keypair.random().publicKey(), iat: now, exp: now + 60, jti: "a" })).toString("base64url");
  assert.equal(verifySession(secret, `${h}.${other}.${s}`, { iss, now }), null);
  assert.equal(verifySession(secret, "garbage", { iss, now }), null);
  assert.equal(verifySession(secret, undefined, { iss, now }), null);
});

test("alg:none and other algorithms are refused even with a valid-looking body", () => {
  const now = 1_800_000_000;
  const body = Buffer.from(JSON.stringify({ iss, sub, iat: now, exp: now + 60, jti: "a" })).toString("base64url");
  const none = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  assert.equal(verifySession(secret, `${none}.${body}.`, { iss, now }), null);
  const hs512 = Buffer.from(JSON.stringify({ alg: "HS512", typ: "JWT" })).toString("base64url");
  const sig = createHmac("sha256", secret).update(`${hs512}.${body}`).digest("base64url");
  assert.equal(verifySession(secret, `${hs512}.${body}.${sig}`, { iss, now }), null);
});

test("a short secret is refused", () => {
  assert.throws(() => signSession("short", { iss, sub }));
});

test("stellar.toml lists Testnet, the SEP-10 endpoint and the signing PUBLIC key only", () => {
  const signing = Keypair.random();
  const toml = buildStellarToml({
    networkPassphrase: "Test SDF Network ; September 2015",
    webAuthEndpoint: "https://blkfndr.com/api/auth/sep10",
    signingKey: signing.publicKey(),
    orgUrl: "https://blkfndr.com",
    horizonUrl: "https://horizon-testnet.stellar.org",
    networkName: "Testnet",
  });
  assert.match(toml, /^# Blkfndr stellar\.toml \(SEP-1\)\. Testnet\.$/m);
  assert.match(toml, /^NETWORK_PASSPHRASE = "Test SDF Network ; September 2015"$/m);
  assert.match(toml, /^WEB_AUTH_ENDPOINT = "https:\/\/blkfndr\.com\/api\/auth\/sep10"$/m);
  assert.match(toml, new RegExp(`^SIGNING_KEY = "${signing.publicKey()}"$`, "m"));
  // Key isolation: the signing key is not presented as an account the org controls,
  // and no secret seed appears anywhere.
  assert.doesNotMatch(toml, /ACCOUNTS/);
  assert.doesNotMatch(toml, /\bS[A-Z2-7]{55}\b/);
  assert.ok(!toml.includes(signing.secret()));
});
