import { NextRequest, NextResponse, after } from "next/server";
import { runIndexer } from "@/lib/event-indexer";
import { changedListings, rerunRiskForChangedListings } from "@/lib/risk/rerun";
import crypto from "crypto";

export const dynamic = "force-dynamic";
// The pass itself takes seconds. The time is for the risk re-runs queued
// after the answer, one model call per vault whose listing changed.
export const maxDuration = 300;

function isAuthenticated(req: NextRequest): boolean {
  const secret = process.env.INDEXER_SECRET;
  if (!secret) {
    console.error("INDEXER_SECRET is not set — rejecting request.");
    return false;
  }
  const authHeader = req.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return false;
  }
  const token = authHeader.slice("Bearer ".length);
  const expected = Buffer.from(secret);
  const actual = Buffer.from(token);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

async function handle(req: NextRequest) {
  if (!isAuthenticated(req)) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await runIndexer();
    // A listing whose copy this pass wrote gets a fresh risk report (item
    // 2.1), after the answer so the scheduler is not kept waiting on a model.
    const changed = changedListings(result);
    if (changed.length > 0) after(() => rerunRiskForChangedListings(changed));
    return NextResponse.json(result);
  } catch (error) {
    console.error("Error in indexer API route:", error);
    return NextResponse.json(
      { success: false, error: String(error) },
      { status: 500 }
    );
  }
}

export const GET = handle;
export const POST = handle;
