/**
 * Browser side of SEP-10 wallet sign-in, kept free of React, Next and the
 * wallet library so it can be tested under node --test. The component passes
 * in the wallet functions (Freighter today) and fetch.
 *
 * Flow: find the wallet -> check its network -> GET a challenge for the
 * address -> the wallet signs the challenge transaction -> POST it back. The
 * server answers with the httpOnly session cookie; no token reaches this code.
 *
 * Every failure ends as one named code with one sentence that says the fix.
 * Signing a SEP-10 challenge moves nothing: the transaction has sequence 0
 * and is never submitted to the network.
 */

export type WalletSignInFailure =
  | "wallet-missing"
  | "rejected"
  | "wrong-network"
  | "locked"
  | "expired"
  | "server";

export interface WalletSignInDeps {
  /** "Testnet" or "Mainnet": the network this app runs on. */
  networkName: string;
  /** The other one, for the wrong-network sentence. */
  otherNetworkName: string;
  networkPassphrase: string;
  /** Connects to the wallet and returns its address, or a failure code. */
  connect: () => Promise<
    { ok: true; address: string } | { ok: false; code: "not-detected" | "declined" | "locked" | "wrong-network" | "unavailable" }
  >;
  /** The passphrase the wallet is set to, or null if it won't say. */
  walletPassphrase: () => Promise<string | null>;
  signTransaction: (
    xdr: string,
    opts: { networkPassphrase: string; address: string },
  ) => Promise<{ signedTxXdr?: string; signerAddress?: string; error?: { code?: number; message?: string } }>;
  fetch: typeof fetch;
  /** Path of the SEP-10 endpoint, same origin. */
  endpoint?: string;
}

export function walletSignInMessages(networkName: string, otherNetworkName: string): Record<WalletSignInFailure, string> {
  return {
    "wallet-missing":
      "No Stellar wallet found. Install the Freighter browser extension (freighter.app), create or import an account, then press Sign in again.",
    rejected: "You turned down the sign-in request in your wallet. Nothing was signed or moved. Press Sign in and approve it to continue.",
    "wrong-network": `Your wallet is set to ${otherNetworkName}. Open Freighter, switch the network to ${networkName}, then press Sign in again.`,
    locked: "Your wallet is locked or has no account chosen. Unlock Freighter, pick an account, then press Sign in again.",
    expired: "The sign-in request timed out before it was signed. Press Sign in to get a fresh one.",
    server: "We couldn't finish signing you in (our side, not yours). Nothing was moved. Try again in a moment.",
  };
}

export class WalletSignInError extends Error {
  code: WalletSignInFailure;
  constructor(code: WalletSignInFailure, message: string) {
    super(message);
    this.name = "WalletSignInError";
    this.code = code;
  }
}

function isDecline(error: { code?: number; message?: string }): boolean {
  if (error.code === -4) return true;
  const text = (error.message ?? "").toLowerCase();
  return text.includes("declin") || text.includes("reject") || text.includes("denied");
}

/** Runs the SEP-10 sign-in and returns the signed-in address. Throws WalletSignInError. */
export async function signInWithWallet(deps: WalletSignInDeps): Promise<string> {
  const messages = walletSignInMessages(deps.networkName, deps.otherNetworkName);
  const fail = (code: WalletSignInFailure) => new WalletSignInError(code, messages[code]);
  const endpoint = deps.endpoint ?? "/api/auth/sep10";

  const connected = await deps.connect();
  if (!connected.ok) {
    switch (connected.code) {
      case "not-detected":
        throw fail("wallet-missing");
      case "declined":
        throw fail("rejected");
      case "locked":
        throw fail("locked");
      case "wrong-network":
        throw fail("wrong-network");
      default:
        throw fail("locked");
    }
  }
  const address = connected.address;

  // Checked before anything is signed. A wallet that won't say is let through;
  // the server rejects a challenge signed for another network anyway.
  const walletPassphrase = await deps.walletPassphrase();
  if (walletPassphrase && walletPassphrase !== deps.networkPassphrase) throw fail("wrong-network");

  let challenge: { transaction?: string; network_passphrase?: string };
  try {
    const res = await deps.fetch(`${endpoint}?account=${encodeURIComponent(address)}`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(String(res.status));
    challenge = await res.json();
  } catch {
    throw fail("server");
  }
  if (!challenge.transaction || challenge.network_passphrase !== deps.networkPassphrase) throw fail("server");

  let signed: Awaited<ReturnType<WalletSignInDeps["signTransaction"]>>;
  try {
    signed = await deps.signTransaction(challenge.transaction, {
      networkPassphrase: deps.networkPassphrase,
      address,
    });
  } catch (err) {
    throw fail(isDecline({ message: err instanceof Error ? err.message : String(err) }) ? "rejected" : "locked");
  }
  if (signed.error) throw fail(isDecline(signed.error) ? "rejected" : "locked");
  if (!signed.signedTxXdr) throw fail("rejected");

  let verify: Response;
  try {
    verify = await deps.fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transaction: signed.signedTxXdr }),
      credentials: "same-origin",
    });
  } catch {
    throw fail("server");
  }
  const body = (await verify.json().catch(() => ({}))) as { account?: string; code?: string };
  if (!verify.ok) {
    if (body.code === "expired") throw fail("expired");
    throw fail("server");
  }
  if (body.account !== address) throw fail("server");
  return address;
}

/** Ends the wallet session in this browser. */
export async function signOutWallet(fetchFn: typeof fetch, endpoint = "/api/auth/sep10/session"): Promise<void> {
  const res = await fetchFn(endpoint, { method: "DELETE", credentials: "same-origin" });
  // A refused or failed DELETE leaves the session cookie in place: do not report "signed out".
  if (!res.ok) throw new WalletSignInError("server", "We couldn't sign you out. Check your connection and try again.");
}
