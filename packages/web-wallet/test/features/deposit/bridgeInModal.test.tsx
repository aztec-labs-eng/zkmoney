/**
 * Bridging in pays a fresh deposit address exactly the amount asked in DAI, the fee on top: the user's
 * wallet signs the provider's approvals and then its bridge call on the origin chain, and the sheet
 * follows the bridge until it fills or comes back.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import type { BridgeInProvider, BridgeInStatus } from "@obsidion/front-core"
import type { ConfigBridge } from "@obsidion/config-client"
import { BridgeInModal } from "../../../src/features/deposit/BridgeInModal"
import type { DepositTokenOption } from "../../../src/features/deposit/loadDepositFacts"

const ACCOUNT = `0x${"a1".repeat(20)}` as Address
const FRESH = `0x${"f0".repeat(20)}` as Address
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address
const L1_USDC = `0x${"0c".repeat(20)}` as Address
const L1_DAI = `0x${"da".repeat(20)}` as Address
const APPROVE = `0x${"01".repeat(32)}` as Hex
const DEPOSIT = `0x${"02".repeat(32)}` as Hex

const sent = vi.hoisted(() => ({ txs: [] as { to: string; data: string }[] }))
vi.mock("../../../src/features/deposit/l1Wallet", () => ({
  isWalletRejection: () => false,
  getL1Clients: async () => ({
    chain: { id: 8453 },
    walletClient: {
      sendTransaction: async (tx: { to: string; data: string }) => {
        sent.txs.push(tx)
        return sent.txs.length === 1 ? APPROVE : DEPOSIT
      },
    },
  }),
}))
vi.mock("viem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viem")>()),
  createPublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) =>
      functionName === "decimals" ? 6 : 1_000_000_000n,
    waitForTransactionReceipt: async () => ({ status: "success" }),
  }),
}))
vi.mock("../../../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))

const bridge: ConfigBridge = {
  provider: "across",
  apiUrl: "https://across.example/api",
  chains: [
    {
      chainId: 8453,
      name: "Base",
      etaMinutes: 7,
      rpcUrl: "https://base.example",
      in: [{ symbol: "USDC", address: BASE_USDC }],
      out: [],
    },
  ],
}
const coins: DepositTokenOption[] = [
  { address: L1_DAI, symbol: "DAI", decimals: 18, icon: "", settlesIn: L1_DAI, swapped: false },
  { address: L1_USDC, symbol: "USDC", decimals: 6, icon: "", settlesIn: L1_DAI, swapped: true },
]

describe("BridgeInModal", () => {
  let container: HTMLDivElement
  let root: Root
  let status: BridgeInStatus
  let provider: BridgeInProvider & { quote: ReturnType<typeof vi.fn> }
  const onSent = vi.fn()
  const onEthereum = vi.fn()

  const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)
  const press = (id: string) => act(async () => byTestId(id)!.click())
  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(500)))
  const render = (fixedAmount?: string) =>
    act(async () =>
      root.render(
        <BridgeInModal
          fixedAmount={fixedAmount}
          bridge={bridge}
          provider={provider}
          account={ACCOUNT}
          walletName="Rabby"
          handle="alice"
          l1ChainId={1}
          l1ChainName="Ethereum"
          coins={coins}
          arriving={(_, amount) => ({ amount: String(Number(amount) / 1e18 - 0.5), symbol: "DAI" })}
          recipient={async () => FRESH}
          onSent={onSent}
          onEthereum={onEthereum}
          onAddressInstead={() => {}}
          onClose={() => {}}
        />,
      ),
    )
  const enter = async (amount: string) => {
    const input = byTestId("bridge-in-amount") as HTMLInputElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      set.call(input, amount)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await settle()
  }

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    sent.txs = []
    localStorage.clear()
    status = { status: "pending" }
    provider = {
      quote: vi.fn(async (request) => ({
        inputAmount: request.inputAmount ?? request.outputAmount / 10n ** 12n + 500_000n,
        outputAmount: request.outputAmount ?? (request.inputAmount - 500_000n) * 10n ** 12n,
        fee: 500_000n,
        fillSeconds: 10,
        expiresAt: Date.now() + 60_000,
        txs: [
          { chainId: 8453, to: BASE_USDC, data: "0xa0" as Hex },
          { chainId: 8453, to: `0x${"b5".repeat(20)}` as Address, data: "0xb0" as Hex },
        ],
      })),
      status: vi.fn(async () => status),
    }
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  it("bridges what was typed to a fresh deposit address, approvals first, and follows it to the fill", async () => {
    await render()
    await enter("500.5")
    expect(byTestId("bridge-in-to")!.textContent).toContain("≈ 499.5")
    expect(byTestId("bridge-in-to")!.textContent).toContain("Fee $0.50")

    expect(byTestId("bridge-in-to")!.textContent).toContain("DAI")
    await press("bridge-in-review")
    expect(document.body.textContent).toContain("500.50 USDC")
    expect(document.body.textContent).toContain("USDC → DAI")
    await press("bridge-in-send")
    await settle()

    expect(provider.quote).toHaveBeenLastCalledWith(
      expect.objectContaining({
        inputToken: BASE_USDC,
        outputToken: L1_DAI,
        inputAmount: 500_500_000n,
        recipient: FRESH,
        depositor: ACCOUNT,
      }),
    )
    expect(sent.txs.map((tx) => tx.data)).toEqual(["0xa0", "0xb0"])
    expect(onSent).toHaveBeenCalledOnce()
    expect(document.body.textContent).toContain("Bridging · step 1 of 2")
    expect(provider.status).toHaveBeenCalledWith(8453, DEPOSIT)

    status = { status: "filled", fillTxHash: `0x${"03".repeat(32)}` as Hex }
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
    expect(document.body.textContent).toContain("500 DAI bridged")
    expect(document.body.textContent).toContain("Arriving in your balance")
  })

  it("sends the whole balance on MAX, the fee coming out of it", async () => {
    await render()
    await act(async () =>
      [...document.querySelectorAll("button")].find((b) => b.textContent === "MAX")!.click(),
    )
    await settle()
    expect(provider.quote).toHaveBeenLastCalledWith(
      expect.objectContaining({ inputAmount: 1_000_000_000n }),
    )
    expect(document.body.textContent).not.toContain("Balance not enough")
    expect(byTestId("bridge-in-review")).not.toHaveProperty("disabled", true)
  })

  it("lands a request's fixed amount exactly, the fee on top", async () => {
    await render("20")
    await settle()
    expect(provider.quote).toHaveBeenLastCalledWith(
      expect.objectContaining({ outputAmount: 20n * 10n ** 18n }),
    )
  })

  it("says the bridge did not complete when it comes back, and starts again on Try again", async () => {
    status = { status: "refunded" }
    await render()
    await enter("20")
    await press("bridge-in-review")
    await press("bridge-in-send")
    await settle()

    expect(document.body.textContent).toContain("Bridge didn't complete")
    expect(document.body.textContent).toContain("back in your wallet on Base")
    await act(async () =>
      [...document.querySelectorAll("button")].find((b) => b.textContent === "Try again")!.click(),
    )
    expect(byTestId("bridge-in-amount")).not.toBeNull()
  })

  it("hands the L1 back to the direct deposit", async () => {
    await render()
    await press("transfer-asset")
    await press("picker-1")
    expect(onEthereum).toHaveBeenCalledOnce()
  })
})
