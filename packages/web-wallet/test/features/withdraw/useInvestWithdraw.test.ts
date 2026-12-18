/**
 * An investing asset's withdrawal as useInvestWithdraw prices it: the tip comes from the asset's own
 * offer, never Wallet's, and the tip the review opened on stands through later quotes. The session
 * is real; its two offers and the withdrawal's quote are fakes that answer at once.
 */
import { act, createElement } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getAddress, parseEther } from "viem"
import {
  fasterOffers,
  keyedFasterOffers,
  type FasterWithdrawalQuote,
  type InvestLineFigures,
} from "@obsidion/front-core"
import type {
  InvestWithdrawQuote,
  InvestWithdrawRequest,
} from "@obsidion/wallet-features/flows/withdraw/investWithdraw"
import {
  useInvestWithdraw,
  type InvestWithdrawal,
} from "../../../src/ui/withdraw/useInvestWithdraw"
import { ScreeningProvider } from "@obsidion/front-core/react"
import { passThroughScreener } from "@obsidion/front-core"
import { closeTestSession, pageRoot, testScreenings } from "../../support/page"
import { testQuery } from "../../support/query"
import { openTestSession } from "../../support/session"

const RECIPIENT = getAddress(`0x${"dd".repeat(20)}`)
/** Wallet's Faster tip, in DAI units: far more units than any tip in wei. */
const DAI_TIP = parseEther("0.4")
/** Wrapped ether's Faster tip, in wei. */
const WETH_TIP = parseEther("0.0002")
const LINE = {
  asset: { id: "eth", decimals: 18, txAmountCap: parseEther("1") },
  units: parseEther("0.5"),
} as unknown as InvestLineFigures

/** One quote of a Faster offer at `tip()`, twenty minutes sooner than Standard. */
const offerAt = (tip: () => bigint) => async (): Promise<FasterWithdrawalQuote> => ({
  estimate: {
    epoch: 1,
    checkpointIndex: 3,
    standardEtaSeconds: 1_800,
    tippedEtaSeconds: 600,
    speedupSeconds: 1_200,
    worstSpeedupSeconds: 1_200,
    confidence: "measured",
    pastTipCutoff: false,
  } as unknown as FasterWithdrawalQuote["estimate"],
  quote: { proverTip: tip(), gasPriceWei: 1n, usdPerEth: 3_000n * 10n ** 8n, subsidy: 0n },
})

describe("useInvestWithdraw", () => {
  let container: HTMLDivElement
  let root: Root
  let w: InvestWithdrawal
  let wethTip: bigint
  /** The investing asset the steps show; none once they close. */
  let line: InvestLineFigures | undefined
  let asked: InvestWithdrawRequest[]
  let session: ReturnType<typeof openTestSession>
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
  const lastTip = () => asked.at(-1)?.proverTip
  const offeredTip = () => {
    const state = session.investFasterOffer(LINE.asset.id).get()
    return state.status === "ready" ? state.value.offer?.proverTip : undefined
  }
  const settle = () =>
    act(async () => void (await vi.waitFor(() => expect(w.quoted).toBeDefined())))

  beforeEach(async () => {
    wethTip = WETH_TIP
    line = LINE
    asked = []
    session = openTestSession({ wallet: {} })
    const page = session.page
    const quote = testQuery()<[InvestWithdrawRequest], InvestWithdrawQuote>("investWithdrawQuote", {
      load: async (request) => {
        asked.push(request)
        const fee = 1_000n
        return {
          amount: request.amount,
          networkFee: fee,
          relayerFloor: fee,
          protocolFee: 0n,
          proverTip: request.proverTip,
          receives: request.amount - fee - request.proverTip,
        }
      },
      stale: 0,
    })
    for (const [name, value] of Object.entries({
      fasterOffer: fasterOffers(
        page.query,
        {},
        offerAt(() => DAI_TIP),
        page.now,
      ),
      // Only the line's own asset has an offer.
      investFasterOffer: keyedFasterOffers<[string], Record<string, never>>(
        page.query,
        {},
        ([assetId]) => offerAt(() => (assetId === LINE.asset.id ? wethTip : 0n))(),
        page.now,
        "investFasterOffer",
      ),
      investWithdrawQuote: quote,
    }))
      Object.defineProperty(session, name, { configurable: true, value })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = pageRoot(container)
    await render()
    await act(async () => w.type("0.25"))
    await settle()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    closeTestSession()
  })

  it("prices Standard with no tip, and Fast with wrapped ether's tip in wei", async () => {
    expect(w.speed.choice.speed).toBe("standard")
    expect(lastTip()).toBe(0n)

    await act(async () => w.speed.choice.setSpeed("faster"))
    await act(async () => void (await vi.waitFor(() => expect(w.quoted?.proverTip).toBe(WETH_TIP))))

    expect(lastTip()).toBe(WETH_TIP)
  })

  it("keeps the reviewed Fast tip when a later offer moves it", async () => {
    await act(async () => w.speed.choice.setSpeed("faster"))
    await act(async () => void (await vi.waitFor(() => expect(w.quoted?.proverTip).toBe(WETH_TIP))))
    await act(async () => w.flow.review())
    expect(w.phase).toBe("review")

    wethTip = WETH_TIP * 3n
    await act(async () => session.investFasterOffer(LINE.asset.id).refresh())
    await act(async () => void (await vi.waitFor(() => expect(offeredTip()).toBe(wethTip))))

    expect(w.speed.outcome.proverTip).toBe(WETH_TIP)
    expect(w.quoted?.proverTip).toBe(WETH_TIP)
    expect(lastTip()).toBe(WETH_TIP)
    expect(w.requoted).toBe(false)
  })

  it("starts an empty form once the steps close on text that is not an amount", async () => {
    await act(async () => w.type("1e3"))

    line = undefined
    await render()

    expect(w.amount).toBe("")
    expect(w.atomic).toBeUndefined()
  })
})
