import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PaymentLink } from "../../../../src/features/paylink/types"
import { openTestSession } from "../../../support/session"

vi.mock("../../../../src/lib/analytics", () => ({ fireEvent: vi.fn(), failureCode: vi.fn() })) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx

const m = vi.hoisted(() => ({
  verify: vi.fn(),
  caller: vi.fn(async (_executor: string, payee: string) => ({ bound: payee })),
  executor: "0xe8ec000000000000000000000000000000000e8c",
  confirm: vi.fn(),
  close: vi.fn(),
  handOff: vi.fn(),
  error: vi.fn(),
  errorModal: vi.fn(),
  config: { network: "sandbox", l1ChainId: 11155111 },
  screening: { cleared: true, screener: {} },
}))
const webdsMock = vi.hoisted(() => () => ({
  GradientSpinner: () => null,
  ComingSoonPill: () => null,
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
  }: {
    title: string
    isDisabled: boolean
    onClick: () => void
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
}))
vi.mock("@obsidion/web-ds", webdsMock) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
const emailClaimMock = vi.hoisted(() => () => ({
  obtainEmailL1Proof: m.verify,
  emailL1Caller: m.caller,
}))
vi.mock("../../../../src/features/paylink/emailClaim", emailClaimMock) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
const paylinkSourceMock = vi.hoisted(() => () => ({
  paylinkTuple: async () => ({ plainWithdrawalExecutor: m.executor }),
}))
vi.mock("../../../../src/features/paylink/paylinkSource", paylinkSourceMock) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
vi.mock("../../../../src/config/env", () => ({ getConfig: () => m.config })) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
const screeningMock = vi.hoisted(() => () => ({
  useScreenedAddress: () => m.screening,
  ScreeningNotice: () => <p>Screening</p>,
}))
vi.mock("../../../../src/ui/screening", screeningMock) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
vi.mock("../../../../src/session/l1Wallet", () => ({ useL1Wallet: () => ({}) })) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
vi.mock("../../../../src/session/savedL1Wallets", () => ({ useSavedL1Wallets: () => [] })) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
// A priced direct route with no swap. `route` switches it to the two states where the fee is
// missing — still being read, and reported as unreadable.
const DIRECT_FEE = vi.hoisted(() => 350_000_000_000_000_000n)
const route = vi.hoisted(() => ({ state: "ready" as "ready" | "pending" | "unavailable" }))
const withdrawQuoteMock = vi.hoisted(() => async () => {
  const { formatUnits } = await import("viem")
  return {
    FEE_UNAVAILABLE_COPY: "The fee can't be read right now. Check your connection and try again.",
    SWAP_QUOTE_REFRESH_MS: 30_000,
    withdrawalFeeDisplay: (state: { fee?: { floorAtomic: bigint } }) =>
      state.fee ? formatUnits(state.fee.floorAtomic, 18) : undefined,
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
    swapFloorAtomic: (state: { fee?: { floorAtomic: bigint } }) => state.fee?.floorAtomic ?? 0n,
    WithdrawalEstimate: () => null,
  }
})
vi.mock("../../../../src/features/withdraw/withdrawQuote", withdrawQuoteMock) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
// The faster option the review offers; undefined offers no speed choice.
const faster = vi.hoisted(() => ({
  offer: undefined as
    | {
        proverTip: bigint
        standardEtaSeconds: number
        tippedEtaSeconds: number
        worstSpeedupSeconds: number
        measured: boolean
      }
    | undefined,
  loading: false,
}))
const useFasterWithdrawalMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<
    typeof import("../../../../src/features/withdraw/useFasterWithdrawal")
  >()),
  useFasterWithdrawal: ({ active }: { active: boolean }) =>
    active ? { offer: faster.offer, loading: faster.loading } : { loading: false },
}))
vi.mock("../../../../src/features/withdraw/useFasterWithdrawal", useFasterWithdrawalMock) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
vi.mock("../../../../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => true })) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
const formatMock = vi.hoisted(() => () => ({
  shortAddr: (v: string) => v,
  shortL1Addr: (v: string) => v,
  usdFigure: (v: string) => v,
  tokenAmount: (v: string) => v,
}))
vi.mock("../../../../src/ui/format", formatMock) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
const errorModalMock = vi.hoisted(() => () => ({
  showReportableError: m.error,
  showErrorModal: m.errorModal,
}))
vi.mock("../../../../src/errors/errorModal", errorModalMock) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
const base = vi.hoisted(() => ({
  chainId: 84532,
  name: "Base Sepolia",
  etaMinutes: 2,
  rpcUrl: "https://base.example",
  in: [],
  out: [],
}))
const quote = vi.hoisted(() => ({ minReceived: 24_500_000n, quoteTimestamp: 1, fillDeadline: 2 }))
const quoteBridgeOut = vi.hoisted(() =>
  vi.fn(async ({ proverTip = 0n }: { proverTip?: bigint }) => ({
    ...quote,
    withdrawalFee: 0n,
    proverTip,
  })),
)
const bridgeOutMock = vi.hoisted(() => () => ({
  bridgeOutChains: () => [
    {
      chain: base,
      tokens: [{ symbol: "USDC", address: "0x3333333333333333333333333333333333333333" }],
    },
  ],
  quoteBridgeOut,
}))
vi.mock("../../../../src/features/withdraw/bridgeOut", bridgeOutMock) // slice-check-ignore: unmigrated screen, as in claimToL1Modal.test.tsx
const { ClaimToL1Modal } = await import("../../../../src/features/paylink/ClaimToL1Modal")
const address = "0x2222222222222222222222222222222222222222"
let container: HTMLDivElement
let root: Root
let link: PaymentLink
function render() {
  act(() =>
    root.render(
      <ClaimToL1Modal
        link={link}
        ready
        onClose={m.close}
        onHandOff={m.handOff}
        onConfirm={m.confirm}
        planSwap={async () => undefined}
      />,
    ),
  )
}
async function click(el: Element | null | undefined) {
  expect(el).toBeTruthy()
  await act(async () => (el as HTMLElement).click())
}
const byText = (label: string) =>
  Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)
