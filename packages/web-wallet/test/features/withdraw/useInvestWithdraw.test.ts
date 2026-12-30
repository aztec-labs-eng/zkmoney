/**
 * An investing asset's withdrawal as useInvestWithdraw holds it: closing its steps starts the next
 * form empty, whatever was typed. The session is real; the withdrawal's quote is a fake that answers
 * at once.
 */
import { act, createElement } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getAddress, parseEther } from "viem"
import { WalletError } from "@obsidion/core/errors"
import { passThroughScreener, type InvestLineFigures } from "@obsidion/front-core"
import { USD_PRICE_DECIMALS } from "@obsidion/front-core/headless"
import { ScreeningProvider } from "@obsidion/front-core/react"
import type {
  InvestWithdrawQuote,
  InvestWithdrawRequest,
} from "@obsidion/wallet-features/flows/withdraw/investWithdraw"
import {
  useInvestWithdraw,
  type InvestWithdrawal,
} from "../../../src/ui/withdraw/useInvestWithdraw"
import { closeTestSession, pageRoot, testScreenings } from "../../support/page"
import { testQuery } from "../../support/query"
import { openTestSession } from "../../support/session"

/** The fake quote's fee: an amount at or under it is refused, naming it. */
const FEE = 1_000n
const RECIPIENT = getAddress(`0x${"dd".repeat(20)}`)
const LINE = {
  asset: { id: "eth", decimals: 18, txAmountCap: parseEther("1") },
  units: parseEther("0.5"),
  price: { usd: 2_000n * 10n ** BigInt(USD_PRICE_DECIMALS), at: 0 },
} as unknown as InvestLineFigures

describe("useInvestWithdraw", () => {
  let container: HTMLDivElement
  let root: Root
  let w: InvestWithdrawal
  /** The investing asset the steps show; none once they close. */
  let line: InvestLineFigures | undefined
  const Probe = () => {
    w = useInvestWithdraw({ line, address: RECIPIENT, onClose: () => {} })
    return null
  }
  const render = () =>
    act(async () =>
      root.render(
        createElement(ScreeningProvider, {
          screenings: testScreenings(passThroughScreener),
          children: createElement(Probe),
        }),
      ),
    )

  beforeEach(async () => {
    line = LINE
    const session = openTestSession({ wallet: {} })
    const quote = testQuery()<[InvestWithdrawRequest], InvestWithdrawQuote>("investWithdrawQuote", {
      load: async ({ amount }) => {
        if (amount <= FEE)
          throw new WalletError("move.tipsExceedAmount", "tips over the amount", {
            data: { tips: FEE.toString() },
          })
        return {
          amount,
          networkFee: 1_000n,
          relayerFloor: 1_000n,
          protocolFee: 0n,
          receives: amount - 1_000n,
        }
      },
      stale: 0,
    })
    Object.defineProperty(session, "investWithdrawQuote", { configurable: true, value: quote })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = pageRoot(container)
    await render()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    closeTestSession()
  })

  it("starts an empty form once the steps close on text that is not an amount", async () => {
    await act(async () => w.type("1e3"))

    line = undefined
    await render()

    expect(w.amount).toBe("")
    expect(w.atomic).toBeUndefined()
  })

  it("burns a typed To with the fee its quote names on top, and quotes that burn", async () => {
    await act(async () => w.typeTo("0.2"))
    await vi.waitFor(() => expect(w.quoted?.amount).toBe(parseEther("0.2") + 1_000n), {
      timeout: 3_000,
    })

    expect(w.atomic).toBe(parseEther("0.2") + 1_000n)
    expect(w.quoted?.receives).toBe(parseEther("0.2"))
  })

  it("prices a typed From at once, and its To once the quote names it", async () => {
    await act(async () => w.type("0.25"))
    expect([w.fromUsd, w.toUsd]).toEqual(["$500.00", undefined])
    await vi.waitFor(() => expect(w.toUsd).toBe("$499.99"), { timeout: 3_000 })
  })

  it("prices a typed To at once, and its From once the quote names the fee", async () => {
    await act(async () => w.typeTo("0.2"))
    expect([w.fromUsd, w.toUsd]).toEqual([undefined, "$400.00"])
    await vi.waitFor(() => expect(w.fromUsd).toBe("$400.00"), { timeout: 3_000 })
  })

  it("burns a To under the fee with the fee its refused quote names on top", async () => {
    await act(async () => w.typeTo("0.0000000000000005"))
    await vi.waitFor(() => expect(w.quoted?.amount).toBe(500n + FEE), { timeout: 3_000 })

    expect(w.solving).toBe(false)
    expect(w.quoted?.receives).toBe(500n)
  })
})
