/** The withdraw flow's amount step holds the balance, MAX and Continue until a live read. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { formatUnits, getAddress, parseUnits } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { ScreeningProvider } from "@obsidion/front-core"
import { liveBalances } from "../../support/balances"
import { openTestSession } from "../../support/session"
import { testScreenings } from "../../support/page"

const RECIPIENT = getAddress(`0x${"11".repeat(20)}`)
/** The executor's protocol fee: $0.10. */
const FEE = 10n ** 17n
const h = vi.hoisted(() => ({ live: true, fee: 10n ** 17n }))

const frontcoreMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useEnsAddress: () => ({}),
  upsertSavedL1WalletContact: vi.fn(),
}))
vi.mock("@obsidion/front-core", frontcoreMock) // debt-check-ignore: WithdrawFlow reads this module directly, with no injected seam
const l1WalletMock = vi.hoisted(() => () => ({
  useL1Wallet: () => ({
    account: undefined,
    accounts: [],
    walletName: null,
    pickerOpen: false,
    connecting: false,
    connect: vi.fn(),
    connectAnother: vi.fn(),
    switchAccount: vi.fn(),
  }),
}))
vi.mock("../../../src/session/l1Wallet", l1WalletMock) // debt-check-ignore: WithdrawFlow reads this module directly, with no injected seam
const etherfiCheckMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("../../../src/features/withdraw/etherfiCheck")>()),
  useEtherfiAddressVerdict: () => ({ kind: "rejected" }),
}))
vi.mock("../../../src/features/withdraw/etherfiCheck", etherfiCheckMock) // debt-check-ignore: WithdrawFlow reads this module directly, with no injected seam
// The swap stack is off, so Ethereum pays DAI straight to the address with no gas step.
const freshAddressAvailabilityMock = vi.hoisted(
  () => async (importOriginal: <T>() => Promise<T>) => ({
    ...(await importOriginal<
      typeof import("../../../src/features/withdraw/freshAddressAvailability")
    >()),
    useFreshAddressAvailable: () => false,
  }),
)
vi.mock("../../../src/features/withdraw/freshAddressAvailability", freshAddressAvailabilityMock) // debt-check-ignore: WithdrawFlow reads this module directly, with no injected seam
const addressFactsMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("../../../src/features/withdraw/addressFacts")>()),
  useAddressFacts: () => ({
    kind: "read",
    facts: { code: false, nonce: 0, balance: 0n, local: null, withdrawals: 0, localRead: true },
  }),
}))
vi.mock("../../../src/features/withdraw/addressFacts", addressFactsMock) // debt-check-ignore: WithdrawFlow reads this module directly, with no injected seam
const useFasterWithdrawalMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("../../../src/features/withdraw/useFasterWithdrawal")>()),
  useFasterWithdrawal: () => ({ loading: false }),
}))
vi.mock("../../../src/features/withdraw/useFasterWithdrawal", useFasterWithdrawalMock) // debt-check-ignore: WithdrawFlow reads this module directly, with no injected seam
// The direct route: the executor's fee and the release's relayer tip, the amount paid as typed.
const withdrawQuoteMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("../../../src/features/withdraw/withdrawQuote")>()),
  useSwapSimulation: ({ amountAtomic }: { amountAtomic?: bigint }) => {
    const floorAtomic = h.fee + WITHDRAW_RELAYER_TIP
    const fee = {
      withdrawalFee: h.fee,
      withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
      swapRelayerTip: 0n,
      proverTip: 0n,
      floorAtomic,
    }
    const estimate =
      amountAtomic && amountAtomic > floorAtomic
        ? { amountOut: amountAtomic - floorAtomic, decimals: 18 }
        : undefined
    return { status: "ready", fee, estimate }
  },
}))
vi.mock("../../../src/features/withdraw/withdrawQuote", withdrawQuoteMock) // debt-check-ignore: WithdrawFlow reads this module directly, with no injected seam

const { WithdrawFlow } = await import("../../../src/features/withdraw/WithdrawFlow/WithdrawFlow")
const { default: amountCopy } = await import("../../../src/ui/flow/AmountStep/AmountStep.copy")
const { default: copy } = await import(
  "../../../src/features/withdraw/WithdrawFlow/WithdrawFlow.copy"
)
const { usdFigure } = await import("../../../src/ui/format")

const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!

describe("WithdrawFlow", () => {
  let container: HTMLDivElement
  let root: Root

  const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)
  const maxButton = () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === amountCopy.max)!
  const continueButton = () =>
    byTestId("withdraw-amount-continue")!.closest("button") ??
    byTestId("withdraw-amount-continue")!.querySelector("button")!
  const balance = () => byTestId("withdraw-from")!.querySelector(".ww-available")!
  const type = (value: string) =>
    act(async () => {
      const input = byTestId("withdraw-amount") as HTMLInputElement
      setValue.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  const render = () =>
    act(async () =>
      root.render(
        <ScreeningProvider screenings={testScreenings()}>
          <WithdrawFlow
            entry={{ recipient: RECIPIENT, atAmount: true }}
            routes={[]}
            l1ChainId={1}
            onClose={vi.fn()}
          />
        </ScreeningProvider>,
      ),
    )
  const settle = () => act(() => new Promise((r) => setTimeout(r, 350)))

  beforeEach(() => {
    h.live = true
    h.fee = FEE
    openTestSession({
      wallet: {},
      contractService: {},
      account: {},
      token: { metadata: { decimals: 18 } },
      balances: liveBalances(() => ({
        main: parseUnits("100", 18),
        readThisSession: h.live,
        known: true,
      })),
    })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("holds the balance, MAX and Continue until this session's balance read lands", async () => {
    h.live = false
    await render()
    await settle()
    await type("20")
    expect(balance().getAttribute("aria-busy")).toBe("true")
    expect(maxButton().disabled).toBe(true)
    expect(continueButton().disabled).toBe(true)

    h.live = true
    await type("20.5")
    expect(balance().hasAttribute("aria-busy")).toBe(false)
    expect(maxButton().disabled).toBe(false)
    expect(continueButton().disabled).toBe(false)
  })

  it("shows a fee that moves on the review, and says so until the user goes back", async () => {
    const feeShown = () => usdFigure(formatUnits(h.fee + WITHDRAW_RELAYER_TIP, 18))
    const feeNote = () =>
      [...document.querySelectorAll(".ww-withdraw__warning")].some(
        (n) => n.textContent === copy.review.feeChanged,
      )
    await render()
    await settle()
    await type("20")
    await act(async () => continueButton().click())
    expect(byTestId("withdraw-confirm")).not.toBeNull()
    expect(document.body.textContent).toContain(feeShown())
    expect(feeNote()).toBe(false)

    h.fee = 2n * FEE
    await render()
    expect(document.body.textContent).toContain(feeShown())
    expect(feeNote()).toBe(true)

    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Back"]')!.click())
    await settle()
    await act(async () => continueButton().click())
    expect(feeNote()).toBe(false)
  })
})
