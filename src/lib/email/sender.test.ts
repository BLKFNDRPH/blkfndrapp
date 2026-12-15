import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_FROM, emailSender } from "./sender.ts";

test("unset or blank uses the default", () => {
  for (const raw of [undefined, "", "  ", '""', "\n"]) {
    assert.deepEqual(emailSender(raw), { from: DEFAULT_FROM });
  }
});

test("well-formed senders pass through, quotes and whitespace stripped", () => {
  const named = "BLKFNDR <hello@mail.blkfndr.com>";
  for (const raw of [named, ` ${named}\n`, `"${named}"`, `'${named}'`]) {
    assert.deepEqual(emailSender(raw), { from: named });
  }
  assert.deepEqual(emailSender("hello@blkfndr.com"), { from: "hello@blkfndr.com" });
});

test("malformed senders fall back to the default and say why", () => {
  for (const raw of ["BLKFNDR notifications@blkfndr.com", "BLKFNDR", "<notifications@blkfndr.com", "a@b", '"BLKFNDR" <a@b.com>']) {
    const result = emailSender(raw);
    assert.equal(result.from, DEFAULT_FROM, raw);
    assert.match(result.problem ?? "", /EMAIL_FROM/);
  }
});
