# Testnet lifecycle run

_Sprint 2 task 1 (baseline). Run on 2026-12-15 between 06:58 and 07:09 UTC on
Stellar Testnet, with `scripts/baseline-lifecycle.sh` and Stellar CLI 30.0.1._

**Result: all 36 transactions succeeded, and every balance and state check
passed. The test factory, the vault wasm it stores and the vault instance
deployed on chain all match `contracts/wasm-hashes.txt`.**

The raw output is committed with this page, in `deployments/testnet-baseline/`:

- `transactions.tsv`: the UTC time, step, transaction hash, ledger and result
  of every transaction. It keeps the run readable after a Testnet reset removes
  the explorer pages.
- `contracts.env`: the test contract ids, the test asset and the accounts'
  public addresses.
- `verify.txt`: the on-chain code hashes compared with
  `contracts/wasm-hashes.txt`.

## What was deployed

Everything was deployed from `target/reproducible/wasm/`, the container build
(`bash scripts/reproducible-build.sh`). Before the first transaction, the
script compared that build's hashes with `contracts/wasm-hashes.txt` and got
`MATCH: all 8 contract hashes are identical`. The test set is used from the CLI
only. The contract ids and environment of blkfndr.com were not touched.

| What | Id |
|---|---|
| Factory (300 s voting window, set through the existing `voting_window_secs` constructor parameter) | [`CAUCV5NZET4LMLIIBAB76TXB2CRKHRK4DSXHLQJXQ622GDBG4OZYHNZP`](https://stellar.expert/explorer/testnet/contract/CAUCV5NZET4LMLIIBAB76TXB2CRKHRK4DSXHLQJXQ622GDBG4OZYHNZP) |
| Vault (the test factory's project 1) | [`CBZQHIC5OYJC44A5ECAVKVAZOIT7KZKWXRYVPZ72ZIGKMLEOS5PTPWBF`](https://stellar.expert/explorer/testnet/contract/CBZQHIC5OYJC44A5ECAVKVAZOIT7KZKWXRYVPZ72ZIGKMLEOS5PTPWBF) |
| Identity registry | [`CAF333GOSFGDOBOILB2TRDE3JUSTCVXK77QJPFZQI3K2S2E263GQYNP5`](https://stellar.expert/explorer/testnet/contract/CAF333GOSFGDOBOILB2TRDE3JUSTCVXK77QJPFZQI3K2S2E263GQYNP5) |
| Attestation registry (holds the completion record) | [`CC4XYNVSDNTTZO4X2RZOFG3D73MVWWVT4TDYVDAPNMH7D666URGN6CO4`](https://stellar.expert/explorer/testnet/contract/CC4XYNVSDNTTZO4X2RZOFG3D73MVWWVT4TDYVDAPNMH7D666URGN6CO4) |
| Test asset `BLUSD`, as a Stellar Asset Contract | [`CBIUDD2N3BKDYUOWWSDIENMLRLKOW47KRNMUQPFKMY7TPSELMSU4T3DX`](https://stellar.expert/explorer/testnet/contract/CBIUDD2N3BKDYUOWWSDIENMLRLKOW47KRNMUQPFKMY7TPSELMSU4T3DX) |
| `BLUSD` issuer (`bl-issuer`) | [`GALFKEGJONKSGTBHZZDHF2GMEPCK4WT35GO6LBVUACRDFLAU2PPVIB4H`](https://stellar.expert/explorer/testnet/account/GALFKEGJONKSGTBHZZDHF2GMEPCK4WT35GO6LBVUACRDFLAU2PPVIB4H) |
| Builder (`bl-builder`) | [`GB5X4HBDNFOS3GR6RZTNZAPAQP7U4QSXTXJFOQD4I3LGBX6UN6QVV3YC`](https://stellar.expert/explorer/testnet/account/GB5X4HBDNFOS3GR6RZTNZAPAQP7U4QSXTXJFOQD4I3LGBX6UN6QVV3YC) |
| Stakeholder `bl-s1` | [`GAA4SPANEMXTYZAO5DZGAMLEUR3M7MU7ECHHPBQMOUDIXGEOGQQMFOJ3`](https://stellar.expert/explorer/testnet/account/GAA4SPANEMXTYZAO5DZGAMLEUR3M7MU7ECHHPBQMOUDIXGEOGQQMFOJ3) |
| Stakeholder `bl-s2` | [`GC6SL4DEC57IRI4BGFQBHNFQ5ZZMWJLR3MOS4NOEJA4OYSWT45CTTGDM`](https://stellar.expert/explorer/testnet/account/GC6SL4DEC57IRI4BGFQBHNFQ5ZZMWJLR3MOS4NOEJA4OYSWT45CTTGDM) |
| Stakeholder `bl-s3` | [`GDESIAT6K4QABYQ6YY7TKDGNBCORPX2FTEXWJREOCR3NMKBEBSCAW2PH`](https://stellar.expert/explorer/testnet/account/GDESIAT6K4QABYQ6YY7TKDGNBCORPX2FTEXWJREOCR3NMKBEBSCAW2PH) |
| Stakeholder `bl-s4` | [`GB5BDS73FEKJKVHQRVUA4YN6LGRLAC6MZ6XVRSH3HZGMSMN24GFRJZR5`](https://stellar.expert/explorer/testnet/account/GB5BDS73FEKJKVHQRVUA4YN6LGRLAC6MZ6XVRSH3HZGMSMN24GFRJZR5) |
| Unrelated account that finalized (`bl-anyone`) | [`GCZFKN2HUSVQJAJQTVXEXACPKDMMVYYINDHY3Z2TBM2MBNDKXRGKUSV5`](https://stellar.expert/explorer/testnet/account/GCZFKN2HUSVQJAJQTVXEXACPKDMMVYYINDHY3Z2TBM2MBNDKXRGKUSV5) |
| Deployer, also the test factory's admin and fee wallet (`bl-deployer`) | [`GCPF5IMGGXX6OI2ZXGRELUIP6N5V3F75GJRKBVBRI2OPGVXRZEYNU3CZ`](https://stellar.expert/explorer/testnet/account/GCPF5IMGGXX6OI2ZXGRELUIP6N5V3F75GJRKBVBRI2OPGVXRZEYNU3CZ) |

No contract function was added and no test-only wasm was built. The test
factory's admin is the test deployer key, as on live (gap G-02 in
[gaps.md](gaps.md)). That key was used only for the setup rows below.

**Keys.** The `bl-*` identities are Testnet-only Stellar CLI identities funded
by Friendbot. They are stored in the CLI's config folder on the machine that
ran the script (`~/.config/stellar/identity/`), outside the repository. Only
public addresses and transaction hashes are written here. CI holds no key and
makes no network calls.

## The lifecycle: one vault, three milestones of 100 BLUSD, a 15 BLUSD bond

Four stakeholders put in uneven stakes of 97, 61, 59 and 83 BLUSD (goal 300).
Milestone 1 is approved and released. Milestone 2 fails and forfeits the bond.
Milestone 3 is never opened.

| # | UTC | Step | Transaction | Ledger | Result |
|---|---|---|---|---|---|
| 1 | 07:00:56 | create: factory deploys the vault; bond 15 locked, fee 1 paid | [`add1c03a…1cef`](https://stellar.expert/explorer/testnet/tx/add1c03aaddebd6625ad092a03c6c18d26f449e452a738a3f8c76a30ea241cef) | 6258880 | SUCCESS |
| 2 | 07:01:06 | stake: bl-s1 stakes 97 | [`edf2a5aa…eac4`](https://stellar.expert/explorer/testnet/tx/edf2a5aa1e8765ae44bba7bcceea3c83296f2b1c38c8d4e67e023958ff29eac4) | 6258882 | SUCCESS |
| 3 | 07:01:16 | stake: bl-s2 stakes 61 | [`87422e6d…1ee2`](https://stellar.expert/explorer/testnet/tx/87422e6d8ec9a470a35016f4876c7d149f83d52274845177bec73b87783c1ee2) | 6258884 | SUCCESS |
| 4 | 07:01:26 | stake: bl-s3 stakes 59 | [`8ceedbe2…62bd`](https://stellar.expert/explorer/testnet/tx/8ceedbe2d904f3a7643c608dd956f0a1353fe0f1a223822d31ef3a2b53cd62bd) | 6258886 | SUCCESS |
| 5 | 07:01:36 | stake: bl-s4 stakes 83 | [`7074c0da…2331`](https://stellar.expert/explorer/testnet/tx/7074c0da0fa626ca8162353658ced48f67e513fc665c7b1f831ec5d604252331) | 6258888 | SUCCESS |
| 6 | 07:01:47 | open vote: builder opens milestone 1 | [`cb02ec90…4539`](https://stellar.expert/explorer/testnet/tx/cb02ec90fad738de4017b804786ce6c359df4ac1cf79603dbca29786eec64539) | 6258890 | SUCCESS |
| 7 | 07:02:16 | vote: bl-s1 approves milestone 1 | [`830c3bc9…c53d`](https://stellar.expert/explorer/testnet/tx/830c3bc9aa500e007f6443f7261863edf0c4a7bd77aa93d27f04a987928bc53d) | 6258896 | SUCCESS |
| 8 | 07:02:26 | vote: bl-s2 approves milestone 1 | [`765c96c1…42d2`](https://stellar.expert/explorer/testnet/tx/765c96c11d2f492cd49d714d4cd6ac9f7d95ac15eafa38fa32fa5e7c9bc042d2) | 6258898 | SUCCESS |
| 9 | 07:02:36 | vote: bl-s4 approves milestone 1 | [`6ddda606…1451`](https://stellar.expert/explorer/testnet/tx/6ddda60697305f592929852797c4589d77b503c81ae1f7d00bdbda158ce21451) | 6258900 | SUCCESS |
| 10 | 07:02:41 | finalize Approved: release milestone 1 (100 to builder), by bl-anyone | [`1b10d38c…6e94`](https://stellar.expert/explorer/testnet/tx/1b10d38c3fbdca961f35ca56ceea676fdeb56564a63b270f0b27b88d28de6e94) | 6258901 | SUCCESS |
| 11 | 07:02:53 | open vote: builder opens milestone 2 | [`0b0155f1…4a11`](https://stellar.expert/explorer/testnet/tx/0b0155f1899242b944862e4ede5161ebb90705262a2acbe8c0563f83671c4a11) | 6258903 | SUCCESS |
| 12 | 07:03:03 | vote: bl-s1 approves milestone 2 (short of the bar) | [`1c631615…095e`](https://stellar.expert/explorer/testnet/tx/1c631615a812dfdf388c16e1125273fdf3220acbd1f226eba0d01040ed10095e) | 6258905 | SUCCESS |
| 13 | 07:08:43 | finalize Failed: settle lapsed milestone 2; bond forfeited; record written; by bl-anyone | [`1b153496…66a7`](https://stellar.expert/explorer/testnet/tx/1b153496e529942d80b4c49467d2c14bcbfd567d49d0e92fda32ab82dace66a7) | 6258973 | SUCCESS |
| 14 | 07:08:51 | claim: bl-s1 claims stake share + forfeited bond share | [`a8ec7a87…a951`](https://stellar.expert/explorer/testnet/tx/a8ec7a87ef613e51b8512760693acce797e123a2d8f32795bcc12ae721c7a951) | 6258975 | SUCCESS |
| 15 | 07:09:01 | claim: bl-s2 claims stake share + forfeited bond share | [`bc88a182…eb2d`](https://stellar.expert/explorer/testnet/tx/bc88a182d9265d6337eaf2dd572cba0d267711048c1cc4e531dbf742e777eb2d) | 6258977 | SUCCESS |
| 16 | 07:09:11 | claim: bl-s3 claims stake share + forfeited bond share | [`d09f799d…ac54`](https://stellar.expert/explorer/testnet/tx/d09f799d755d0cbe4504474c2300b1d73c6755b38945d279b8c865b67b6dac54) | 6258979 | SUCCESS |
| 17 | 07:09:16 | claim: bl-s4 claims stake share + forfeited bond share | [`b2a1a95d…7461`](https://stellar.expert/explorer/testnet/tx/b2a1a95d5b4e5baca726837c6e0e74c5d4c74c39a8262f7ad839f5110e237461) | 6258980 | SUCCESS |

How each documented step maps to the run (Business Logic, states and
transitions):

| Documented step | Rows | Live entry point | Checked after the step |
|---|---|---|---|
| create + bond lock | 1 | `create_vault` (factory), which calls `initialize` (vault) | the vault holds the 15 BLUSD bond; the 1 BLUSD fee went to the fee wallet |
| stake | 2–5 | `contribute`, signed by each stakeholder | the vault holds 300 in stakes plus the 15 bond |
| end of funding | 5 | the stake that reaches the goal moves Raising to Funded. The live contract has no separate call (G-11) | `get_state` = 1 (Funded) |
| open vote | 6, 11 | `open_milestone_vote`, signed by the builder | |
| vote | 7–9, 12 | `approve_milestone`, signed by each stakeholder | |
| finalize Approved (tranche paid) | 10 | `release_milestone`, sent by `bl-anyone` with no party's signature. Live allows it as soon as the vote carries (G-06) | the builder's balance went from 4 to 104 BLUSD; `get_state` = 2 (Active) |
| finalize Failed + forfeiture + completion record | 13 | `settle_lapsed_milestone`, sent by `bl-anyone` after the 300 s window | `get_state` = 4 (Refunding, G-12); the record's outcome is 1 (FailedWithForfeiture) |
| claim | 14–17 | `claim_refund`, signed by each stakeholder | |
| close | 17 | the last claim empties the vault. The live contract has no separate close call (G-13) | vault balance 0 |

### Money check

After milestone 2 failed, the vault held 200 BLUSD of unreleased stakes plus
the 15 BLUSD bond, 215 in total. It was shared pro rata to stake:

| Stakeholder | Stake | Claimed | Expected (stake / 300 × 215) |
|---|---|---|---|
| bl-s1 | 97 | 69.5166666 | 69.5166666… |
| bl-s2 | 61 | 43.7166666 | 43.7166666… |
| bl-s3 | 59 | 42.2833333 | 42.2833333… |
| bl-s4 (last claimant) | 83 | 59.4833335 | 59.4833333…, plus 0.0000002 of rounding dust |
| **Total** | 300 | **215.0000000** | 215 |

Amounts round down and the last claimant receives the dust, so the vault ends
at exactly 0. The builder started with 20 BLUSD, paid the 15 bond and the 1
fee, and received tranche 1 of 100, ending with 104. The bond was forfeited.

The balances were read with the token's `balance` after the run.

### Completion record

`get_record --vault CBZQHIC5OYJC44A5ECAVKVAZOIT7KZKWXRYVPZ72ZIGKMLEOS5PTPWBF` on the test attestation registry, read after the
run:

```json
{"bond_posted":"150000000","builder":"GB5X4HBDNFOS3GR6RZTNZAPAQP7U4QSXTXJFOQD4I3LGBX6UN6QVV3YC","closed_at":1797318518,
 "milestones_approved":1,"milestones_total":3,"outcome":1,"project_id":1,
 "total_raised":"3000000000","vault":"CBZQHIC5OYJC44A5ECAVKVAZOIT7KZKWXRYVPZ72ZIGKMLEOS5PTPWBF"}
```

The vault's own `get_info` now reads `bond_returned: true` even though the bond
was forfeited. The contract uses that flag to mean the bond has left the
builder's hands, not that it went back to the builder. The completion record
(outcome 1) is the authoritative statement.

## Setup and deployment transactions

| # | UTC | Step | Transaction | Ledger | Result |
|---|---|---|---|---|---|
| 1 | 06:58:27 | setup: wrap BLUSD as a Stellar Asset Contract | [`1a7288e9…7b8b`](https://stellar.expert/explorer/testnet/tx/1a7288e95951ebdf0abbe67041ea94b7df1ba36246b8829478eea82892c87b8b) | 6258850 | SUCCESS |
| 2 | 06:58:32 | setup: bl-deployer trusts BLUSD | [`f5f461e2…2d5b`](https://stellar.expert/explorer/testnet/tx/f5f461e205e08e80c45df2febd67d91cc1161f04c0b6e770329bc2bbf8662d5b) | 6258851 | SUCCESS |
| 3 | 06:58:36 | setup: bl-builder trusts BLUSD | [`d7ddec1b…20f7`](https://stellar.expert/explorer/testnet/tx/d7ddec1b32132367e7677964e74f53bd03b17df7e6b744f46e2ad5f4436520f7) | 6258852 | SUCCESS |
| 4 | 06:58:41 | setup: issue 20 BLUSD to bl-builder | [`0e986819…dc1d`](https://stellar.expert/explorer/testnet/tx/0e986819496df3e7810bdafec3ef267b11aaad4cc1402eff59450c308c34dc1d) | 6258853 | SUCCESS |
| 5 | 06:58:46 | setup: bl-s1 trusts BLUSD | [`f2ffa5c9…a436`](https://stellar.expert/explorer/testnet/tx/f2ffa5c963b5ad5f6a927f6ab1ebaccd09fc9580256f1937ff49fcbbdcc5a436) | 6258854 | SUCCESS |
| 6 | 06:58:51 | setup: issue 100 BLUSD to bl-s1 | [`f5350191…304a`](https://stellar.expert/explorer/testnet/tx/f5350191878e724f5290723e5480fa3aab94e15bf0770055449967efba1f304a) | 6258855 | SUCCESS |
| 7 | 06:58:56 | setup: bl-s2 trusts BLUSD | [`951834ea…2261`](https://stellar.expert/explorer/testnet/tx/951834ea50c3d6a2e62c918e8601c45525fae14da7b31756a2e1906ddef62261) | 6258856 | SUCCESS |
| 8 | 06:59:01 | setup: issue 100 BLUSD to bl-s2 | [`7d520e1e…bcfb`](https://stellar.expert/explorer/testnet/tx/7d520e1e8da783e31b28a156956eda30de91eb86dce3ed12a0b6f2404b23bcfb) | 6258857 | SUCCESS |
| 9 | 06:59:06 | setup: bl-s3 trusts BLUSD | [`dcc55d5d…81a5`](https://stellar.expert/explorer/testnet/tx/dcc55d5d2a6865e5661bd12904ee072675f2d376b0ccc896203f38eb533b81a5) | 6258858 | SUCCESS |
| 10 | 06:59:11 | setup: issue 100 BLUSD to bl-s3 | [`ced6fab6…1662`](https://stellar.expert/explorer/testnet/tx/ced6fab6ef7328efc133bd0de6164e0fec89357338da3e7aa7fc8712684e1662) | 6258859 | SUCCESS |
| 11 | 06:59:16 | setup: bl-s4 trusts BLUSD | [`ab0cb222…2bbf`](https://stellar.expert/explorer/testnet/tx/ab0cb222aae016a4955ad8d408574f81c77932b78967ff246ca8175a81a52bbf) | 6258860 | SUCCESS |
| 12 | 06:59:21 | setup: issue 100 BLUSD to bl-s4 | [`749e0200…595f`](https://stellar.expert/explorer/testnet/tx/749e0200ca6ef3704d4496738f31a00b8037442f786b73f016f12a91c7b8595f) | 6258861 | SUCCESS |
| 13 | 06:59:33 | deploy: upload the vault wasm | [`e53e6f8f…df94`](https://stellar.expert/explorer/testnet/tx/e53e6f8fad8e66ee70b8a4cf0c97ccb1df150502ecd66ce6bb660e59d5dddf94) | 6258863 | SUCCESS |
| 14 | 06:59:51 | deploy: identity registry | [`14766cb7…1a56`](https://stellar.expert/explorer/testnet/tx/14766cb7d888582ab195679170f9cbe072df283f25c4cc84f99dbd2f0c7e1a56) | 6258867 | SUCCESS |
| 15 | 07:00:06 | deploy: attestation registry | [`7b5373be…edf8`](https://stellar.expert/explorer/testnet/tx/7b5373be9d5d4c65437e41a794e28121004d956637c03f959775320807f7edf8) | 6258870 | SUCCESS |
| 16 | 07:00:22 | deploy: factory (voting window 300s) | [`64132be1…88e5`](https://stellar.expert/explorer/testnet/tx/64132be10f236b7a3ddbd77b8de44d413cbd6a07259e8705dde4e7b7cbfb88e5) | 6258873 | SUCCESS |
| 17 | 07:00:31 | deploy: attestation registry trusts the factory | [`4726c32c…91f2`](https://stellar.expert/explorer/testnet/tx/4726c32cecb7dfb8d26a551465c3fc6f8eed10a31f5a33ba92a12f14d0a491f2) | 6258875 | SUCCESS |
| 18 | 07:00:41 | setup: deployer becomes a KYC attestor | [`23dedb13…6201`](https://stellar.expert/explorer/testnet/tx/23dedb137efcc032b6cad46e2f52585c0a928633564d0642b4b1180ef5f66201) | 6258877 | SUCCESS |
| 19 | 07:00:51 | setup: KYC-approve the builder | [`d2379bda…44b6`](https://stellar.expert/explorer/testnet/tx/d2379bda0ce707942c41fb0eeb24bc3df32c536075e01f429ee546673cbc44b6) | 6258879 | SUCCESS |

## On-chain code compared with the source build

From `verify.txt`. Each item was fetched with `stellar contract fetch` and
hashed with `sha256sum`, following the steps in [verify-code.md](verify-code.md):

| What | On-chain sha256 | Line in `contracts/wasm-hashes.txt` | Match |
|---|---|---|---|
| Test factory `CAUCV5NZET4LMLIIBAB76TXB2CRKHRK4DSXHLQJXQ622GDBG4OZYHNZP` | `75c35433296eea090f6bb59faa3c73425c0eeb614e8334125426d6326fb3919c` | `blkfndr_factory.wasm` | yes |
| Vault wasm stored by the test factory | `279f6d777ee69c6031fd0e28abae27fec3f430108e2dc9e3ce7499f9e650f726` | `blkfndr_vault.wasm` | yes |
| Vault instance `CBZQHIC5OYJC44A5ECAVKVAZOIT7KZKWXRYVPZ72ZIGKMLEOS5PTPWBF` | `279f6d777ee69c6031fd0e28abae27fec3f430108e2dc9e3ce7499f9e650f726` | `blkfndr_vault.wasm` | yes |

## How long the links last

The contract instance TTLs were read at ledger 6258989 (2026-12-15, 07:10 UTC).
They live until these ledgers: vault 6777380, factory 6777280, identity
registry 6777279, attestation registry 6777373. At about 5 s per ledger, that
is roughly 30 days, so until around 2027-01-14 unless they are extended. The
vault and factory code entries expire at the same time (6777380 and 6777280).
A Testnet reset also removes them. The hashes, ledgers and results in
`transactions.tsv` stay as the record either way.

## Re-running

```bash
bash scripts/reproducible-build.sh
bash scripts/baseline-lifecycle.sh            # --window 300 by default
```

The run takes about 11 minutes, most of it spent waiting for milestone 2's
window to close. If the CLI is not on `PATH`, set `STELLAR` to its path. A
re-run reuses the `bl-*` identities and the `BLUSD` contract and deploys a new
test set. It appends to `transactions.tsv` and overwrites `contracts.env` and
`verify.txt`.