beforeEach(() => {
  openTestSession()
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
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
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("claim a direct link to another chain", () => {
  it("quotes the bridge and confirms with the chosen chain", async () => {
    render()
    await act(async () => {})
    await click(container.querySelector('[data-testid="claim-network"]'))
    await click(container.querySelector(`[data-testid="picker-${base.chainId}"]`))
    expect(container.textContent).toContain("Claim to a wallet on Base Sepolia")
    expect(quoteBridgeOut).toHaveBeenCalledWith({
      chainId: base.chainId,
      token: "USDC",
      amount: 25_000_000_000_000_000_000n,
      proverTip: 0n,
    })
    expect(container.querySelector('[data-testid="claim-bridge-receive"]')!.textContent).toBe(
      "≈ 24.50 USDC",
    )
    const input = container.querySelector('input[placeholder="Paste an address"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        address,
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await click(byText("Claim"))
    await click(byText("Confirm and claim"))
    expect(m.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: address,
        swap: undefined,
        proverTip: 0n,
        bridge: { chain: base, token: "USDC", quote: expect.objectContaining(quote) },
      }),
      expect.any(Function),
    )
  })

  it("offers Faster, prices the bridge with its tip and burns it", async () => {
    const tip = 10n ** 17n
    faster.offer = {
      proverTip: tip,
      standardEtaSeconds: 1200,
      tippedEtaSeconds: 300,
      worstSpeedupSeconds: 900,
      measured: true,
    }
    try {
      render()
      await act(async () => {})
      await click(container.querySelector('[data-testid="claim-network"]'))
      await click(container.querySelector(`[data-testid="picker-${base.chainId}"]`))
      const input = container.querySelector('input[placeholder="Paste an address"]')!
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          address,
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
      await click(byText("Claim"))
      await act(async () => {})
      expect(container.textContent).toContain("Speed")
      expect(quoteBridgeOut).toHaveBeenLastCalledWith(expect.objectContaining({ proverTip: tip }))
      await click(byText("Confirm and claim"))
      expect(m.confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          proverTip: tip,
          bridge: expect.objectContaining({ quote: expect.objectContaining({ proverTip: tip }) }),
        }),
        expect.any(Function),
      )
    } finally {
      faster.offer = undefined
    }
  })

  it("keeps Ethereum for email links", async () => {
    link = { ...link, flavor: "email" }
    render()
    await act(async () => {})
    expect(container.querySelector('[data-testid="claim-network"]')).toBeNull()
  })
})
