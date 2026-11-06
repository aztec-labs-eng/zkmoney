import { describe, it } from "node:test"
import assert from "node:assert/strict"

import { isTestFile } from "../files.mjs"
import { violations } from "../ratchet.mjs"

const TEST = "packages/sdk/test/a.test.ts"
const count = (code, path = TEST) => violations(code, path).length

describe("config", () => {
  it("selects test files and the helpers beside them", () => {
    assert.ok(isTestFile("packages/sdk/test/utils/helper.ts"))
    assert.ok(isTestFile("packages/web-wallet/e2e/support/global-setup.ts"))
    assert.ok(isTestFile(".github/scripts/dist-cache-keys.test.mjs"))
    assert.ok(!isTestFile("packages/sdk/src/utils/helper.ts"))
    assert.ok(!isTestFile("packages/sdk/test/types.d.ts"))
  })

  it("bans skips, focus, sleeps and filler transactions", () => {
    for (const code of [
      "describe.skip('a', f)",
      "it.only('a', f)",
      "it.skipIf(ci)('a', f)",
      "describe.runIf(ci)('a', f)",
      "test.skip(day !== 1, 'day')",
      "test.fixme('a', f)",
      "test.describe.skip('a', f)",
      "test.describe.serial.only('a', f)",
      "it.concurrent.fails.skip('a', f)",
      "it('a', { skip: true }, f)",
      "describe.concurrent('a', { only: true }, f)",
      "visitor.waitForTimeout(1)",
      "sendEmptyTx(w, a)",
      "helper.sendEmptyTxs(w, a, 1)",
    ])
      assert.equal(count(code), 1, code)
  })

  it("allows ordinary tests and the filler transaction inside advanceChain", () => {
    for (const code of [
      "it('a', f); it.each(rows)('a', f); test.describe('a', f); ctx.skip(); it('a', { skip: false }, f)",
      "export async function advanceChain(w, a) { await sendEmptyTxs(w, a, 1) }",
    ])
      assert.equal(count(code), 0, code)
  })

  it("ignores inline disables and files outside tests", () => {
    const code = "// eslint-disable-next-line no-restricted-syntax\nit.only('a', f)"
    assert.equal(count(code), 1)
    assert.equal(count(code, "packages/sdk/src/a.ts"), 0)
  })
})
