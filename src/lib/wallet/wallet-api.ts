/**
 * The one door to the person's Stellar wallet.
 *
 * Two ways in, chosen by the person:
 *
 * - **Extension** (the default): Varial's browser extension, called directly
 *   through @stellar/freighter-api, as the app always has.
 * - **Kit**: Stellar Wallets Kit, for everything else: Varial's or LOBSTR's
 *   phone app over WalletConnect, xBull, Albedo, LOBSTR's extension, Hana and
 *   the rest. Phones have no browser extensions, so this is the only way a
 *   phone can connect at all.
 *
 * Every function here has freighter-api's shape (`{ ..., error? }`, never a
 * throw for a wallet refusal), so the connect flow, the signer and the SEP-10
 * sign-in keep their error handling unchanged whichever wallet is behind it.
 * The kit throws `{ code, message }` with the same codes (-4 is a decline), and
 * `asResult` turns that into the same envelope.
 *
 * The kit, and WalletConnect's modal with it, is large, so it is imported only
 * when someone picks "another wallet" or has picked one before. A visitor who
 * never does downloads none of it.
 */

import * as extension from "@stellar/freighter-api";
import { IS_PRACTICE_NETWORK, NETWORK_PASSPHRASE } from "@/lib/network";

/** Our own flag; the kit keeps its chosen wallet and address under its own keys. */
const MODE_KEY = "blkfndr.walletMode";

export interface WalletApiError {
  code?: number;
  message?: string;
  ext?: string[];
}

type Opts = { networkPassphrase?: string; address?: string };

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Whether the person connected through the kit rather than the extension. */
export function usingWalletKit(): boolean {
  return storage()?.getItem(MODE_KEY) === "kit";
}

/** WalletConnect needs a project id from Reown; without one it is left out. */
export function walletConnectConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID);
}

type Kit = typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit;
let kitPromise: Promise<Kit> | null = null;

function loadKit(): Promise<Kit> {
  kitPromise ??= (async () => {
    const [{ StellarWalletsKit }, { defaultModules }, { Networks }] = await Promise.all([
      import("@creit.tech/stellar-wallets-kit/sdk"),
      import("@creit.tech/stellar-wallets-kit/modules/utils"),
      import("@creit.tech/stellar-wallets-kit/types"),
    ]);
    const modules = defaultModules();
    const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;
    if (projectId) {
      const { WalletConnectModule } = await import("@creit.tech/stellar-wallets-kit/modules/wallet-connect");
      const origin = window.location.origin;
      modules.push(
        new WalletConnectModule({
          projectId,
          metadata: {
            name: "BLKFNDR",
            description: "Milestone-funded Stellar vaults",
            url: origin,
            icons: [`${origin}/icon.png`],
          },
        }),
      );
    }
    StellarWalletsKit.init({
      modules,
      network: IS_PRACTICE_NETWORK ? Networks.TESTNET : Networks.PUBLIC,
      authModal: { showInstallLabel: true, hideUnsupportedWallets: false },
    });
    return StellarWalletsKit;
  })().catch((err) => {
    kitPromise = null;
    throw err;
  });
  return kitPromise;
}

function toError(err: unknown): WalletApiError {
  if (err && typeof err === "object") {
    const e = err as { code?: unknown; message?: unknown; ext?: unknown };
    return {
      code: typeof e.code === "number" ? e.code : undefined,
      message: typeof e.message === "string" ? e.message : String(err),
      ext: Array.isArray(e.ext) ? (e.ext as string[]) : undefined,
    };
  }
  return { message: String(err) };
}

async function asResult<T extends object>(run: (kit: Kit) => Promise<T>): Promise<T & { error?: WalletApiError }> {
  try {
    return await run(await loadKit());
  } catch (err) {
    return { error: toError(err) } as T & { error?: WalletApiError };
  }
}

/**
 * Open the kit's wallet picker and connect the wallet chosen there. From then
 * on every call goes through that wallet, until `forgetWalletKit`.
 */
export async function chooseWalletWithKit(): Promise<{ address?: string; error?: WalletApiError }> {
  const result = await asResult(async (kit) => kit.authModal());
  if (!result.error && result.address) storage()?.setItem(MODE_KEY, "kit");
  return result;
}

/** Back to the extension; ends a WalletConnect session if one is open. */
export async function forgetWalletKit(): Promise<void> {
  if (!usingWalletKit()) return;
  storage()?.removeItem(MODE_KEY);
  try {
    const kit = await loadKit();
    await kit.disconnect();
  } catch {
    // Already gone; the flag is what decides.
  }
}

// ── freighter-api's surface ────────────────────────────────────────────────

export async function isConnected(): Promise<{ isConnected: boolean; error?: WalletApiError }> {
  if (!usingWalletKit()) return extension.isConnected();
  return { isConnected: true };
}

export async function isAllowed(): Promise<{ isAllowed: boolean; error?: WalletApiError }> {
  if (!usingWalletKit()) return extension.isAllowed();
  const result = await asResult((kit) => kit.getAddress());
  return { isAllowed: !result.error && Boolean(result.address) };
}

export async function getAddress(): Promise<{ address: string; error?: WalletApiError }> {
  if (!usingWalletKit()) return extension.getAddress();
  const result = await asResult((kit) => kit.getAddress());
  return { address: result.address ?? "", error: result.error };
}

export async function requestAccess(): Promise<{ address: string; error?: WalletApiError }> {
  if (!usingWalletKit()) return extension.requestAccess();
  const result = await asResult((kit) => kit.fetchAddress());
  return { address: result.address ?? "", error: result.error };
}

export async function getNetwork(): Promise<{ network: string; networkPassphrase: string; error?: WalletApiError }> {
  if (!usingWalletKit()) return extension.getNetwork();
  const result = await asResult((kit) => kit.getNetwork());
  if (result.error) {
    // Several kit wallets (Albedo, WalletConnect sessions) can't report a
    // network and sign for whichever passphrase they are given. Treat them as
    // on ours rather than refusing them.
    return { network: "", networkPassphrase: NETWORK_PASSPHRASE };
  }
  return { network: result.network ?? "", networkPassphrase: result.networkPassphrase ?? "" };
}

export async function signTransaction(
  xdr: string,
  opts: Opts,
): Promise<{ signedTxXdr: string; signerAddress?: string; error?: WalletApiError }> {
  if (!usingWalletKit()) return extension.signTransaction(xdr, opts);
  const result = await asResult((kit) => kit.signTransaction(xdr, opts));
  return { signedTxXdr: result.signedTxXdr ?? "", signerAddress: result.signerAddress, error: result.error };
}

export async function signAuthEntry(
  entryXdr: string,
  opts: Opts,
): Promise<{ signedAuthEntry: string | null; signerAddress?: string; error?: WalletApiError }> {
  if (!usingWalletKit()) {
    const res = await extension.signAuthEntry(entryXdr, opts);
    return res as { signedAuthEntry: string | null; signerAddress?: string; error?: WalletApiError };
  }
  const result = await asResult((kit) => kit.signAuthEntry(entryXdr, opts));
  return { signedAuthEntry: result.signedAuthEntry ?? null, signerAddress: result.signerAddress, error: result.error };
}

export async function signMessage(
  message: string,
  opts: Opts,
): Promise<{ signedMessage: unknown; signerAddress?: string; error?: WalletApiError }> {
  if (!usingWalletKit()) return extension.signMessage(message, opts);
  const result = await asResult((kit) => kit.signMessage(message, opts));
  return { signedMessage: result.signedMessage ?? null, signerAddress: result.signerAddress, error: result.error };
}
