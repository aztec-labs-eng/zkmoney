// @vitest-environment node
/** The executor's fee note: who receives the fee, and nothing when there is none. */
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import { ProtocolFeeNote } from "../../../src/features/withdraw/withdrawQuote"

/** The source executor's withdrawal fee. */
const FEE = 10n ** 17n

describe("ProtocolFeeNote", () => {
  const BENEFICIARY = `0x${"fe".repeat(20)}` as Address
  const note = (fee: bigint) =>
    renderToStaticMarkup(createElement(ProtocolFeeNote, { fee, beneficiary: BENEFICIARY }))

  it("names who receives the executor's fee", () => {
    expect(note(FEE)).toContain(`title="${BENEFICIARY}"`)
  })

  it("shows nothing when the executor charges no fee", () => {
    expect(note(0n)).toBe("")
  })
})
