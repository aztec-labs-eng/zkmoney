/** Which gas shares fit beside a typed To, as the fee it is solved with moves. */
import { describe, expect, it } from "vitest"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { GAS_CHIPS, selectWithdrawQuote } from "../../../src/flows/withdraw/withdrawQuoteView"
import { withdrawTransition } from "../../../src/flows/withdraw/withdrawTransition"
import { dai, EXECUTOR, OFFER, quoted, quotes, state, wallet } from "../../fixtures/withdrawQuotes"

/** What one message pays at either speed. */
const FEE = EXECUTOR.fee + WITHDRAW_RELAYER_TIP
const PRICED = quoted(formatUnits(FEE, DEFAULT_DECIMALS), 1n)

describe("the gas share beside a typed To whose tip moved since its solve", () => {
  const TO = dai("10")
  const [, ONE_DOLLAR, SHARE] = GAS_CHIPS as [bigint, bigint, bigint]
  /** At the gas step, From last solved with `tip` in it. */
  const at = (tip: bigint) =>
    state({
      history: ["address", "amount", "gas"],
      amount: { text: formatUnits(TO, DEFAULT_DECIMALS), side: "to", maxed: false },
      solve: { from: TO + FEE + tip, tries: 0, fee: FEE + tip },
      gasAtomic: 0n,
    })
  /** Covers To, its fee at Standard and the share. */
  const balance = { wallet: wallet(true, TO + FEE + SHARE) }

  it.each([
    ["has ETH", true, 0n],
    ["has none", false, SHARE],
  ])("fits once the tip is gone, for a recipient who %s", (_case, hasEth, start) => {
    const live = quotes({ swap: PRICED, gasless: PRICED, hasEth })
    const v = selectWithdrawQuote(at(OFFER.proverTip), live, balance)
    expect([v.chipFits(SHARE), v.defaultGasAtomic]).toEqual([true, start])
    const picked = withdrawTransition(at(OFFER.proverTip), { type: "gas", gasAtomic: SHARE })
    expect(selectWithdrawQuote(picked, live, balance)).toMatchObject({
      gasAtomic: SHARE,
      burnAtomic: balance.wallet.main?.atomic,
      receivedAtomic: TO,
    })
  })

  it.each([
    ["has ETH", true, 0n],
    ["has none", false, ONE_DOLLAR],
  ])("no longer fits once a tip is due, for a recipient who %s", (_case, hasEth, start) => {
    const live = quotes({ swap: PRICED, gasless: PRICED, offer: OFFER, hasEth })
    const picked = withdrawTransition(at(0n), { type: "gas", gasAtomic: SHARE })
    const v = selectWithdrawQuote(picked, live, balance)
    expect([v.chipFits(SHARE), v.gasAtomic]).toEqual([false, start])
  })
})
