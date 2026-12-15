# Build hashes from two clean builds

_Sprint 2 task 1 (baseline). The build is reproducible when every column
agrees and equals [`contracts/wasm-hashes.txt`](../../../contracts/wasm-hashes.txt)._

Build: `bash scripts/reproducible-build.sh` (Dockerfile.contracts), base image
`rust:1.81.0-slim-bookworm@sha256:f9fb6bdb0483de4ade93b262a3f6cf8c2985fca1d34784914bbcabd5a34d3197`,
platform `linux/amd64`, rustc 1.81.0 (eeb90cda1 2024-09-04), cargo 1.81.0
(2dbb1af80 2024-08-20). Hashed file: `target/wasm32-unknown-unknown/release/<name>.wasm`,
not optimized.

| Contract | Machine 1: Windows 11, Docker Desktop 29.10.1, fresh clone of `main` `4d34493`, 2026-12-15 | Machine 2: GitHub Actions `ubuntu-latest` (Linux 7.0.0-1020-azure), PR #235 merge commit `94732b5`, [run 49481108698](https://github.com/BLKFNDRPH/blkfndrapp/actions/runs/49481108698), 2026-12-15 |
|---|---|---|
| `blkfndr_admin.wasm` | `09093d63a24d6dde373a8a0e2e8559399364653ef74c0d4a7b82e0576b598a74` | `09093d63a24d6dde373a8a0e2e8559399364653ef74c0d4a7b82e0576b598a74` |
| `blkfndr_attestation.wasm` | `696c184c7d2efebb6ec9ae22a259b052a555ce290c05405c276f5094c86ea5d1` | `696c184c7d2efebb6ec9ae22a259b052a555ce290c05405c276f5094c86ea5d1` |
| `blkfndr_factory.wasm` | `75c35433296eea090f6bb59faa3c73425c0eeb614e8334125426d6326fb3919c` | `75c35433296eea090f6bb59faa3c73425c0eeb614e8334125426d6326fb3919c` |
| `blkfndr_identity.wasm` | `3a57c1c98517ff11c16466e29e07a6b7e0278556c7dc9c2e749ffca5c8c55d25` | `3a57c1c98517ff11c16466e29e07a6b7e0278556c7dc9c2e749ffca5c8c55d25` |
| `blkfndr_operations.wasm` | `795219e82c169bf0d209abe24e210c0bb2605a3c7178e9410f9325fbf5cbcd13` | `795219e82c169bf0d209abe24e210c0bb2605a3c7178e9410f9325fbf5cbcd13` |
| `blkfndr_report_anchor.wasm` | `2c1947668c448196147ae5bc294016a2c66598ab52090012064d809604d766ca` | `2c1947668c448196147ae5bc294016a2c66598ab52090012064d809604d766ca` |
| `blkfndr_treasury.wasm` | `a07bc16f6aaa7a6c8b35da4213b05d39c1577d5eda2bf5a7acbf1792aa0b96ab` | `a07bc16f6aaa7a6c8b35da4213b05d39c1577d5eda2bf5a7acbf1792aa0b96ab` |
| `blkfndr_vault.wasm` | `279f6d777ee69c6031fd0e28abae27fec3f430108e2dc9e3ce7499f9e650f726` | `279f6d777ee69c6031fd0e28abae27fec3f430108e2dc9e3ce7499f9e650f726` |

Both columns are identical, line for line, and equal `contracts/wasm-hashes.txt`
(CI step "Compare with the committed hashes" passed). Machine 2 was a fresh
runner checkout built from the same pinned base image digest.

Machine 1 also matches the hashes recorded on 2026-11-27 in
`docs/reproducible-build.md`, and gives the same hashes again after this
branch's test-only changes (`contracts/blkfndr-vault/src/test.rs`).

CI compares its own build with `contracts/wasm-hashes.txt` on every push and
fails on any difference, and uploads its wasm, `wasm-hashes.txt` and
`build-info.txt` as the `soroban-contracts` artifact.
