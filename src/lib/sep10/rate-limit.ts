/**
 * Small in-memory fixed-window limiter for the SEP-10 endpoint. The app runs
 * as one container, so process memory is enough; it resets on restart.
 *
 * Which header carries the real client IP depends on the hosting, so it is
 * configuration, never guessed from the request:
 * - SEP10_CLIENT_IP_HEADER=<name>: a header the trusted reverse proxy in front
 *   of the app always overwrites (for example "cf-connecting-ip" behind
 *   Cloudflare with origin locked to Cloudflare, or "x-real-ip" set by nginx).
 * - SEP10_TRUST_CF_IP=1: kept as shorthand for SEP10_CLIENT_IP_HEADER=cf-connecting-ip.
 * With neither set, every caller shares one bucket (a global cap). That keeps
 * a spoofed header from ever minting fresh buckets, at the cost that one busy
 * client can slow sign-in for others; production must set the header.
 */
const buckets = new Map<string, { start: number; count: number }>();

export function trustedIpHeader(env: Record<string, string | undefined> = process.env): string | null {
  const name = env.SEP10_CLIENT_IP_HEADER?.trim().toLowerCase();
  if (name && /^[a-z0-9-]{1,64}$/.test(name)) return name;
  if (env.SEP10_TRUST_CF_IP === "1") return "cf-connecting-ip";
  return null;
}

export function clientKey(headers: Headers, header: string | null = trustedIpHeader()): string {
  if (header) {
    // A proxy may append to a list header; the value it adds itself is the last.
    const raw = headers.get(header)?.split(",").pop()?.trim();
    if (raw && raw.length <= 64 && /^[0-9a-fA-F:.]+$/.test(raw)) return `ip:${raw}`;
  }
  return "global";
}

/** Buckets kept at once. */
export const MAX_BUCKETS = 10_000;

/**
 * Make room without forgetting anyone still inside their window: clearing the
 * whole table would hand every caller a fresh allowance, and a caller with
 * many addresses could do that on purpose (week 2 audit, R-5). Expired
 * buckets go first; if the table is still full, the oldest go.
 */
function makeRoom(windowMs: number, now: number): void {
  for (const [k, b] of buckets) if (now - b.start >= windowMs) buckets.delete(k);
  // A Map keeps insertion order, and a bucket is re-inserted when its window
  // restarts, so the first keys are the oldest windows.
  for (const k of buckets.keys()) {
    if (buckets.size < MAX_BUCKETS) break;
    buckets.delete(k);
  }
}

export function allow(key: string, { limit, windowMs, now = Date.now() }: { limit: number; windowMs: number; now?: number }): boolean {
  if (buckets.size >= MAX_BUCKETS && !buckets.has(key)) makeRoom(windowMs, now);
  const b = buckets.get(key);
  if (!b || now - b.start >= windowMs) {
    buckets.delete(key);
    buckets.set(key, { start: now, count: 1 });
    return true;
  }
  b.count += 1;
  return b.count <= limit;
}
