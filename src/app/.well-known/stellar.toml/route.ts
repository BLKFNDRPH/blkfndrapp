import { NextResponse } from "next/server";
import { HORIZON_URL, NETWORK_NAME, NETWORK_PASSPHRASE } from "@/lib/network";
import { buildStellarToml } from "@/lib/sep10/toml";
import { appOrigin, notConfiguredReason, sep10Config } from "@/lib/sep10/server";

/**
 * SEP-1: https://<app domain>/.well-known/stellar.toml
 *
 * Built from configuration at request time (the signing public key is derived
 * from the server-only SEP10_SIGNING_SECRET, which never leaves the server).
 * CORS "*" is required by SEP-1 so wallets can fetch it from the browser.
 */
export const dynamic = "force-dynamic";

const HEADERS = {
  "Content-Type": "text/plain; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=300",
};

export function GET() {
  let signingKey: string;
  let origin: string;
  try {
    signingKey = sep10Config().serverKeypair.publicKey();
    origin = appOrigin();
  } catch (err) {
    console.error(`[SEP-1] stellar.toml not configured: ${notConfiguredReason(err)}`);
    return new NextResponse("stellar.toml is not configured\n", { status: 503, headers: { ...HEADERS, "Cache-Control": "no-store" } });
  }
  const body = buildStellarToml({
    networkPassphrase: NETWORK_PASSPHRASE,
    webAuthEndpoint: `${origin}/api/auth/sep10`,
    signingKey,
    orgUrl: origin,
    horizonUrl: HORIZON_URL,
    networkName: NETWORK_NAME,
  });
  return new NextResponse(body, { status: 200, headers: HEADERS });
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" } });
}
