/**
 * Re-runs of the risk pipeline for vaults whose listing just changed
 * (Sprint 2, item 2.1), one vault at a time.
 *
 * The indexer runs every minute and an admin's transaction starts it too, so
 * the same vault can be queued twice while its first re-run is still waiting
 * on the model. Two overlapping runs would both see "changed" and store two
 * reports for one change. So a vault already running is not started again: it
 * is marked, and runs once more when the first finishes, which picks up a
 * change that landed mid-run (the pipeline itself skips a vault whose inputs
 * are unchanged, so the extra run costs a read, not a report).
 *
 * Self-contained so node --test can load it; the runner is injected.
 */

export type RerunOutcome = { vault: string; ok: boolean; error?: string };

export interface RerunQueue {
  /** Queue these vaults; resolves when each has run (or joined a run). */
  enqueue(vaults: readonly string[]): Promise<RerunOutcome[]>;
  /** Vaults running or waiting, for tests and logs. */
  pending(): string[];
}

export function createRerunQueue(run: (vault: string) => Promise<void>): RerunQueue {
  const running = new Map<string, Promise<RerunOutcome>>();
  const again = new Set<string>();
  // One model call at a time: a chain every vault's run joins.
  let tail: Promise<unknown> = Promise.resolve();

  const runOnce = (vault: string): Promise<RerunOutcome> => {
    const next = tail.then(() =>
      run(vault).then(
        (): RerunOutcome => ({ vault, ok: true }),
        (error): RerunOutcome => ({ vault, ok: false, error: String(error).slice(0, 300) }),
      ),
    );
    tail = next;
    return next;
  };

  const start = (vault: string): Promise<RerunOutcome> => {
    const job = (async () => {
      let outcome = await runOnce(vault);
      while (again.delete(vault)) outcome = await runOnce(vault);
      return outcome;
    })().finally(() => running.delete(vault));
    running.set(vault, job);
    return job;
  };

  return {
    enqueue(vaults) {
      const unique = [...new Set(vaults)];
      return Promise.all(
        unique.map((vault) => {
          const current = running.get(vault);
          if (current) {
            again.add(vault);
            return current;
          }
          return start(vault);
        }),
      );
    },
    pending: () => [...running.keys()],
  };
}
