import "server-only";

import { cookies } from "next/headers";
import { Horizon, Keypair } from "@stellar/stellar-sdk";
import { HORIZON_URL, NETWORK_PASSPHRASE } from "@/lib/network";
import { createAdminClient } from "@/lib/supabase/admin";
import type { AccountSigners, LoadAccount, Sep10Config } from "./challenge";
import { readSecretEnv } from "./env";
import { SESSION_COOKIE, SESSION_TTL_SECONDS, verifySession, type WalletSessionClaims } from "./session";

/**
 * Server-side wiring for SEP-10: env, Horizon lookup, replay store, cookie.
 *
 * Environment (server-only, never NEXT_PUBLIC_, set in the hosting secret store):
 * - SEP10_SIGNING_SECRET: secret seed of a keypair used ONLY for SEP-10. It is
 *   never funded and is not a signer, admin or funder anywhere.
 * - SEP10_JWT_SECRET: at least 32 random characters, signs session tokens.
 * Public (from existing config): NEXT_PUBLIC_APP_URL gives the home domain.
 */

/**
 * SEP-10 is off because a setting is missing or invalid. The message names
 * the variable, never its value, so it is safe to log.
 */
export class Sep10NotConfigured extends Error {}

/** Why SEP-10 is off, for the server log. Never includes a secret value. */
export function notConfiguredReason(err: unknown): string {
  return err instanceof Sep10NotConfigured ? err.message : "unexpected configuration error";
}

export function appOrigin(): string {
  const raw = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (!raw) throw new Sep10NotConfigured("NEXT_PUBLIC_APP_URL is not set");
  try {
    return new URL(raw).origin;
  } catch {
    throw new Sep10NotConfigured("NEXT_PUBLIC_APP_URL is not a valid URL");
  }
}

let cachedKeypair: { seed: string; kp: Keypair } | null = null;

export function sep10Config(): Sep10Config {
  const seed = readSecretEnv(process.env.SEP10_SIGNING_SECRET);
  if (!seed) throw new Sep10NotConfigured("SEP10_SIGNING_SECRET is not set");
  if (cachedKeypair?.seed !== seed) {
    // Never log the seed or the error text from parsing it.
    try {
      cachedKeypair = { seed, kp: Keypair.fromSecret(seed) };
    } catch {
      throw new Sep10NotConfigured("SEP10_SIGNING_SECRET is not a valid Stellar secret");
    }
  }
  const host = new URL(appOrigin()).host;
  return {
    serverKeypair: cachedKeypair.kp,
    networkPassphrase: NETWORK_PASSPHRASE,
    homeDomain: host,
    webAuthDomain: host,
  };
}

export function jwtSecret(): string {
  const secret = readSecretEnv(process.env.SEP10_JWT_SECRET);
  if (!secret || secret.length < 32) {
    throw new Sep10NotConfigured("SEP10_JWT_SECRET is not set (min 32 characters)");
  }
  return secret;
}

/** Horizon lookup: the account's signers, or null if it does not exist on the network. */
export const loadAccountFromHorizon: LoadAccount = async (accountId) => {
  const horizon = new Horizon.Server(HORIZON_URL);
  try {
    const acc = await horizon.loadAccount(accountId);
    return { thresholds: acc.thresholds, signers: acc.signers } as AccountSigners;
  } catch (err) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) return null;
    throw err;
  }
};

/** Records a challenge as used. False means it was used before (replay). */
export async function consumeChallenge(hash: string, account: string, expiresAt: number): Promise<boolean> {
  const { data, error } = await createAdminClient().rpc("consume_sep10_challenge", {
    p_hash: hash,
    p_account: account,
    p_expires_at: new Date(expiresAt * 1000).toISOString(),
  });
  if (error) throw new Error("could not record SEP-10 challenge");
  return data === true;
}

export const sessionCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: SESSION_TTL_SECONDS,
};

/**
 * The wallet the caller signed in with through SEP-10, or null.
 * Later tasks (KYC, gated risk reports) use this to identify a wallet user.
 */
export async function getWalletSession(): Promise<WalletSessionClaims | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  try {
    return verifySession(jwtSecret(), token, { iss: appOrigin() });
  } catch {
    return null;
  }
}

export class WalletSessionError extends Error {
  readonly status = 401;
}

export async function requireWalletSession(): Promise<WalletSessionClaims> {
  const session = await getWalletSession();
  if (!session) throw new WalletSessionError("Wallet sign-in required");
  return session;
}

/**
 * Same-origin check for cookie-authenticated POST/DELETE (CSRF). SameSite=Lax
 * already blocks cross-site POSTs with the cookie; this is the second layer.
 */
export function isSameOrigin(originHeader: string | null): boolean {
  if (!originHeader) return false;
  try {
    return new URL(originHeader).origin === appOrigin();
  } catch {
    return false;
  }
}
