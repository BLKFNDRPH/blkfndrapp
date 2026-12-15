#!/usr/bin/env bash
#
# Sprint 2 baseline: run one vault through its whole lifecycle on Stellar
# Testnet, on contracts deployed from the reproducible container build, and log
# every transaction.
#
# What it does, in order:
#
#   1. Checks that target/reproducible/wasm/ (bash scripts/reproducible-build.sh)
#      matches contracts/wasm-hashes.txt, so what goes on chain is the source
#      build and nothing else.
#   2. Creates Testnet-only CLI identities (bl-*), funded by Friendbot, and a
#      self-issued test asset BLUSD wrapped as a Stellar Asset Contract.
#   3. Uploads the vault wasm and deploys a separate test set: identity
#      registry, attestation registry and factory, with a short voting window
#      passed to the factory's constructor (--window, default 300 seconds). No
#      contract function is added and no test-only wasm is built.
#   4. One vault, three milestones, four stakers with uneven stakes:
#        create (bond lock + flat fee) -> stake x4 (the last one reaches the
#        goal: end of funding) -> open vote M1 -> 3 votes -> release M1
#        (finalize Approved, by an unrelated account) -> open vote M2 -> 1 vote
#        -> wait out the window -> settle_lapsed_milestone M2 (finalize Failed,
#        bond forfeited, completion record written, by an unrelated account)
#        -> 4 claims (the last one empties the vault: close).
#   5. Fetches the factory's code, the vault wasm the factory stores and the
#      vault instance's code from the chain and compares their sha256 with
#      contracts/wasm-hashes.txt.
#
# The test contracts are used from the CLI only. Nothing here touches the
# blkfndr.com contract set or its environment.
#
# Output, in deployments/testnet-baseline/:
#   contracts.env     the test contract ids, asset, issuer and accounts (public)
#   transactions.tsv  utc, step, tx hash, ledger, result, one row per step
#   verify.txt        the on-chain code hashes against contracts/wasm-hashes.txt
#
# Keys: the bl-* identities are Stellar CLI identities, stored in the CLI's
# config folder (~/.config/stellar), outside this repository. Only public
# addresses and transaction hashes are written here.
#
# Usage:
#   bash scripts/reproducible-build.sh
#   bash scripts/baseline-lifecycle.sh [--window 300]
#
# Environment: STELLAR (path to the Stellar CLI, default `stellar`).

set -euo pipefail

cd "$(dirname "$0")/.."

STELLAR="${STELLAR:-stellar}"
NETWORK="testnet"
RPC_URL="https://soroban-testnet.stellar.org"
EXPLORER="https://stellar.expert/explorer/testnet"
WINDOW=300

