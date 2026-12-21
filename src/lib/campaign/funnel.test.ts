import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CAMPAIGN_BASELINE,
  buildCampaignFunnel,
  stakerFromPayload,
  type FunnelInput,
} from "./funnel.ts";

const W = (c: string) => `G${c.repeat(55)}`;
const SINCE = "2026-11-24T15:55:00Z";
const BEFORE = "2026-11-01T00:00:00Z";
const AFTER = "2026-12-15T12:00:00Z";

function input(over: Partial<FunnelInput> = {}): FunnelInput {
  return {
    accounts: [],
    referredIds: new Set(),
    claimedIds: new Set(),
    kycApprovedIds: new Set(),
    stakes: [],
    builderVaults: 28,
    since: SINCE,
    ...over,
  };
}

const counts = (f: ReturnType<typeof buildCampaignFunnel>, seg: "all" | "referred" = "all") =>
  Object.fromEntries(f[seg].steps.map((s) => [s.key, s.count]));

test("only accounts made since the baseline enter the funnel", () => {
  const f = buildCampaignFunnel(
    input({
      accounts: [
        { id: "old", createdAt: BEFORE, wallet: W("A") },
        { id: "new", createdAt: AFTER, wallet: null },
        { id: "edge", createdAt: SINCE, wallet: null },
      ],
    }),
  );
  assert.equal(counts(f)["signed-up"], 2);
});

test("steps count the accounts that did them, linking first", () => {
  const f = buildCampaignFunnel(
    input({
      accounts: [
        { id: "a", createdAt: AFTER, wallet: W("A") },
        { id: "b", createdAt: AFTER, wallet: W("B") },
        { id: "c", createdAt: AFTER, wallet: W("C") },
        { id: "d", createdAt: AFTER, wallet: null },
      ],
      claimedIds: new Set(["a", "b", "d"]), // d has no linked wallet: not counted as claimed
      stakes: [
        { wallet: W("A"), at: AFTER },
        { wallet: W("C"), at: AFTER }, // staked with their own USDC
      ],
    }),
  );
  assert.deepEqual(counts(f), { "signed-up": 4, "wallet-linked": 3, "usdc-claimed": 2, staked: 2 });
  assert.equal(f.all.stakedWithoutClaim, 1);

  const [signed, linked, claimed, staked] = f.all.steps;
  assert.equal(signed.ofPrevious, null);
  assert.equal(linked.ofPrevious, 3 / 4);
  assert.equal(claimed.ofPrevious, 2 / 3);
  assert.equal(staked.ofPrevious, 2 / 3, "staking is measured against linked wallets, not claims");
  assert.equal(staked.ofSignups, 2 / 4);
});

test("a stake made before the baseline does not count a new account as staked", () => {
  const f = buildCampaignFunnel(
    input({
      accounts: [{ id: "a", createdAt: AFTER, wallet: W("A") }],
      stakes: [{ wallet: W("A"), at: BEFORE }],
    }),
  );
  assert.equal(counts(f).staked, 0);
  assert.equal(f.newStakerWallets, 0);
});

test("the referred segment is the referred accounts in the window", () => {
  const f = buildCampaignFunnel(
    input({
      accounts: [
        { id: "r1", createdAt: AFTER, wallet: W("A") },
        { id: "r-old", createdAt: BEFORE, wallet: W("B") },
        { id: "x", createdAt: AFTER, wallet: W("C") },
      ],
      referredIds: new Set(["r1", "r-old"]),
      stakes: [{ wallet: W("A"), at: AFTER }],
    }),
  );
  assert.deepEqual(counts(f, "referred"), { "signed-up": 1, "wallet-linked": 1, "usdc-claimed": 0, staked: 1 });
  // The baseline measure counts every referred sign-up, in the window or not.
  assert.equal(f.baseline.find((r) => r.key === "referredSignups")?.now, 2);
});

test("new staker wallets are those whose first stake ever is in the window", () => {
  const f = buildCampaignFunnel(
    input({
      accounts: [{ id: "a", createdAt: BEFORE, wallet: W("A") }],
      stakes: [
        { wallet: W("A"), at: AFTER }, // linked, first stake now
        { wallet: W("B"), at: BEFORE }, // old staker staking again
        { wallet: W("B"), at: AFTER },
        { wallet: W("C"), at: AFTER }, // no account
        { wallet: W("C"), at: AFTER },
      ],
    }),
  );
  assert.equal(f.newStakerWallets, 2);
  assert.equal(f.newStakerWalletsWithoutAccount, 1);
});

test("an unreadable stake time is skipped, not counted", () => {
  const f = buildCampaignFunnel(input({ stakes: [{ wallet: W("A"), at: "not a date" }] }));
  assert.equal(f.baseline.find((r) => r.key === "distinctStakers")?.now, 0);
});

test("baseline rows compare now with the recorded baseline", () => {
  const f = buildCampaignFunnel(
    input({
      accounts: [
        { id: "a", createdAt: BEFORE, wallet: W("A") },
        { id: "b", createdAt: AFTER, wallet: W("A") }, // same wallet twice counts once
        { id: "c", createdAt: AFTER, wallet: null },
      ],
      kycApprovedIds: new Set(["a"]),
      stakes: [{ wallet: W("A"), at: BEFORE }, { wallet: W("B"), at: AFTER }],
      builderVaults: 31,
    }),
  );
  const row = (k: string) => f.baseline.find((r) => r.key === k);
  assert.deepEqual(row("accounts"), { key: "accounts", baseline: CAMPAIGN_BASELINE.accounts, now: 3, change: 3 - 30 });
  assert.equal(row("linkedWallets")?.now, 1);
  assert.equal(row("kycApproved")?.now, 1);
  assert.equal(row("distinctStakers")?.now, 2);
  assert.deepEqual(row("builderVaults"), { key: "builderVaults", baseline: 28, now: 31, change: 3 });
  assert.equal(f.baseline.length, Object.keys(CAMPAIGN_BASELINE).length);
});

test("no accounts gives null shares, not NaN", () => {
  const f = buildCampaignFunnel(input());
  for (const s of f.all.steps) {
    assert.equal(s.count, 0);
    assert.equal(s.ofSignups, null);
  }
});

test("stakerFromPayload reads the vault's DEPOSIT/CONTRIB shape only", () => {
  assert.equal(stakerFromPayload(["1", W("A"), "4000000000", "4000000000"]), W("A"));
  assert.equal(stakerFromPayload(["1", "not-a-wallet", "1"]), null);
  assert.equal(stakerFromPayload(["1", `C${"A".repeat(55)}`]), null);
  assert.equal(stakerFromPayload({ wallet: W("A") }), null);
  assert.equal(stakerFromPayload(null), null);
});
