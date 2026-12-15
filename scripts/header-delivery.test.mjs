// BF-M-08 / G4-CSP against the production server: starts the standalone build
// (`next build` first) and checks what a browser actually receives, which is
// the proxy's per-request policy merged with next.config.js headers() by Next
// itself. scripts/route-behaviour.test.mjs checks the two halves directly;
// this checks the merge, and that Next stamps the nonce on every script.
//
// Run with `npm run build && npm run test:headers`. The build needs no real
// configuration: CI builds with a Supabase URL that refuses connections.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = path.join(repo, ".next", "standalone", "server.js");

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });

const SEP10_KEY = Keypair.random();
let base;
let child;
let log = "";

before(async () => {
  assert.ok(fs.existsSync(server), "no standalone build: run `npm run build` first");
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [server], {
    cwd: path.dirname(server),
    // A throwaway SEP-10 key, made fresh for this run, so the stellar.toml
    // route can be checked. Never funded, never used anywhere else.
    env: { ...process.env, PORT: String(port), HOSTNAME: "127.0.0.1", SEP10_SIGNING_SECRET: SEP10_KEY.secret() },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch {}
    if (child.exitCode !== null || Date.now() > deadline) assert.fail(`the server did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 250));
  }
});

after(() => child?.kill());

const directives = (csp) =>
  new Map(csp.split(/;\s*/).filter(Boolean).map((d) => {
    const [name, ...values] = d.trim().split(/\s+/);
    return [name, values];
  }));

function baseline(res) {
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("strict-transport-security") ?? "")?.[1]);
  assert.ok(maxAge >= 31536000, `HSTS max-age is ${maxAge}`);
  assert.equal(res.headers.get("x-powered-by"), null);
}

describe("BF-M-08 / G4-CSP: what the production server sends", () => {
  for (const page of ["/", "/projects", "/roadmap"]) {
    test(`${page} carries the full nonce CSP, and every script has its nonce`, async () => {
      const res = await fetch(base + page, { redirect: "manual" });
      assert.equal(res.status, 200);
      baseline(res);
      assert.equal(res.headers.get("content-security-policy-report-only"), null);
      const csp = res.headers.get("content-security-policy");
      assert.ok(csp, "no Content-Security-Policy");
      const d = directives(csp);
      const script = d.get("script-src") ?? [];
      const nonce = /^'nonce-(.+)'$/.exec(script.find((v) => v.startsWith("'nonce-")) ?? "")?.[1];
      assert.ok(nonce, `script-src has no nonce: ${csp}`);
      assert.ok(script.includes("'strict-dynamic'"));
      assert.ok(!script.includes("'unsafe-inline'") && !script.includes("'unsafe-eval'"));
      assert.deepEqual(d.get("frame-ancestors"), ["'none'"]);
      assert.deepEqual(d.get("object-src"), ["'none'"]);
      assert.deepEqual(d.get("base-uri"), ["'self'"]);

      // A script without the nonce would not run, so the page would not work.
      const scripts = (await res.text()).match(/<script\b[^>]*>/g) ?? [];
      assert.ok(scripts.length > 0, "the page has no scripts");
      const without = scripts.filter((s) => !s.includes(`nonce="${nonce}"`));
      assert.deepEqual(without, [], "scripts without the response's nonce");
    });
  }

  test("each response has its own nonce", async () => {
    const nonce = async () => /'nonce-([^']+)'/.exec((await fetch(`${base}/`)).headers.get("content-security-policy"))?.[1];
    const [a, b] = [await nonce(), await nonce()];
    assert.ok(a && b);
    assert.notEqual(a, b);
  });

  test("an API response carries the headers too", async () => {
    const res = await fetch(`${base}/api/health`);
    baseline(res);
    assert.deepEqual(directives(res.headers.get("content-security-policy") ?? "").get("frame-ancestors"), ["'none'"]);
  });

  test("a static file the proxy skips still cannot be framed", async () => {
    const res = await fetch(`${base}/favicon.ico`);
    assert.equal(res.status, 200);
    baseline(res);
    assert.deepEqual(directives(res.headers.get("content-security-policy") ?? "").get("frame-ancestors"), ["'none'"]);
  });
});

// Checklist item 6: a visitor with no wallet and no sign-in can read every
// project page. No cookie is sent, nothing is stubbed in the browser, and the
// response must be the page itself, not a redirect or a sign-in wall.
describe("Public reading needs no wallet and no sign-in", () => {
  for (const page of ["/", "/projects", "/projects/12", "/projects/does-not-exist"]) {
    test(`${page} loads with no cookies and no wallet`, async () => {
      const res = await fetch(base + page, { redirect: "manual", headers: { cookie: "" } });
      assert.equal(res.status, 200, `${page} answered ${res.status} ${res.headers.get("location") ?? ""}`);
      assert.equal(res.headers.get("location"), null);
      const html = await res.text();
      assert.doesNotMatch(html, /Sign in to (view|read|continue)/i, "a sign-in wall on a public page");
    });
  }

  test("the wallet session endpoint says 'nobody' rather than refusing", async () => {
    const res = await fetch(`${base}/api/auth/sep10/session`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { address: null });
  });
});

// Checklist items 1 and 2 against the production server.
describe("SEP-1: /.well-known/stellar.toml", () => {
  test("is served as text/plain with CORS * and lists the SEP-10 endpoint and signing public key", async () => {
    const res = await fetch(`${base}/.well-known/stellar.toml`, { redirect: "manual" });
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.match(res.headers.get("content-type") ?? "", /^text\/plain/);
    baseline(res);
    const body = await res.text();
    // 503 only when the build had no NEXT_PUBLIC_APP_URL (the home domain).
    if (res.status === 503) {
      assert.match(body, /not configured/);
      return;
    }
    assert.equal(res.status, 200);
    assert.match(body, /^NETWORK_PASSPHRASE = "Test SDF Network ; September 2015"$/m);
    assert.match(body, /^WEB_AUTH_ENDPOINT = "https?:\/\/[^"]+\/api\/auth\/sep10"$/m);
    assert.match(body, new RegExp(`^SIGNING_KEY = "${SEP10_KEY.publicKey()}"$`, "m"));
    assert.doesNotMatch(body, /ACCOUNTS/);
    assert.doesNotMatch(body, /\bS[A-Z2-7]{55}\b/, "a secret seed in the toml");
  });
});
