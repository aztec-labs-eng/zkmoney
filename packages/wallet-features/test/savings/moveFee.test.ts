import { WalletError } from "@obsidion/core/errors"
import { describe, expect, it } from "vitest"
import { refusedMoveFee } from "../../src/savings/moveFee"

const ONE = 10n ** 18n

const refused = (tips: bigint) =>
  new WalletError("move.tipsExceedAmount", undefined, { data: { tips: String(tips) } })

describe("the fee a refused move's tips stand for", () => {
  // Four shares worth $8, so each share is worth $2.
  const position = { shares: 4n * ONE }
  const worth = 8n * ONE

  it.each([
    ["a move in's tips are dollars already", "in", refused(ONE), ONE],
    ["a move out's tips are shares, at the position's worth", "out", refused(ONE), 2n * ONE],
    [
      "a refusal that names no tips has no fee",
      "out",
      new WalletError("move.overspent"),
      undefined,
    ],
  ] as const)("%s", (_, direction, err, fee) => {
    expect(refusedMoveFee(err, direction, position, worth)).toBe(fee)
  })
})
