import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/sep10/session";
import { getWalletSession, isSameOrigin, sessionCookieOptions } from "@/lib/sep10/server";

export const dynamic = "force-dynamic";

/** Which wallet this browser is signed in with through SEP-10, if any. */
export async function GET() {
  const session = await getWalletSession();
  return NextResponse.json(
    session ? { address: session.sub, expires_at: session.exp } : { address: null },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/** Sign the wallet out. Same-origin only (CSRF). */
export async function DELETE(req: NextRequest) {
  if (!isSameOrigin(req.headers.get("origin"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const res = NextResponse.json({ success: true });
  res.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions, maxAge: 0 });
  return res;
}
