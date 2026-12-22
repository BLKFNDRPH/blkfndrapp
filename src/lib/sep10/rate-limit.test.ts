import { test } from "node:test";
import assert from "node:assert/strict";
import { allow, clientKey, trustedIpHeader } from "./rate-limit.ts";

test("no trusted header configured: everyone shares the global bucket, spoofed headers ignored", () => {
  const h = new Headers({ "cf-connecting-ip": "1.2.3.4", "x-real-ip": "5.6.7.8" });
  assert.equal(trustedIpHeader({}), null);
  assert.equal(clientKey(h, null), "global");
});

test("configured header gives each client its own bucket", () => {
  assert.equal(trustedIpHeader({ SEP10_CLIENT_IP_HEADER: "X-Real-IP" }), "x-real-ip");
  assert.equal(trustedIpHeader({ SEP10_TRUST_CF_IP: "1" }), "cf-connecting-ip");
  assert.equal(clientKey(new Headers({ "x-real-ip": "5.6.7.8" }), "x-real-ip"), "ip:5.6.7.8");
  // List headers: the hop the trusted proxy appended is the last one.
  assert.equal(clientKey(new Headers({ "x-forwarded-for": "9.9.9.9, 5.6.7.8" }), "x-forwarded-for"), "ip:5.6.7.8");
});

test("junk in the trusted header falls back to the global bucket", () => {
  assert.equal(clientKey(new Headers({ "x-real-ip": "<script>" }), "x-real-ip"), "global");
  assert.equal(clientKey(new Headers({}), "x-real-ip"), "global");
  assert.equal(trustedIpHeader({ SEP10_CLIENT_IP_HEADER: "bad header!" }), null);
});

test("one client hitting its limit does not block another", () => {
  const now = 1_000_000;
  for (let i = 0; i < 30; i++) assert.ok(allow("t:ip:a", { limit: 30, windowMs: 60_000, now }));
  assert.equal(allow("t:ip:a", { limit: 30, windowMs: 60_000, now }), false);
  assert.ok(allow("t:ip:b", { limit: 30, windowMs: 60_000, now }));
  assert.ok(allow("t:ip:a", { limit: 30, windowMs: 60_000, now: now + 60_000 }));
});

test("audit R-5: filling the table does not hand a limited client a fresh allowance", async () => {
  const { MAX_BUCKETS } = await import("./rate-limit.ts");
  const now = 5_000_000;
  const opts = { limit: 2, windowMs: 60_000, now };
  // Many other callers first, so the client under test is among the newest.
  for (let i = 0; i < MAX_BUCKETS - 1; i++) allow(`r5:filler:${i}`, opts);
  assert.equal(allow("r5:victim", opts), true);
  assert.equal(allow("r5:victim", opts), true);
  assert.equal(allow("r5:victim", opts), false);
  // A flood of new addresses arrives. The table makes room, but not by forgetting everyone.
  for (let i = 0; i < 500; i++) allow(`r5:flood:${i}`, opts);
  assert.equal(allow("r5:victim", opts), false, "still limited inside its window");
  // Once its window is over it starts again.
  assert.equal(allow("r5:victim", { ...opts, now: now + 60_000 }), true);
});
