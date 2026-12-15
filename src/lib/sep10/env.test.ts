import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@stellar/stellar-sdk";
import { readSecretEnv } from "./env.ts";

test("pasted secrets keep working with stray whitespace or quotes", () => {
  const seed = Keypair.random().secret();
  for (const raw of [seed, ` ${seed}`, `${seed}\n`, `${seed}\r\n`, `"${seed}"`, `'${seed}'`, ` "${seed}" `]) {
    const value = readSecretEnv(raw);
    assert.equal(value, seed, JSON.stringify(raw.replace(seed, "<seed>")));
    assert.doesNotThrow(() => Keypair.fromSecret(value!));
  }
});

test("missing, empty and blank values read as unset", () => {
  for (const raw of [undefined, "", "   ", '""', "''", "\n"]) {
    assert.equal(readSecretEnv(raw), undefined);
  }
});

test("only matching outer quotes are removed", () => {
  assert.equal(readSecretEnv(`"abc'`), `"abc'`);
  assert.equal(readSecretEnv(`a"b"c`), `a"b"c`);
});
