import { NextRequest, NextResponse } from "next/server";
import { buildChallenge, verifyChallenge, Sep10Error } from "@/lib/sep10/challenge";
import { signSession, SESSION_COOKIE } from "@/lib/sep10/session";
import {
  appOrigin,
  consumeChallenge,
  isSameOrigin,
  jwtSecret,
  loadAccountFromHorizon,
  notConfiguredReason,
  sep10Config,
  sessionCookieOptions,
  Sep10NotConfigured,
} from "@/lib/sep10/server";
import { allow, clientKey } from "@/lib/sep10/rate-limit";

/**
 * SEP-10 Stellar Web Authentication endpoint (WEB_AUTH_ENDPOINT in stellar.toml).
 *
 * GET  ?account=G...         -> { transaction, network_passphrase }
 * POST { transaction }       -> { token }  (and, from this site, the session cookie)
 *
 * The wallet address is the identity: no account row, no password. Any SEP-10
 * client can call this, so it answers CORS with "*" and never uses cookies
 * for authentication. The cookie is only set when the browser call comes from
 * this site itself (Origin check), so another site cannot plant a session.
 */
export const dynamic = "force-dynamic";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { ...CORS, "Cache-Control": "no-store" } });

// Only used when no trusted client-IP header is configured (see rate-limit.ts).
// Set SEP10_CLIENT_IP_HEADER in production so callers get their own bucket.
const GLOBAL_LIMIT_PER_MINUTE = 600;

function limited(req: NextRequest): boolean {
  const key = clientKey(req.headers);
  return !allow(`sep10:${key}`, { limit: key === "global" ? GLOBAL_LIMIT_PER_MINUTE : 30, windowMs: 60_000 });
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(req: NextRequest) {
  if (limited(req)) return json({ error: "Too many requests, try again in a minute" }, 429);
  const account = req.nextUrl.searchParams.get("account");
  if (req.nextUrl.searchParams.get("memo")) {
    return json({ error: "memo is not supported" }, 400);
  }
  if (req.nextUrl.searchParams.get("client_domain")) {
    return json({ error: "client_domain is not supported" }, 400);
  }
  try {
    const cfg = sep10Config();
    const transaction = buildChallenge(cfg, account);
    return json({ transaction, network_passphrase: cfg.networkPassphrase });
  } catch (err) {
    if (err instanceof Sep10Error) return json({ error: err.message }, 400);
    if (err instanceof Sep10NotConfigured) {
      console.error(`[SEP-10] not configured: ${notConfiguredReason(err)}`);
      return json({ error: "Wallet sign-in is not available right now" }, 503);
    }
    console.error("[SEP-10] challenge failed");
    return json({ error: "Internal server error" }, 500);
  }
}

export async function POST(req: NextRequest) {
  if (limited(req)) return json({ error: "Too many requests, try again in a minute" }, 429);

  // SEP-10 allows JSON or form-encoded bodies.
  let transaction: unknown;
  try {
    const type = req.headers.get("content-type") ?? "";
    if (type.includes("application/x-www-form-urlencoded")) {
      transaction = new URLSearchParams(await req.text()).get("transaction");
    } else {
      transaction = ((await req.json()) as { transaction?: unknown } | null)?.transaction;
    }
  } catch {
    return json({ error: "transaction is required" }, 400);
  }

  try {
    const cfg = sep10Config();
    const verified = await verifyChallenge(cfg, transaction, loadAccountFromHorizon);
    // Single use: a challenge that already produced a session cannot produce another.
    if (!(await consumeChallenge(verified.challengeHash, verified.account, verified.expiresAt))) {
      return json({ error: "challenge has already been used" }, 400);
    }

    const { token, claims } = signSession(jwtSecret(), { iss: appOrigin(), sub: verified.account });
    // From this site the session lives only in the httpOnly cookie, so page
    // script never sees the token. External SEP-10 clients get it in the body.
    if (isSameOrigin(req.headers.get("origin"))) {
      const res = json({ account: claims.sub, expires_at: claims.exp });
      res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions);
      return res;
    }
    return json({ token, account: claims.sub, expires_at: claims.exp });
  } catch (err) {
    if (err instanceof Sep10Error) {
      // The code is safe to show; the SDK message may echo input, keep it out of logs.
      return json({ error: err.message, code: err.code }, err.code === "expired" ? 401 : 400);
    }
    if (err instanceof Sep10NotConfigured) {
      console.error(`[SEP-10] not configured: ${notConfiguredReason(err)}`);
      return json({ error: "Wallet sign-in is not available right now" }, 503);
    }
    console.error("[SEP-10] verify failed");
    return json({ error: "Internal server error" }, 500);
  }
}
