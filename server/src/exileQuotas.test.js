import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_QUOTAS, readQuotas, validQuotas } from "./exileQuotas.js";

test("quota validation rejects incomplete, unknown, negative and fractional targets", () => {
  assert.equal(validQuotas(DEFAULT_QUOTAS), true);
  for (const value of [null, {}, { ...DEFAULT_QUOTAS, unknown: 1 },
    { ...DEFAULT_QUOTAS, 795535395: -1 }, { ...DEFAULT_QUOTAS, 795535395: 1.5 }]) {
    assert.ok(!validQuotas(value));
  }
});

test("saved quotas replace defaults and invalid stored data falls back safely", async () => {
  const saved = { ...DEFAULT_QUOTAS, 795535395: 35_000_000 };
  assert.deepEqual(await readQuotas({ OSHI_WARS_KV: { get: async () => saved } }), saved);
  assert.deepEqual(await readQuotas({ OSHI_WARS_KV: { get: async () => ({ ...saved, 702265397: 22_000_000 }) } }), saved);
  assert.deepEqual(await readQuotas({ OSHI_WARS_KV: { get: async () => ({}) } }), DEFAULT_QUOTAS);
});
