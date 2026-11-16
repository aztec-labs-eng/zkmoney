// @vitest-environment node
/** A route's fee as the form states it, and who receives the executor's share. */
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { formatUnits, type Address } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { WithdrawalQuoteState } from "@obsidion/front-core"
import { ProtocolFeeNote, withdrawalFeeDisplay } from "../../../src/features/withdraw/withdrawQuote"

const TIP = 3n * 10n ** 18n
/** The source executor's withdrawal fee. */
const FEE = 10n ** 17n
/** What every route takes before its own tips: the executor's fee and the release's relayer tip. */
const RELEASE = FEE + WITHDRAW_RELAYER_TIP

describe("withdrawalFeeDisplay", () => {
  const priced: WithdrawalQuoteState = {
    status: "ready",
    fee: {
      withdrawalFee: FEE,
      withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
      swapRelayerTip: TIP,
      proverTip: 0n,
      floorAtomic: RELEASE + TIP,
    },
  }

  it("states the whole floor, and nothing until the route is priced", () => {
    expect(withdrawalFeeDisplay({ status: "loading" })).toBeUndefined()
    expect(withdrawalFeeDisplay({ status: "unavailable" })).toBeUndefined()
    expect(withdrawalFeeDisplay(priced)).toBe(formatUnits(RELEASE + TIP, 18))
  })
})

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
