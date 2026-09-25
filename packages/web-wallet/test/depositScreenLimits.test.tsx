/**
 * The deposit screen shows the per-deposit limits beside the address, whatever the one-time
 * warning's "don't show again" setting, and repeats them in the QR sheet. The fee block still
 * holds copy and scan while the fee is unread.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { ScreeningProvider, passThroughScreener } from "@obsidion/front-core"
import type { Hex } from "viem"

const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex
const MANIFEST_TOKEN = "0x00000000000000000000000000000000000000bb"

const loadDepositDisplayFacts = vi.hoisted(() => vi.fn())
const demo = vi.hoisted(() => ({ on: false }))

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}))
vi.mock("../src/dev/demoFlag", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/dev/demoFlag")>()),
  isDemoMode: () => demo.on,
}))
vi.mock("../src/features/deposit/l1DepositTokenBalance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/deposit/l1DepositTokenBalance")>()),
  readL1TokenBalance: vi.fn(async () => 0n),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
}))
const gateway = {
  depositAddress: vi.fn(async () => ({ address: "0xdeadbeef", name: "alice.oxide.eth" })),
  pooledDepositAddress: vi.fn(async () => ({ address: "0xp001ed", name: "alice.oxide.eth" })),
}
vi.mock("../src/features/deposit/sipaGateway", () => ({ getSipaDepositGateway: () => gateway }))
vi.mock("../src/features/deposit/loadDepositFacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/deposit/loadDepositFacts")>()),
  loadDepositDisplayFacts,
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "x",
  lapTimer: () => () => 0,
  amountBucket: () => "b",
}))
vi.mock("../src/features/deposit/l1Wallet", () => ({
  useL1Wallet: () => ({
    account: null,
    accounts: [],
    chainId: null,
    connecting: false,
    wrongChain: false,
    connect: vi.fn(),
    disconnect: vi.fn(),
  }),
}))
vi.mock("uqr", () => ({ renderSVG: (value: string) => `<svg data-uri="${value}"></svg>` }))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {title}
    </button>
  ),
  Spinner: () => null,
  TopNavIconButton: () => null,
}))

const { DepositScreen, QUOTE_PENDING } = await import("../src/features/deposit/DepositScreen")
const { saveWalletIdentity } = await import("../src/features/identity/walletIdentity")
const { MAX_SEND_UNAVAILABLE } = await import("../src/features/deposit/AddressLimits")
import { seedBootConfig } from "./seedBootConfig"

const FACTS = {
  fee: "0.35",
  token: MANIFEST_TOKEN,
  sweepFeeAtomic: 250_000_000_000_000_000n,
  fpcFundingCutAtomic: 100_000_000_000_000_000n,
}

describe("DepositScreen — limits beside the address", () => {
  beforeAll(seedBootConfig)

  let container: HTMLDivElement
  let root: Root

  const buttonNamed = (text: string) =>
    [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text))
  const limits = (scope: ParentNode = container) =>
    scope.querySelector("[data-testid='address-limits']")
  const maxSend = (scope: ParentNode = container) =>
    scope.querySelector("[data-testid='address-limits-max-send']")?.textContent
  const maxCredit = (scope: ParentNode = container) =>
    scope.querySelector("[data-testid='address-limits-max-credit']")?.textContent

  const render = () =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <ScreeningProvider screener={passThroughScreener}>
            <DepositScreen />
          </ScreeningProvider>
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    vi.clearAllMocks()
    demo.on = false
    localStorage.clear()
    localStorage.setItem("webwallet.hide-deposit-privacy-disclaimer", "true")
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("keeps the limits beside the address after the one-time warning is hidden", async () => {
    localStorage.setItem("webwallet.hide-one-time-address-warning", "true")
    loadDepositDisplayFacts.mockResolvedValue(FACTS)
    await render()

    expect(limits()?.textContent).toContain("Maximum per deposit")
    expect(limits()?.textContent).toContain("$2,500")
    expect(limits()?.textContent).toContain("sent, including fees")
    expect(limits()?.textContent).toContain("counts 1 TEST as $1")
    expect(maxSend()).toBe("2,500 TEST")
    // Net of the current fee: 0.25 sweep fee + 0.1 funding cut.
    expect(maxCredit()).toBe("2,499.65 TEST")
  })

  it("repeats the limits in the QR sheet", async () => {
    localStorage.setItem("webwallet.hide-one-time-address-warning", "true")
    loadDepositDisplayFacts.mockResolvedValue(FACTS)
    await render()

    await act(async () => buttonNamed("Show")!.click())
    const sheet = document.querySelector("dialog[aria-label='Deposit address']")!
    expect(limits(sheet)).not.toBeNull()
    expect(maxSend(sheet)).toBe("2,500 TEST")
  })

  it("reads as checking while the fee is out", async () => {
    loadDepositDisplayFacts.mockReturnValue(new Promise(() => {}))
    await render()

    expect(limits()).not.toBeNull()
    expect(maxSend()).toBe(QUOTE_PENDING)
  })

  it("names no maximum and holds copy and scan while the fee is unavailable", async () => {
    loadDepositDisplayFacts.mockRejectedValue(new Error("rpc down"))
    await render()

    expect(maxSend()).toBe(MAX_SEND_UNAVAILABLE)
    expect(maxCredit()).toBe(MAX_SEND_UNAVAILABLE)
    expect(container.textContent).toContain("$2,500")
    expect(buttonNamed("Copy")?.disabled).toBe(true)
    expect(buttonNamed("Show")?.disabled).toBe(true)
  })

  it("names the swap for a token the portal does not settle in", async () => {
    demo.on = true
    loadDepositDisplayFacts.mockResolvedValue(FACTS)
    await render()

    await act(async () => container.querySelector<HTMLButtonElement>(".ww-deposit__pill")!.click())
    const usdc = [...container.querySelectorAll(".ww-deposit__picker-row")].find((row) =>
      row.textContent?.includes("USDC"),
    ) as HTMLButtonElement
    await act(async () => usdc.click())

    expect(maxSend()).toBe("2,500 USDC")
    // The swap sets the DAI credited, so no credit is stated.
    expect(maxCredit()).toBe(MAX_SEND_UNAVAILABLE)
    expect(limits()?.textContent).toContain("counts 1 USDC as $1")
    expect(limits()?.textContent).toContain("USDC is swapped to DAI at the market rate")
  })
})
