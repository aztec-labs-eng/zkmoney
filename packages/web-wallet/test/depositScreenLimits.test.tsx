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

// Plenty of shared capacity, read from a fake bucket instead of the network.
const capacity = vi.hoisted(() => ({
  availableAtomic: 40_000n * 10n ** 18n,
  readFails: false,
  epoch: 0,
}))
vi.mock("../src/features/deposit/capacityStore", async () =>
  (await import("./fakeCapacity")).fakeCapacityStore(capacity),
)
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
const { depositCapacityStore } = await import("../src/features/deposit/capacityStore")
const { FAKE_ACTIVE_KEY } = await import("./fakeCapacity")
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
    capacity.availableAtomic = 40_000n * 10n ** 18n
    capacity.readFails = false
    capacity.epoch += 1
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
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

  const loadDepositFacts = () => loadDepositDisplayFacts.mockResolvedValue(FACTS)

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

  describe("shared capacity", () => {
    const panel = (scope: ParentNode = container) =>
      scope.querySelector("[data-testid='funding-capacity-panel']")
    const warning = () => document.querySelector("[data-testid='address-capacity-warning']")
    const gotIt = () =>
      [...document.querySelectorAll<HTMLButtonElement>(".ww-deposit-warning button")].find((b) =>
        b.textContent?.includes("Got it!"),
      )!
    // The Copy button reads "Copied" for a moment after a copy.
    const action = (name: string) =>
      container.querySelectorAll<HTMLButtonElement>(".ww-deposit__actions button")[
        name === "Show" ? 0 : 1
      ]
    const hidePrivacy = () =>
      localStorage.setItem("webwallet.hide-one-time-address-warning", "true")

    it("shows current capacity beside the address and in the QR sheet", async () => {
      hidePrivacy()
      loadDepositDisplayFacts.mockResolvedValue(FACTS)
      await render()
      expect(panel()?.textContent).toContain("40,000 TEST")
      expect(panel()?.textContent).toContain("A saved address or QR code doesn't keep this")
      await act(async () => buttonNamed("Show")!.click())
      const sheet = document.querySelector("dialog[aria-label='Deposit address']")!
      expect(panel(sheet)?.textContent).toContain("40,000 TEST")
      expect(warning()).toBeNull()
    })

    it("names the most that fits current capacity, net of the fee", async () => {
      hidePrivacy()
      capacity.availableAtomic = 500n * 10n ** 18n
      loadDepositFacts()
      await render()
      expect(container.querySelector("[data-testid='address-capacity-detail']")?.textContent).toBe(
        "To fit current capacity, send at most 500.35 TEST.",
      )
    })

    it("repeats a zero-capacity warning on every copy and scan, with no way to hide it", async () => {
      hidePrivacy()
      capacity.availableAtomic = 0n
      loadDepositFacts()
      await render()
      for (const name of ["Copy", "Show", "Copy"]) {
        await act(async () => action(name).click())
        expect(warning()?.textContent).toContain("No network capacity is available right now")
        expect(document.querySelector(".ww-deposit-warning__again")).toBeNull()
        await act(async () => gotIt().click())
        if (name === "Show") {
          await act(async () =>
            document
              .querySelector<HTMLButtonElement>(
                "dialog[aria-label='Deposit address'] [aria-label='Close']",
              )
              ?.click(),
          )
        }
      }
      expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(2)
    })

    it("warns that capacity isn't confirmed when it can't be read, and still allows sharing", async () => {
      hidePrivacy()
      capacity.readFails = true
      loadDepositFacts()
      await render()
      expect(panel()?.textContent).toContain("Capacity could not be checked.")
      await act(async () => buttonNamed("Copy")!.click())
      expect(warning()?.textContent).toContain("isn't confirmed")
      await act(async () => gotIt().click())
      expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1)
    })

    it("lets the checkbox hide the privacy tips but never the capacity warning", async () => {
      capacity.availableAtomic = 0n
      loadDepositFacts()
      await render()
      await act(async () => buttonNamed("Copy")!.click())
      expect(warning()).not.toBeNull()
      expect(document.body.textContent).toContain("Don't show the privacy tips again")
      await act(async () =>
        document.querySelector<HTMLInputElement>(".ww-deposit-warning__again input")!.click(),
      )
      await act(async () => gotIt().click())
      await act(async () => action("Copy").click())
      expect(warning()).not.toBeNull()
      expect(document.body.textContent).not.toContain("This is a unique")
    })

    it("asks before a copy inside the open QR once capacity drops to zero", async () => {
      hidePrivacy()
      loadDepositFacts()
      await render()
      await act(async () => action("Show").click())
      expect(warning()).toBeNull()
      capacity.availableAtomic = 0n
      await act(async () => {
        await depositCapacityStore(FAKE_ACTIVE_KEY).retry()
      })
      await act(async () =>
        document.querySelector<HTMLButtonElement>(".ww-qr-card__label")!.click(),
      )
      expect(warning()?.textContent).toContain("No network capacity is available right now")
      expect(document.body.textContent).not.toContain("This is a unique")
      expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
      await act(async () => gotIt().click())
      expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1)
    })

    it("does not match a swapped token to capacity", async () => {
      hidePrivacy()
      demo.on = true
      capacity.availableAtomic = 500n * 10n ** 18n
      loadDepositFacts()
      await render()
      await act(async () =>
        container.querySelector<HTMLButtonElement>(".ww-deposit__pill")!.click(),
      )
      const usdc = [...container.querySelectorAll(".ww-deposit__picker-row")].find((row) =>
        row.textContent?.includes("USDC"),
      ) as HTMLButtonElement
      await act(async () => usdc.click())
      expect(container.querySelector("[data-testid='address-capacity-detail']")?.textContent).toBe(
        "Maximum send amount for current capacity unavailable: the DAI credited from USDC is set by the swap.",
      )
    })
  })
})
