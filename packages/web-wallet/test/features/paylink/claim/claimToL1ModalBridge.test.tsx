import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PaymentLink } from "../../../../src/features/paylink/types"

vi.mock("../../../../src/lib/analytics", () => ({ fireEvent: vi.fn(), failureCode: vi.fn() }))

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
vi.mock("@obsidion/web-ds", () => ({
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
vi.mock("../../../../src/features/paylink/emailClaim", () => ({
  obtainEmailL1Proof: m.verify,
  emailL1Caller: m.caller,
}))
vi.mock("../../../../src/features/paylink/paylinkSource", () => ({
  paylinkTuple: async () => ({ plainWithdrawalExecutor: m.executor }),
}))
vi.mock("../../../../src/config/env", () => ({ getConfig: () => m.config }))
vi.mock("../../../../src/ui/screening", () => ({
  useScreenedAddress: () => m.screening,
  ScreeningNotice: () => <p>Screening</p>,
}))
vi.mock("../../../../src/features/deposit/l1Wallet", () => ({ useL1Wallet: () => ({}) }))
vi.mock("../../../../src/features/withdraw/WithdrawScreen", () => ({ useSavedL1Wallets: () => [] }))
// A priced direct route with no swap. `route` switches it to the two states where the fee is
// missing — still being read, and reported as unreadable.
const DIRECT_FEE = vi.hoisted(() => 350_000_000_000_000_000n)
const route = vi.hoisted(() => ({ state: "ready" as "ready" | "pending" | "unavailable" }))
vi.mock("../../../../src/features/withdraw/withdrawQuote", async () => {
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
vi.mock("../../../../src/features/withdraw/useFasterWithdrawal", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../../src/features/withdraw/useFasterWithdrawal")
  >()),
  useFasterWithdrawal: ({ active }: { active: boolean }) =>
    active ? { offer: faster.offer, loading: faster.loading } : { loading: false },
}))
vi.mock("../../../../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => true }))
vi.mock("../../../../src/ui/format", () => ({
  shortAddr: (v: string) => v,
  shortL1Addr: (v: string) => v,
  usdFigure: (v: string) => v,
  tokenAmount: (v: string) => v,
}))
vi.mock("../../../../src/errors/errorModal", () => ({
  showReportableError: m.error,
  showErrorModal: m.errorModal,
}))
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
vi.mock("../../../../src/features/withdraw/bridgeOut", () => ({
  bridgeOutChains: () => [
    {
      chain: base,
      tokens: [{ symbol: "USDC", address: "0x3333333333333333333333333333333333333333" }],
    },
  ],
  quoteBridgeOut,
}))
// Another chain is offered only with bridge-out on; the flag is read once, as the module loads.
vi.stubEnv("VITE_BRIDGE_OUT", "true")
afterAll(() => vi.unstubAllEnvs())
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
