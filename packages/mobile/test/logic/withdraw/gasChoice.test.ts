import assert from "node:assert/strict"
import { test } from "node:test"
import { gasChoice } from "../../../src/logic/withdraw/gasChoice.ts"
import { defaultGas, GAS_CHIPS } from "../../../../wallet-features/src/withdraw/gasShare.ts"

const DAI = 10n ** 18n
const shares = { GAS_CHIPS, defaultGas }

test("a withdrawal asks about ETH for gas only when the address has none and can take it", () => {
  const limit = String(5000n * DAI)
  const holds = (dollars: string) => ({
    atomic: String((BigInt(dollars.replace(".", "")) * DAI) / 100n),
    decimals: 18,
  })
  const empty = { hasEth: false, limit }
  const cases: [string, Parameters<typeof gasChoice>, bigint[] | undefined, bigint?][] = [
    ["starts at $5", [shares, empty, "25", holds("100.00")], [0n, 1n, 5n, 10n, 15n], 5n],
    ["before the balance reads", [shares, empty, "25", undefined], [0n, 1n, 5n, 10n, 15n], 5n],
    [
      "keeps the one picked",
      [shares, empty, "25", holds("100.00"), 10n * DAI],
      [0n, 1n, 5n, 10n, 15n],
      10n,
    ],
    ["keeps None", [shares, empty, "25", holds("100.00"), 0n], [0n, 1n, 5n, 10n, 15n], 0n],
    ["$5 at the balance's edge", [shares, empty, "25", holds("30.00")], [0n, 1n, 5n], 5n],
    [
      "starts at $1 when $5 is over the balance",
      [shares, empty, "25", holds("29.99")],
      [0n, 1n],
      1n,
    ],
    [
      "drops a pick that no longer fits",
      [shares, empty, "25", holds("27.00"), 10n * DAI],
      [0n, 1n],
      1n,
    ],
    [
      "starts at $1 when $5 is over the limit",
      [shares, empty, "4998", holds("9000.00")],
      [0n, 1n],
      1n,
    ],
    ["offers None alone for the whole balance", [shares, empty, "25", holds("25.00")], [0n], 0n],
    [
      "an address that holds ETH",
      [shares, { hasEth: true, limit }, "25", holds("100.00"), 5n * DAI],
      undefined,
    ],
    [
      "an address that can't take ETH, or a failed read",
      [shares, undefined, "25", holds("100.00")],
      undefined,
    ],
  ]
  for (const [what, args, choices, gas = 0n] of cases)
    assert.deepEqual(
      gasChoice(...args),
      choices && { choices: choices.map((d) => d * DAI), gas: gas * DAI },
      what,
    )
})