while [[ $# -gt 0 ]]; do
  case "$1" in
    --window) WINDOW="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

WASM=target/reproducible/wasm
DIR=deployments/testnet-baseline
TX_LOG="${DIR}/transactions.tsv"
ENV_OUT="${DIR}/contracts.env"
VERIFY_OUT="${DIR}/verify.txt"
UNIT=10000000

# Vault states and attestation outcomes, as the CLI prints them.
STATE_FUNDED=1
STATE_ACTIVE=2
STATE_REFUNDING=4
OUTCOME_FAILED_WITH_FORFEITURE=1

# ── Helpers ────────────────────────────────────────────────────────────────

st() { "${STELLAR}" "$@"; }
# The Windows build of the CLI ends its lines with \r; strip it everywhere.
addr() { st keys address "$1" | tr -d '\r'; }

tx_ledger() {
  curl -s -X POST "${RPC_URL}" -H 'Content-Type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getTransaction\",\"params\":{\"hash\":\"$1\"}}" \
    | grep -oE '"ledger":[0-9]+' | head -1 | cut -d: -f2
}

tx_status() {
  curl -s -X POST "${RPC_URL}" -H 'Content-Type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getTransaction\",\"params\":{\"hash\":\"$1\"}}" \
    | grep -oE '"status":"[A-Z_]+"' | head -1 | cut -d'"' -f4
}

log_tx() {
  local label="$1" hash="$2" ledger status
  ledger=$(tx_ledger "${hash}")
  status=$(tx_status "${hash}")
  printf '%s\t%s\t%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "${label}" "${hash}" "${ledger}" "${status}" >> "${TX_LOG}"
  printf '  %-60s %s (ledger %s, %s)\n' "${label}" "${hash}" "${ledger}" "${status}" >&2
  [[ "${status}" == "SUCCESS" ]] || { echo "FAIL: ${label} did not succeed" >&2; exit 1; }
}

# The transaction hash in the CLI's stderr (it prints an explorer link).
hash_from() { grep -oE '(tx/|Transaction hash is )[0-9a-f]{64}' "$1" | tail -1 | grep -oE '[0-9a-f]{64}' || true; }

# The hash `stellar tx new` prints for a classic transaction.
sig_hash() { grep -oE '(Signing transaction: |tx/)[0-9a-f]{64}' <<<"$1" | tail -1 | grep -oE '[0-9a-f]{64}'; }

# Submit a contract call, log it, print its return value.
call() {
  local label="$1" source="$2" id="$3"; shift 3
  local err out hash
  err=$(mktemp)
  if ! out=$(st contract invoke --id "${id}" --source "${source}" --network "${NETWORK}" -- "$@" 2>"${err}"); then
    echo "FAIL: ${label}" >&2; cat "${err}" >&2; rm -f "${err}"; exit 1
  fi
  hash=$(hash_from "${err}"); rm -f "${err}"
  [[ -n "${hash}" ]] || { echo "FAIL: ${label} was not submitted" >&2; exit 1; }
  log_tx "${label}" "${hash}"
  printf '%s' "${out}" | tr -d '"\r'
}

# Deploy a contract from the container build, log it, print its id.
deploy() {
  local label="$1" wasm="$2"; shift 2
  local err out hash
  err=$(mktemp)
  if ! out=$(st contract deploy --wasm "${WASM}/${wasm}.wasm" --source bl-deployer --network "${NETWORK}" -- "$@" 2>"${err}"); then
    echo "FAIL: ${label}" >&2; cat "${err}" >&2; rm -f "${err}"; exit 1
  fi
  hash=$(hash_from "${err}"); rm -f "${err}"
  [[ -n "${hash}" ]] && log_tx "${label}" "${hash}"
  printf '%s' "${out}" | tr -d '\r' | tail -1
}

read_() {
  st contract invoke --id "$1" --source bl-anyone --network "${NETWORK}" --send=no -- "${@:2}" 2>/dev/null | tr -d '"\r'
}

expect() {
  local label="$1" actual="$2" expected="$3"
  if [[ "${actual}" != "${expected}" ]]; then
    echo "FAIL: ${label}: expected ${expected}, got ${actual}" >&2; exit 1
  fi
  printf '  %-60s %s\n' "check: ${label}" "${actual}" >&2
}

# The vault wasm hash a factory instantiates vaults from (its VaultWasmHash
# instance storage entry; the factory has no getter for it).
stored_vault_hash() {
  st contract read --network "${NETWORK}" --id "$1" --durability persistent --output json 2>/dev/null \
    | tr -d '\n\r "' | grep -oE 'VaultWasmHash\}\]\},val:\{bytes:[0-9a-f]{64}' | grep -oE '[0-9a-f]{64}$'
}

balance() { read_ "${TOKEN}" balance --id "$1"; }
committed_hash() { grep -E "  $1\$" contracts/wasm-hashes.txt | awk '{print $1}'; }

# ── 1. The wasm going on chain is the source build ─────────────────────────

[[ -d "${WASM}" ]] || { echo "No ${WASM}; run bash scripts/reproducible-build.sh first." >&2; exit 1; }
bash scripts/reproducible-build.sh --compare contracts/wasm-hashes.txt --no-build >&2

mkdir -p "${DIR}"
[[ -f "${TX_LOG}" ]] || printf 'utc\tstep\ttransaction\tledger\tresult\n' > "${TX_LOG}"

# ── 2. Accounts and the test asset ─────────────────────────────────────────

echo "Accounts (Testnet only, funded by Friendbot)" >&2
for who in deployer issuer builder s1 s2 s3 s4 anyone; do
  if ! st keys address "bl-${who}" >/dev/null 2>&1; then
    st keys generate "bl-${who}" --network "${NETWORK}" --fund >/dev/null 2>&1
  fi
  printf '  %-12s %s\n' "bl-${who}" "$(addr "bl-${who}")" >&2
done

ASSET="BLUSD:$(addr bl-issuer)"
echo "Test asset ${ASSET}" >&2
err=$(mktemp)
if TOKEN=$(st contract asset deploy --asset "${ASSET}" --source bl-issuer --network "${NETWORK}" 2>"${err}" | tr -d '\r' | tail -1); then
  hash=$(hash_from "${err}"); [[ -n "${hash}" ]] && log_tx "setup: wrap ${ASSET%%:*} as a Stellar Asset Contract" "${hash}"
else
  TOKEN=$(st contract id asset --asset "${ASSET}" --network "${NETWORK}" | tr -d '\r')
fi
rm -f "${err}"
echo "  SAC ${TOKEN}" >&2

# Trustline and a payment from the issuer, per account that holds BLUSD. The
# deployer is the test factory's fee wallet, so it needs a trustline too.
for spec in deployer:0 builder:20 s1:100 s2:100 s3:100 s4:100; do
  who="${spec%%:*}"; amount="${spec#*:}"
  out=$(st tx new change-trust --source "bl-${who}" --line "${ASSET}" --network "${NETWORK}" 2>&1)
  log_tx "setup: bl-${who} trusts ${ASSET%%:*}" "$(sig_hash "${out}")"
  [[ "${amount}" -gt 0 ]] || continue
  out=$(st tx new payment --source bl-issuer --destination "$(addr "bl-${who}")" \
    --asset "${ASSET}" --amount "$(( amount * UNIT ))" --network "${NETWORK}" 2>&1)
  log_tx "setup: issue ${amount} ${ASSET%%:*} to bl-${who}" "$(sig_hash "${out}")"
done

# ── 3. A test contract set from the container build ────────────────────────

DEPLOYER=$(addr bl-deployer)
echo "Contracts (from ${WASM}, voting window ${WINDOW}s)" >&2
err=$(mktemp)
VAULT_WASM_HASH=$(st contract upload --wasm "${WASM}/blkfndr_vault.wasm" --source bl-deployer --network "${NETWORK}" 2>"${err}" | tr -d '\r' | tail -1)
hash=$(hash_from "${err}"); rm -f "${err}"
[[ -n "${hash}" ]] && log_tx "deploy: upload the vault wasm" "${hash}"
expect "uploaded vault wasm is the source build" "${VAULT_WASM_HASH}" "$(committed_hash blkfndr_vault.wasm)"

IDENTITY=$(deploy "deploy: identity registry" blkfndr_identity --admin "${DEPLOYER}")
ATTESTATION=$(deploy "deploy: attestation registry" blkfndr_attestation --admin "${DEPLOYER}")
FACTORY=$(deploy "deploy: factory (voting window ${WINDOW}s)" blkfndr_factory \
  --admin "${DEPLOYER}" --vault_wasm_hash "${VAULT_WASM_HASH}" --fee_wallet "${DEPLOYER}" \
  --platform_fee "${UNIT}" --identity_registry "${IDENTITY}" \
  --attestation_registry "${ATTESTATION}" --voting_window_secs "${WINDOW}" \
  --min_contribution "$(( 5 * UNIT ))" --first_project_id 1)
call "deploy: attestation registry trusts the factory" bl-deployer "${ATTESTATION}" add_factory --factory "${FACTORY}" >/dev/null
call "setup: deployer becomes a KYC attestor" bl-deployer "${IDENTITY}" add_attestor --account "${DEPLOYER}" >/dev/null
call "setup: KYC-approve the builder" bl-deployer "${IDENTITY}" attest --attestor "${DEPLOYER}" \
  --address "$(addr bl-builder)" --kyc_hash "$(printf 'sprint-2 baseline builder' | sha256sum | cut -d' ' -f1)" >/dev/null
printf '  identity %s\n  attestation %s\n  factory %s\n' "${IDENTITY}" "${ATTESTATION}" "${FACTORY}" >&2

# ── 4. The lifecycle ───────────────────────────────────────────────────────

BUILDER=$(addr bl-builder)
echo "Lifecycle: goal 300 BLUSD (100 + 100 + 100), bond 15 BLUSD, fee 1 BLUSD" >&2
CONFIG="{
  \"creator\": \"${BUILDER}\", \"token\": \"${TOKEN}\",
  \"goal\": \"$(( 300 * UNIT ))\", \"deadline\": $(( $(date +%s) + 3 * 24 * 60 * 60 )),
  \"bond_amount\": \"$(( 15 * UNIT ))\",
  \"milestones\": [{\"id\": 1, \"amount\": \"$(( 100 * UNIT ))\"},
                   {\"id\": 2, \"amount\": \"$(( 100 * UNIT ))\"},
                   {\"id\": 3, \"amount\": \"$(( 100 * UNIT ))\"}],
  \"metadata_cid\": \"blkfndr-sprint-2-baseline\"
}"
VAULT=$(call "create: factory deploys the vault; bond 15 locked, fee 1 paid" bl-builder "${FACTORY}" create_vault --config "${CONFIG}")
echo "  vault ${VAULT}" >&2
expect "vault holds the bond" "$(balance "${VAULT}")" "$(( 15 * UNIT ))"

for spec in s1:97 s2:61 s3:59 s4:83; do
  who="${spec%%:*}"; amount="${spec#*:}"
  call "stake: bl-${who} stakes ${amount}" "bl-${who}" "${VAULT}" contribute \
    --contributor "$(addr "bl-${who}")" --amount "$(( amount * UNIT ))" >/dev/null
done
expect "end of funding: the stake that met the goal closed the raise" "$(read_ "${VAULT}" get_state)" "${STATE_FUNDED}"
expect "vault holds stakes + bond" "$(balance "${VAULT}")" "$(( 315 * UNIT ))"

call "open vote: builder opens milestone 1" bl-builder "${VAULT}" open_milestone_vote --milestone_id 1 >/dev/null
for who in s1 s2 s4; do
  call "vote: bl-${who} approves milestone 1" "bl-${who}" "${VAULT}" approve_milestone \
    --contributor "$(addr "bl-${who}")" --milestone_id 1 >/dev/null
done
call "finalize Approved: release milestone 1 (100 to builder), by bl-anyone" bl-anyone "${VAULT}" release_milestone --milestone_id 1 >/dev/null
expect "builder received tranche 1" "$(balance "${BUILDER}")" "$(( (20 - 15 - 1 + 100) * UNIT ))"
expect "vault is Active" "$(read_ "${VAULT}" get_state)" "${STATE_ACTIVE}"

call "open vote: builder opens milestone 2" bl-builder "${VAULT}" open_milestone_vote --milestone_id 2 >/dev/null
call "vote: bl-s1 approves milestone 2 (short of the bar)" bl-s1 "${VAULT}" approve_milestone \
  --contributor "$(addr bl-s1)" --milestone_id 2 >/dev/null
echo "  waiting $(( WINDOW + 30 ))s for milestone 2's window to close" >&2
sleep $(( WINDOW + 30 ))
call "finalize Failed: settle lapsed milestone 2; bond forfeited; record written; by bl-anyone" \
  bl-anyone "${VAULT}" settle_lapsed_milestone --milestone_id 2 >/dev/null
expect "vault is Refunding" "$(read_ "${VAULT}" get_state)" "${STATE_REFUNDING}"
expect "completion record: FailedWithForfeiture" \
  "$(read_ "${ATTESTATION}" get_record --vault "${VAULT}" | grep -oE '"?outcome"?:[0-9]+' | grep -oE '[0-9]+$')" \
  "${OUTCOME_FAILED_WITH_FORFEITURE}"

for who in s1 s2 s3 s4; do
  call "claim: bl-${who} claims stake share + forfeited bond share" "bl-${who}" "${VAULT}" claim_refund \
    --contributor "$(addr "bl-${who}")" >/dev/null
done
expect "close: the last claim emptied the vault" "$(balance "${VAULT}")" "0"

# ── 5. On-chain code against the source build ──────────────────────────────

echo "Verify" >&2
tmp=$(mktemp -d)
st contract fetch --network "${NETWORK}" --id "${FACTORY}" -o "${tmp}/factory.wasm" 2>/dev/null
STORED=$(stored_vault_hash "${FACTORY}")
expect "factory stores the uploaded vault wasm hash" "${STORED}" "${VAULT_WASM_HASH}"
st contract fetch --network "${NETWORK}" --wasm-hash "${STORED}" -o "${tmp}/vault-stored.wasm" 2>/dev/null
st contract fetch --network "${NETWORK}" --id "${VAULT}" -o "${tmp}/vault-instance.wasm" 2>/dev/null
{
  echo "On-chain code against contracts/wasm-hashes.txt, $(date -u +%FT%TZ)"
  printf '%-34s %-64s %s\n' "what" "on-chain sha256" "matches"
  for spec in "factory ${FACTORY}:factory.wasm:blkfndr_factory.wasm" \
              "vault wasm stored by the factory:vault-stored.wasm:blkfndr_vault.wasm" \
              "vault instance ${VAULT}:vault-instance.wasm:blkfndr_vault.wasm"; do
    IFS=: read -r what file name <<<"${spec}"
    got=$(sha256sum "${tmp}/${file}" | cut -d' ' -f1)
    [[ "${got}" == "$(committed_hash "${name}")" ]] && ok=yes || ok=NO
    printf '%-34s %s %s (%s)\n' "${what%% *}" "${got}" "${ok}" "${what}"
  done
} | tee "${VERIFY_OUT}" >&2
rm -rf "${tmp}"
! grep -q ' NO ' "${VERIFY_OUT}" || { echo "FAIL: on-chain code differs from the source build" >&2; exit 1; }

{
  echo "# Sprint 2 baseline test set (scripts/baseline-lifecycle.sh). Testnet, CLI only;"
  echo "# not used by blkfndr.com. Public ids and addresses only."
  echo "NETWORK=${NETWORK}"
  echo "IDENTITY=${IDENTITY}"
  echo "ATTESTATION=${ATTESTATION}"
  echo "FACTORY=${FACTORY}"
  echo "VAULT=${VAULT}"
  echo "VAULT_WASM_HASH=${VAULT_WASM_HASH}"
  echo "VOTING_WINDOW_SECS=${WINDOW}"
  echo "ASSET=${ASSET}"
  echo "TOKEN=${TOKEN}"
  for who in deployer issuer builder s1 s2 s3 s4 anyone; do echo "ACCOUNT_BL_${who^^}=$(addr "bl-${who}")"; done
} > "${ENV_OUT}"

echo "Done. ${TX_LOG}, ${ENV_OUT}, ${VERIFY_OUT}; explorer: ${EXPLORER}/contract/${VAULT}" >&2
