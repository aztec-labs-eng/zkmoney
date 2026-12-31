// Guards: one submit; no claim before the amount, fee or limit allow it. A failed claim reads by its
// code alone.
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"
import type { PaymentLink } from "@obsidion/wallet-features/paylink/types"
import { onReported } from "../../../support/errors"
import type { ErrorModalPayload } from "../../../../src/errors/errorModal"
import claimCopy from "@obsidion/wallet-features/paylink/ClaimToL1Modal/ClaimToL1Modal.copy"
import withdrawCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"

import { LIMIT, LIMIT_USD } from "../../../support/publicLimit"
import { openTestSession } from "../../../support/session"
import { openedTestSession, pageRoot } from "../../../support/page"
import { testQuery } from "../../../support/query"
import {
  createTermsAcceptances,
  memoryBackend,
  openDatabase,
  termsAccepted,
} from "@obsidion/front-core"
import { ACROSS_TERMS } from "@obsidion/wallet-features/flows/useAcrossTerms"
import type {
  BridgeOutAnswer,
  BridgeOutAsk,
  BridgeOutChain,
  BridgeOutPriced,
} from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"

const m = vi.hoisted(() => ({
  confirm: vi.fn(),
  close: vi.fn(),
  handOff: vi.fn(),
  screening: { cleared: true, screener: {} },
}))
vi.mock("../../../../src/ui/parts/screening", () => ({
  useScreenedAddress: () => m.screening,
  ScreeningNotice: () => <p>Screening</p>,
}))
vi.mock("../../../../src/session/useL1Wallet", () => ({ useL1Wallet: () => ({}) }))
vi.mock("../../../../src/session/savedL1Wallets", () => ({ useSavedL1Wallets: () => [] }))
// A priced direct route with no swap. `route` switches it to the two states where the fee is
// missing — still being read, and reported as unreadable.
const DIRECT_FEE = vi.hoisted(() => 350_000_000_000_000_000n)
const route = vi.hoisted(() => ({ state: "ready" as "ready" | "pending" | "unavailable" }))
const FEE_COPY = "The fee can't be read right now. Check your connection and try again."
vi.mock("../../../../src/ui/withdraw/withdrawQuote", () => {
  return {
    SWAP_QUOTE_REFRESH_MS: 30_000,
    useSwapSimulation: ({ proverTip = 0n }: { proverTip?: bigint }) =>
      route.state === "ready"
        ? {
            status: "ready",
            fee: {
              withdrawalRelayerTip: DIRECT_FEE,
              swapRelayerTip: 0n,
              proverTip,
              floorAtomic: DIRECT_FEE + proverTip,
            },
          }
        : { status: route.state === "unavailable" ? "unavailable" : "ready" },
    WithdrawalEstimate: () => null,
  }
})
vi.mock(
  "../../../../../wallet-features/src/flows/withdraw/useFasterWithdrawal",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../../wallet-features/src/flows/withdraw/useFasterWithdrawal")
    >()),
    useFasterWithdrawal: () => ({ loading: false }),
  }),
)
vi.mock("../../../../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => true }))
vi.mock("../../../../src/ui/parts/format", () => ({
  shortAddr: (v: string) => v,
  shortL1Addr: (v: string) => v,
  usdFigure: (v: string) => v,
  tokenAmount: (v: string) => v,
  tokenAtomicFloor: (v: bigint) => String(v),
}))
const { ClaimToL1Modal } = await import("../../../../src/ui/paylink/ClaimToL1Modal")
const address = "0x2222222222222222222222222222222222222222"
let container: HTMLDivElement
let root: Root
let link: PaymentLink
/** Whether the sheet is a visitor's, whose claim the link's key recovers. */
let linkRecovers = false
function render() {
  act(() =>
    root.render(
      <ClaimToL1Modal
        link={link}
        ready
        onClose={m.close}
        onHandOff={m.handOff}
        onConfirm={m.confirm}
        linkRecovers={linkRecovers}
      />,
    ),
  )
}
async function click(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent === label || b.getAttribute("aria-label") === label,
  )!
  expect(button).toBeTruthy()
  await act(async () => button.click())
}
function button(label: string) {
  return Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!
}
async function review() {
  render()
  const input = container.querySelector('input[placeholder="Paste an address"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, address)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await click("Claim")
}
beforeEach(() => {
  openTestSession()
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  m.close.mockReset()
  m.handOff.mockReset()
  m.screening.cleared = true
  linkRecovers = false
  route.state = "ready"
  m.confirm.mockReturnValue(new Promise(() => {}))
  link = {
    fragment: "fragment",
    url: "",
    amount: "25",
    status: "unclaimed",
    flavor: "direct",
    tokenAddress: `0x${"5c".repeat(32)}`,
  }
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("external-wallet claim modal", () => {
  it("submits only once", async () => {
    await review()
    const confirm = button("Confirm and claim")
    await act(async () => {
      confirm.click()
      confirm.click()
    })
    expect(m.confirm).toHaveBeenCalledTimes(1)
    expect(m.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ recipient: address }),
      expect.any(Function),
    )
  })

  it.each([
    [
      "its window code",
      new WalletError("paylink.windowClosed", undefined, {
        cause: new Error("Invalid expiration timestamp"),
      }),
      {
        title: errorCatalog["paylink.windowClosed"].title,
        message: errorCatalog["paylink.windowClosed"].words,
      },
    ],
    [
      "no code",
      new Error("Invalid expiration timestamp"),
      { message: errorCatalog.unknown.words, showReport: true },
    ],
  ] as const)("shows a claim whose send failed with %s by that alone", async (_, error, entry) => {
    m.confirm.mockRejectedValueOnce(error)
    const shown: ErrorModalPayload[] = []
    const off = onReported((p) => void shown.push(p))
    await review()
    await act(async () => button("Confirm and claim").click())
    await vi.waitFor(() => expect(shown).toHaveLength(1))
    off()
    expect(shown).toMatchObject([{ context: "paylink:claim-l1", ...entry }])
  })

  it("waits for the escrow amount before a withdrawal", async () => {
    link.amount = undefined
    await review()
    expect(button("Connecting…").disabled).toBe(true)
    expect(container.textContent).not.toContain(claimCopy.belowDirectFloor)
    await click("Connecting…")
    expect(m.confirm).not.toHaveBeenCalled()

    link.amount = "25"
    render()
    expect(button("Confirm and claim").disabled).toBe(false)
    await click("Confirm and claim")
    expect(m.confirm).toHaveBeenCalledTimes(1)
  })

  it("refuses a link the fee would consume", async () => {
    link.amount = "0.3"
    await review()
    expect(container.textContent).toContain("too little")
    expect(button("Confirm and claim").disabled).toBe(true)
  })
})

describe("external-wallet claim — the per-withdrawal limit", () => {
  // The burn spends the whole escrow, so the link's amount is the withdrawal the limit counts.
  const REFUSAL = `This link holds more than the ${LIMIT_USD} withdrawal limit, so it cannot be claimed to an Ethereum wallet.`
  const ONE_UNIT_OVER = `${LIMIT}.000000000000000001`
  const notice = () => container.querySelector('[data-testid="limit-notice"]')?.textContent

  it("refuses a link one atomic unit over before review or burn", async () => {
    link.amount = ONE_UNIT_OVER
    await review()
    expect(notice()).toBe(REFUSAL)
    expect(button("Claim").disabled).toBe(true)
    expect(button("Confirm and claim")).toBeUndefined()
    expect(m.confirm).not.toHaveBeenCalled()
  })

  it("holds a claim whose amount is read as over the limit after review", async () => {
    link.amount = undefined
    await review()
    link.amount = ONE_UNIT_OVER
    render()
    expect(notice()).toBe(REFUSAL)
    expect(button("Confirm and claim").disabled).toBe(true)
    await click("Confirm and claim")
    expect(m.confirm).not.toHaveBeenCalled()
  })
})

describe("external-wallet claim — the direct route's fee", () => {
  it("waits on the fee rather than naming a figure it does not have", async () => {
    route.state = "pending"
    await review()

    expect(button("Connecting…")).toBeTruthy()
    expect(button("Connecting…").disabled).toBe(true)
    expect(container.textContent).not.toContain(FEE_COPY)
  })

  it("says why there is no figure once the fee is reported unreadable", async () => {
    route.state = "unavailable"
    await review()

    expect(container.textContent).toContain(FEE_COPY)
    // Not a wait any more, and nothing the sheet can price: the CTA stays shut.
    expect(button("Connecting…")).toBeUndefined()
    expect(button("Confirm and claim").disabled).toBe(true)
  })
})

describe("external-wallet claim to another network", () => {
  const BASE = 8453
  const L2_TOKEN = `0x${"0b".repeat(32)}`
  const ROUTES: BridgeOutChain[] = [
    {
      provider: "across",
      l2Token: L2_TOKEN,
      chain: { chainId: BASE, name: "Base", etaMinutes: 2 },
      tokens: [{ symbol: "USDC", address: `0x${"0b".repeat(20)}` }],
    },
  ]

  /**
   * Across's routes and quotes in place of the page's, 24.5 USDC landing for the 25 claimed, and
   * an account that accepted no terms.
   */
  beforeEach(() => {
    const session = openedTestSession()!
    const query = testQuery()
    Object.defineProperty(session, "termsAcceptances", {
      configurable: true,
      value: createTermsAcceptances({ db: openDatabase(memoryBackend()) }),
    })
    Object.defineProperty(session, "page", {
      configurable: true,
      value: {
        ...session.page,
        bridgeOutRoutes: query<[string], BridgeOutChain[]>("bridgeOutRoutes", {
          load: async () => ROUTES,
        }),
        bridgeOutQuote: query<[BridgeOutAsk], BridgeOutAnswer>("bridgeOutQuote", {
          load: async (ask) => ({
            quote: {
              minReceived: 24_500_000n,
              acrossFee: 300_000n,
              withdrawalFee: 10n ** 17n,
              proverTip: ask.proverTip,
            } as BridgeOutPriced,
          }),
          stale: 0,
        }),
      },
    })
  })

  /** At the review of a claim to Base, its quote read. */
  async function reviewOnBase() {
    render()
    await act(async () => {})
    const tap = (testId: string) =>
      act(async () =>
        container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click(),
      )
    await tap("claim-network")
    await tap(`picker-${BASE}`)
    await review()
    await act(async () => {})
  }
  const termsBox = () =>
    container.querySelector<HTMLInputElement>('[data-testid="across-terms-accept"]')
  const acrossAccepted = () =>
    termsAccepted(openedTestSession()!.termsAcceptances.view.get().records, ACROSS_TERMS)

  it("holds Confirm until Across's terms are ticked, and claims through Across once they are", async () => {
    await reviewOnBase()
    expect(container.querySelector('[data-testid="across-terms"]')).not.toBeNull()
    expect(container.querySelector('[role="tooltip"]')?.textContent).toContain(
      withdrawCopy.review.feeBreakdown.bridge,
    )
    expect(button(claimCopy.confirm.claim).disabled).toBe(true)
    await click(claimCopy.confirm.claim)
    expect(m.confirm).not.toHaveBeenCalled()

    act(() => termsBox()!.click())
    expect(button(claimCopy.confirm.claim).disabled).toBe(false)
    await click(claimCopy.confirm.claim)
    expect(m.confirm).toHaveBeenCalledTimes(1)
    expect(m.confirm.mock.calls[0]![0].bridge?.chain.chainId).toBe(BASE)
    await expect.poll(acrossAccepted).toBe(true)
  })

  it("tells a visitor that the link recovers a bridged claim, and says nothing of it for DAI on Ethereum", async () => {
    const note = () => container.querySelector('[data-testid="claim-link-recovery"]')
    linkRecovers = true
    await reviewOnBase()
    expect(note()).not.toBeNull()
    act(() => root.unmount())
    root = pageRoot(container)
    await review()
    expect(note()).toBeNull()
  })

  it("asks no more once a claim through Across was confirmed", async () => {
    await reviewOnBase()
    act(() => termsBox()!.click())
    await click(claimCopy.confirm.claim)
    act(() => root.unmount())
    root = pageRoot(container)
    m.confirm.mockClear()

    await reviewOnBase()
    expect(termsBox()).toBeNull()
    expect(container.querySelector('[data-testid="across-terms"]')).not.toBeNull()
    expect(button(claimCopy.confirm.claim).disabled).toBe(false)
    await click(claimCopy.confirm.claim)
    expect(m.confirm).toHaveBeenCalledTimes(1)
  })

  it("asks nothing on a claim to Ethereum", async () => {
    await review()
    expect(container.querySelector('[data-testid="across-terms"]')).toBeNull()
    expect(button(claimCopy.confirm.claim).disabled).toBe(false)
  })
})
