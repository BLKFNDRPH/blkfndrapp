import assert from "node:assert/strict";
import test from "node:test";
import { formatUnits, proposalDetails, type GovernedContract } from "./proposal-details.ts";

const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const A = "GCU5OQLXJXSPK7RNEPGMM6VKKXNBB3GCRYBHNFA2ID2GJQURIFY7KDZM";
const B = "GC64IPJETEMCMUQKH7ZQ4XW4Q753XTGDZVM7AYJPVKFWNSRBTBERU6MP";
const C = "CAGMEGMS6MS6ENADUWDRW3GQ4XRBDYFFKHMRFVDEBHFCZW7NRO3TQPZW";

const show = (contract: GovernedContract, tag: string, value: unknown) => {
  const d = proposalDetails(contract, { tag, values: [value] }, XLM);
  assert.equal(d.readable, true, tag);
  return [d.title, ...d.details.map((x) => `${x.label}: ${x.value}`)];
};

test("treasury settings show the proposed value", () => {
  assert.deepEqual(show("treasury", "SetVotingWindow", 604_800n), [
    "Milestone voting window", "New value: 7 days (604,800 seconds)"]);
  assert.deepEqual(show("treasury", "SetFee", 105_000_000n), [
    "Listing fee", "New value: 10.5, in the project's own token"]);
  assert.deepEqual(show("treasury", "SetMinContribution", 50_000_000n), [
    "Minimum contribution", "New value: 5, in the project's own token"]);
  assert.deepEqual(show("treasury", "SetBondBps", 525n), ["Performance bond", "New value: 5.25%"]);
});

test("a window that is not whole days is not rounded to one", () => {
  assert.equal(show("treasury", "SetVotingWindow", 1n)[1], "New value: 1 second");
  assert.equal(show("treasury", "SetVotingWindow", 0n)[1], "New value: 0 seconds");
  assert.equal(show("operations", "SetVotingWindow", 604_799n)[1], "New value: 604,799 seconds");
});

test("addresses and hashes are shown in full", () => {
  for (const tag of ["TransferAdmin", "SetFeeWallet", "SetIdentityRegistry"]) {
    assert.ok(show("treasury", tag, C)[1].endsWith(C), tag);
  }
  assert.equal(show("treasury", "SetWasmHash", new Uint8Array(32).fill(0xab))[1], `New code hash: ${"ab".repeat(32)}`);
});

test("every owner, share and payment is listed", () => {
  assert.deepEqual(show("treasury", "SetOwners", [A, B]).slice(1), [`Owner 1 of 2: ${A}`, `Owner 2 of 2: ${B}`]);
  assert.deepEqual(show("treasury", "SetShareholders", [{ address: A, share_bps: 6667 }, { address: B, share_bps: 3333 }]).slice(1), [
    `66.67%: ${A}`, `33.33%: ${B}`]);
  assert.deepEqual(show("operations", "ReleaseMany", [{ amount: 20_000_000n, to: A, token: XLM }, { amount: 1n, to: B, token: XLM }]).slice(1), [
    "Total: 2.0000001 XLM", `2 XLM: ${A}`, `0.0000001 XLM: ${B}`]);
  assert.deepEqual(show("treasury", "SetOpsFunding", { bps: 1000, token: XLM, vault: C }).slice(1), [
    "Monthly share: 10%", "Asset: XLM", `Paid to: ${C}`]);
});

test("another token is never called XLM", () => {
  const mixed = show("operations", "ReleaseMany", [{ amount: 1n, to: A, token: XLM }, { amount: 1n, to: B, token: C }]);
  assert.ok(!mixed.some((line) => line.startsWith("Total")), "no total across two assets");
  assert.equal(show("operations", "Release", { amount: 10_000_000n, to: A, token: C })[1], `Amount: 1 of token ${C}`);
  assert.equal(show("treasury", "SetOpsFunding", { bps: 1, token: C, vault: C })[2], `Asset: ${C}`);
});

test("an action that cannot be read says so", () => {
  for (const action of [
    null,
    { tag: "SomethingNew", values: [1n] },
    { tag: "SetFeeWallet", values: [] },
    { tag: "SetWasmHash", values: ["abc"] },
    { tag: "SetOwners", values: [[A, undefined]] },
    { tag: "Release", values: [{ amount: 1n, to: A, token: XLM }] },
  ]) {
    const d = proposalDetails("treasury", action, XLM);
    assert.equal(d.readable, false);
    assert.deepEqual(d.details, []);
  }
});

test("large amounts are exact", () => {
  assert.equal(formatUnits(90_071_992_547_409_931_234_567n), "9,007,199,254,740,993.1234567");
});
