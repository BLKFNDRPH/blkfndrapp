# Sprint 2 baseline

_Task 1 of Sprint 2: confirm the live stack, make the contract build
reproducible, and cover the core vault lifecycle with tests and CI. 2026-12-15._

| Checklist item | Evidence |
|---|---|
| 1. Stack note: contract platform, language, frontend, hosting, indexer | [stack.md](stack.md) |
| 2. Two clean builds give the same code hashes | [build-hashes.md](build-hashes.md), [`contracts/wasm-hashes.txt`](../../../contracts/wasm-hashes.txt), CI step "Compare with the committed hashes" |
| 3. Published way to compare a deployed vault and the factory with the source build | [verify-code.md](verify-code.md), [docs/reproducible-build.md](../../reproducible-build.md) |
| 4. Contract tests for every fund-moving path | [test-map.md](test-map.md), `contracts/blkfndr-vault/src/test.rs` |
| 5. CI builds and tests on every push and pull request | [`.github/workflows/ci.yml`](../../../.github/workflows/ci.yml), contracts job |
| 6. Testnet lifecycle run with a transaction link per step | [testnet-run.md](testnet-run.md), [`deployments/testnet-baseline/`](../../../deployments/testnet-baseline/) (run on 2026-12-15: 36 transactions, all successful), [`scripts/baseline-lifecycle.sh`](../../../scripts/baseline-lifecycle.sh) |
| 7. Differences between the live contracts and the Business Logic rules | [gaps.md](gaps.md) |
