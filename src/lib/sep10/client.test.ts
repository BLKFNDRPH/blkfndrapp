import { test } from "node:test";
import assert from "node:assert/strict";
import { signInWithWallet, signOutWallet, walletSignInMessages, WalletSignInError, type WalletSignInDeps } from "./client.ts";

const TESTNET = "Test SDF Network ; September 2015";
const MAINNET = "Public Global Stellar Network ; September 2015";
const ADDRESS = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function deps(over: Partial<WalletSignInDeps> = {}): WalletSignInDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    networkName: "Testnet",
    otherNetworkName: "Mainnet",
    networkPassphrase: TESTNET,
    connect: async () => ({ ok: true, address: ADDRESS }),
    walletPassphrase: async () => TESTNET,
    signTransaction: async (xdr) => ({ signedTxXdr: `${xdr}+signed`, signerAddress: ADDRESS }),
    fetch: (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if ((init?.method ?? "GET") === "GET") return jsonResponse({ transaction: "CHALLENGE", network_passphrase: TESTNET });
      assert.equal(JSON.parse(String(init?.body)).transaction, "CHALLENGE+signed");
      return jsonResponse({ account: ADDRESS, expires_at: 1 });
    }) as typeof fetch,
    ...over,
  };
}

async function failsWith(d: WalletSignInDeps, code: string) {
  await assert.rejects(signInWithWallet(d), (err: unknown) => {
    assert.ok(err instanceof WalletSignInError);
    assert.equal(err.code, code);
    assert.equal(err.message, walletSignInMessages("Testnet", "Mainnet")[err.code]);
    return true;
  });
}

test("happy path: challenge, wallet signs, server verifies, address returned", async () => {
  const d = deps();
  assert.equal(await signInWithWallet(d), ADDRESS);
  assert.deepEqual(d.calls, [`GET /api/auth/sep10?account=${ADDRESS}`, "POST /api/auth/sep10"]);
});

test("wallet missing is named, with the install fix, and nothing is fetched", async () => {
  const d = deps({ connect: async () => ({ ok: false, code: "not-detected" }) });
  await failsWith(d, "wallet-missing");
  assert.match(walletSignInMessages("Testnet", "Mainnet")["wallet-missing"], /Install the Freighter/);
  assert.equal(d.calls.length, 0);
});

test("rejected: declining access, or declining to sign, are both named 'rejected'", async () => {
  await failsWith(deps({ connect: async () => ({ ok: false, code: "declined" }) }), "rejected");
  await failsWith(deps({ signTransaction: async () => ({ error: { code: -4, message: "User declined" } }) }), "rejected");
  await failsWith(deps({ signTransaction: async () => { throw new Error("The user rejected this request"); } }), "rejected");
});

test("wrong network is caught before anything is signed, and says which network to switch to", async () => {
  let signed = false;
  const d = deps({ walletPassphrase: async () => MAINNET, signTransaction: async () => { signed = true; return {}; } });
  await failsWith(d, "wrong-network");
  assert.equal(signed, false);
  assert.equal(d.calls.length, 0);
  assert.match(walletSignInMessages("Testnet", "Mainnet")["wrong-network"], /switch the network to Testnet/);
});

test("a server that hands out a challenge for another network is refused", async () => {
  const d = deps({ fetch: (async () => jsonResponse({ transaction: "X", network_passphrase: MAINNET })) as typeof fetch });
  await failsWith(d, "server");
});

test("expired challenge from the server is named, server errors are ours, wrong account is refused", async () => {
  const post = (body: unknown, status: number) =>
    (async (_u: string, init?: RequestInit) =>
      (init?.method ?? "GET") === "GET"
        ? jsonResponse({ transaction: "CHALLENGE", network_passphrase: TESTNET })
        : jsonResponse(body, status)) as typeof fetch;
  await failsWith(deps({ fetch: post({ code: "expired" }, 401) }), "expired");
  await failsWith(deps({ fetch: post({ code: "not_signed_by_client" }, 400) }), "server");
  await failsWith(deps({ fetch: post({ account: "GOTHER" }, 200) }), "server");
});

test("sign-out reports failure when the server refuses, so the UI never claims a session it did not end", async () => {
  const status = (code: number) => (async () => new Response(null, { status: code })) as typeof fetch;
  await signOutWallet(status(204));
  await signOutWallet(status(200));
  for (const code of [403, 500]) {
    await assert.rejects(signOutWallet(status(code)), (err: unknown) => err instanceof WalletSignInError && err.code === "server");
  }
});
