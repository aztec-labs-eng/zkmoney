/** The withdraw flow from its amount step: the balance hold and the review's Fee row. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { getAddress, parseUnits } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { ScreeningProvider, passThroughScreener } from "@obsidion/front-core"
import { liveBalances } from "../../support/balances"
import { openTestSession } from "../../support/session"

const RECIPIENT = getAddress(`0x${"11".repeat(20)}`)
/** The executor's protocol fee: $0.10. */
const FEE = 10n ** 17n
const h = vi.hoisted(() => ({ live: true }))

const frontcoreMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useContractServiceContext: () => ({ contractService: {} }),
  useEnsAddress: () => ({}),
  upsertSavedL1WalletContact: vi.fn(),
}))
vi.mock("@obsidion/front-core", frontcoreMock) // slice-check-ignore: WithdrawFlow reads this module directly, with no injected seam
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
vi.mock("../../../src/session/l1Wallet", l1WalletMock) // slice-check-ignore: WithdrawFlow reads this module directly, with no injected seam
const etherfiCheckMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("../../../src/features/withdraw/etherfiCheck")>()),
  useEtherfiAddressVerdict: () => ({ kind: "rejected" }),
}))
vi.mock("../../../src/features/withdraw/etherfiCheck", etherfiCheckMock) // slice-check-ignore: WithdrawFlow reads this module directly, with no injected seam
// The swap stack is off, so Ethereum pays DAI straight to the address with no gas step.
const freshAddressAvailabilityMock = vi.hoisted(
  () => async (importOriginal: <T>() => Promise<T>) => ({
    ...(await importOriginal<
      typeof import("../../../src/features/withdraw/freshAddressAvailability")
    >()),
    useFreshAddressAvailable: () => false,
  }),
)
vi.mock("../../../src/features/withdraw/freshAddressAvailability", freshAddressAvailabilityMock) // slice-check-ignore: WithdrawFlow reads this module directly, with no injected seam
const addressFactsMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("../../../src/features/withdraw/addressFacts")>()),
  useAddressFacts: () => ({
    kind: "read",
    facts: { code: false, nonce: 0, balance: 0n, local: null, withdrawals: 0, localRead: true },
  }),
}))
vi.mock("../../../src/features/withdraw/addressFacts", addressFactsMock) // slice-check-ignore: WithdrawFlow reads this module directly, with no injected seam
const useFasterWithdrawalMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("../../../src/features/withdraw/useFasterWithdrawal")>()),
  useFasterWithdrawal: () => ({ loading: false }),
}))
vi.mock("../../../src/features/withdraw/useFasterWithdrawal", useFasterWithdrawalMock) // slice-check-ignore: WithdrawFlow reads this module directly, with no injected seam
// The direct route: the executor's fee and the release's relayer tip, the amount paid as typed.
const withdrawQuoteMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("../../../src/features/withdraw/withdrawQuote")>()),
  useSwapSimulation: ({ amountAtomic }: { amountAtomic?: bigint }) => {
    const floorAtomic = FEE + WITHDRAW_RELAYER_TIP
    const fee = {
      withdrawalFee: FEE,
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
vi.mock("../../../src/features/withdraw/withdrawQuote", withdrawQuoteMock) // slice-check-ignore: WithdrawFlow reads this module directly, with no injected seam

const { seedBootConfig } = await import("../../support/seedBootConfig")
const { WithdrawFlow } = await import("../../../src/features/withdraw/WithdrawFlow/WithdrawFlow")
const { default: copy } = await import(
  "../../../src/features/withdraw/WithdrawFlow/WithdrawFlow.copy"
)
const { default: balanceCopy } = await import("../../../src/ui/balance.copy")

const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!

describe("WithdrawFlow", () => {
  beforeAll(seedBootConfig)
  let container: HTMLDivElement
  let root: Root

  const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent === text)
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
        <ScreeningProvider screener={passThroughScreener}>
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
    openTestSession({
      wallet: {},
      account: {},
      token: { metadata: { decimals: 18 } },
      balances: liveBalances(() => ({
        main: parseUnits("100", 18),
        live: h.live,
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
    expect(button("MAX")!.disabled).toBe(true)
    expect(continueButton().textContent).toBe(balanceCopy.checking)
    expect(continueButton().disabled).toBe(true)

    h.live = true
    await type("20.5")
    expect(balance().hasAttribute("aria-busy")).toBe(false)
    expect(balance().textContent).toBe("100 DAI") // slice-check-ignore: a figure, not copy
    expect(button("MAX")!.disabled).toBe(false)
    expect(continueButton().textContent).toBe(copy.continue)
    expect(continueButton().disabled).toBe(false)
  })

  it("folds the protocol fee into the review's one Fee row, with no line of its own", async () => {
    await render()
    await settle()
    await type("20")
    await act(async () => continueButton().click())
    const fee = [...document.querySelectorAll(".ww-sheet__fact")].find(
      (row) => row.querySelector("span")?.textContent === "Fee",
    )
    expect(fee?.querySelector("b")?.textContent).toMatch(/^\$\d/)
    expect(document.body.textContent).not.toContain("protocol fee")
  })
})
