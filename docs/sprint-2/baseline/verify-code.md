# Verify a deployed vault or factory against the source

_Sprint 2 task 1 (baseline), 2026-12-15. The build itself is described in
[docs/reproducible-build.md](../../reproducible-build.md)._

Anyone can check that the code running on chain is the code in this
repository. You compare three hashes with the source build:

1. the **factory's** code hash;
2. the **vault wasm hash the factory stores**, which every new vault is
   instantiated from;
3. each **vault instance's** code hash.

## What gets hashed

The file hashed is `target/wasm32-unknown-unknown/release/<contract>.wasm`, the
plain `cargo build --release` output of `scripts/build-contracts.sh`, built in
the pinned container. It is **not** optimized: there is no `stellar contract
optimize` step and no `stellar contract build`, because the CLI writes its own
metadata into the wasm. Deploying uploads these bytes unchanged, so their
sha256 is the on-chain code hash. `scripts/reproducible-build.sh` copies them to
`target/reproducible/wasm/`.

The expected hashes are committed in
[`contracts/wasm-hashes.txt`](../../../contracts/wasm-hashes.txt). CI rebuilds on
every push and fails if its build differs.

## You need

- git, bash (Git Bash on Windows) and Docker, to rebuild (optional; you can
  trust the committed hashes and CI's artifact instead);
- the Stellar CLI, any recent version, for `contract fetch` and `contract read`
  (these steps were run with 30.0.1). The CLI version does not affect the
  build, because the CLI never touches the wasm that is hashed.

## Steps

```bash
git clone https://github.com/BLKFNDRPH/blkfndrapp.git && cd blkfndrapp
git checkout <commit>                      # the commit you want to check
bash scripts/reproducible-build.sh         # optional: rebuild, prints MATCH/MISMATCH below
bash scripts/reproducible-build.sh --compare contracts/wasm-hashes.txt --no-build

FACTORY=C...                               # e.g. NEXT_PUBLIC_BLKFNDR_FACTORY_CONTRACT_ID
VAULT=C...                                 # a project's vault (factory get_vault --project_id N)

# 1. The factory's code
stellar contract fetch --network testnet --id "$FACTORY" -o factory.wasm
sha256sum factory.wasm

# 2. The vault wasm the factory deploys (instance storage key VaultWasmHash).
#    The app shows the same value at GET /api/vault-wasm-hash.
stellar contract read --network testnet --id "$FACTORY" --durability persistent --output json \
  | tr -d '\n\r "' | grep -oE 'VaultWasmHash\}\]\},val:\{bytes:[0-9a-f]{64}' | grep -oE '[0-9a-f]{64}$'

# 3. A vault instance's code
stellar contract fetch --network testnet --id "$VAULT" -o vault.wasm
sha256sum vault.wasm

grep -E 'blkfndr_(factory|vault)\.wasm' contracts/wasm-hashes.txt
```

The code is verified when hash 1 equals the `blkfndr_factory.wasm` line, and
hashes 2 and 3 equal the `blkfndr_vault.wasm` line. To check a hash without
fetching an instance, `stellar contract fetch --network testnet --wasm-hash
<hash> -o x.wasm` downloads the code by hash.

## Demonstrated

**On a Testnet deployment built from source.** `scripts/baseline-lifecycle.sh`
deploys a test factory from the container build, runs the lifecycle and then
performs the three comparisons above. Run on 2026-12-15, all three match:
the test factory `CAUCV5NZ…HNZP` is `75c35433…919c` (`blkfndr_factory.wasm`),
and both the vault wasm it stores and the vault instance `CBZQHIC5…PWBF` are
`279f6d77…f726` (`blkfndr_vault.wasm`). See
`deployments/testnet-baseline/verify.txt` and [testnet-run.md](testnet-run.md).

**On the live blkfndr.com contracts (2026-12-15).** They do not match:

| What | On chain | Source build (`contracts/wasm-hashes.txt`) | Match |
|---|---|---|---|
| Factory `CBRUIRJX…PLINO` | `eb20ce0fb7caf8fc1079c35f64cc0f972722c217f37a223c2c0d1195d19cab77` | `75c35433296eea090f6bb59faa3c73425c0eeb614e8334125426d6326fb3919c` | no |
| Vault wasm stored by the factory | `e9009410b9cbb4c5bfb7cca747812dcad6a044d09c648a1e392a84fe7e182d95` | `279f6d777ee69c6031fd0e28abae27fec3f430108e2dc9e3ce7499f9e650f726` | no |
| Vault, project 14 `CBMTNG2F…PYYY` | `e9009410…2d95` | `279f6d77…f726` | no |
| Vault, project 28 `CCGTKQV5…C5DZ` | `e9009410…2d95` | `279f6d77…f726` | no |

Both live hashes are exactly the Windows host build of the current source
recorded in `docs/reproducible-build.md` (factory `eb20ce0f…`, vault
`e9009410…`). A host build embeds the builder's Windows cargo path in panic
strings, so only a Windows machine with the same user name and cargo location
can reproduce it. The live contracts therefore cannot be verified from source
by a third party until they are redeployed from the container build. This is
gap G-01 in [gaps.md](gaps.md). Redeploying is outside this task.
