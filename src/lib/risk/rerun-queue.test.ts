import { test } from "node:test";
import assert from "node:assert/strict";
import { createRerunQueue } from "./rerun-queue.ts";

/** Run with `npm test`. */

/** A runner whose calls finish only when the test says so. */
function gatedRunner() {
  const calls: string[] = [];
  const gates: (() => void)[] = [];
  let active = 0;
  let maxActive = 0;
  const run = (vault: string) => {
    calls.push(vault);
    active++;
    maxActive = Math.max(maxActive, active);
    return new Promise<void>((resolve) =>
      gates.push(() => {
        active--;
        resolve();
      }),
    );
  };
  const tick = () => new Promise((r) => setImmediate(r));
  const releaseAll = async () => {
    // Keep releasing until nothing new starts.
    for (let i = 0; i < 20; i++) {
      await tick();
      const open = gates.splice(0);
      if (open.length === 0) continue;
      open.forEach((g) => g());
    }
  };
  return { run, calls, releaseAll, maxActive: () => maxActive };
}

test("each vault runs once, one at a time", async () => {
  const r = gatedRunner();
  const q = createRerunQueue(r.run);
  const done = q.enqueue(["CA", "CB", "CA"]);
  await r.releaseAll();
  const outcomes = await done;
  assert.deepEqual(r.calls, ["CA", "CB"]);
  assert.equal(r.maxActive(), 1);
  assert.deepEqual(outcomes.map((o) => o.ok), [true, true]);
  assert.deepEqual(q.pending(), []);
});

test("a vault queued again mid-run runs once more after, not alongside", async () => {
  const r = gatedRunner();
  const q = createRerunQueue(r.run);
  const first = q.enqueue(["CA"]);
  await new Promise((res) => setImmediate(res));
  const second = q.enqueue(["CA"]);
  const third = q.enqueue(["CA"]);
  await r.releaseAll();
  await Promise.all([first, second, third]);
  // The two extra requests collapse into one follow-up run.
  assert.deepEqual(r.calls, ["CA", "CA"]);
  assert.equal(r.maxActive(), 1);
});

test("a failed run is reported and does not stop the others", async () => {
  const calls: string[] = [];
  const q = createRerunQueue(async (vault) => {
    calls.push(vault);
    if (vault === "CA") throw new Error("model down");
  });
  const outcomes = await q.enqueue(["CA", "CB"]);
  assert.deepEqual(calls, ["CA", "CB"]);
  assert.equal(outcomes[0].ok, false);
  assert.match(outcomes[0].error ?? "", /model down/);
  assert.equal(outcomes[1].ok, true);
});
