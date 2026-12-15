/**
 * The wallet session SEP-10 issues: an HS256 JWT, made with node:crypto.
 *
 * The wallet address is the identity: `sub` is the G... address that signed
 * the challenge. There is no account, password or profile row behind it.
 * Later tasks (KYC, gated reports) identify a wallet user with
 * `requireWalletSession()` in ./server.ts, which verifies this token.
 *
 * The secret is SEP10_JWT_SECRET, separate from the SEP-10 signing key, so a
 * leaked session secret cannot sign challenges and a leaked signing key cannot
 * mint sessions. Pure: the caller passes the secret and the clock.
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "blkfndr-wallet-session";
/** Short-lived on purpose: one working session, then sign the challenge again. */
export const SESSION_TTL_SECONDS = 60 * 60 * 8;

export interface WalletSessionClaims {
  iss: string;
  sub: string;
  iat: number;
  exp: number;
  jti: string;
}

const b64url = (buf: Buffer | string) => Buffer.from(buf).toString("base64url");

function hmac(secret: string, data: string): Buffer {
  return createHmac("sha256", secret).update(data).digest();
}

function assertSecret(secret: string): void {
  if (typeof secret !== "string" || secret.length < 32) {
    throw new Error("SEP10_JWT_SECRET must be at least 32 characters");
  }
}

export function signSession(
  secret: string,
  { iss, sub, now = Math.floor(Date.now() / 1000), ttl = SESSION_TTL_SECONDS }:
    { iss: string; sub: string; now?: number; ttl?: number },
): { token: string; claims: WalletSessionClaims } {
  assertSecret(secret);
  const claims: WalletSessionClaims = { iss, sub, iat: now, exp: now + ttl, jti: randomUUID() };
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify(claims));
  const sig = b64url(hmac(secret, `${head}.${body}`));
  return { token: `${head}.${body}.${sig}`, claims };
}

/** Verify a session token. Returns the claims, or null for anything invalid or expired. */
export function verifySession(
  secret: string,
  token: unknown,
  { iss, now = Math.floor(Date.now() / 1000) }: { iss: string; now?: number },
): WalletSessionClaims | null {
  assertSecret(secret);
  if (typeof token !== "string" || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [head, body, sig] = parts;

  let header: { alg?: unknown; typ?: unknown };
  try {
    header = JSON.parse(Buffer.from(head, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  // Fixed algorithm: never trust the header to pick it ("alg":"none" attacks).
  if (header.alg !== "HS256") return null;

  const expected = hmac(secret, `${head}.${body}`);
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  let claims: WalletSessionClaims;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (claims.iss !== iss) return null;
  if (typeof claims.sub !== "string" || !/^G[A-Z2-7]{55}$/.test(claims.sub)) return null;
  if (typeof claims.exp !== "number" || claims.exp <= now) return null;
  if (typeof claims.jti !== "string" || !claims.jti) return null;
  return claims;
}
