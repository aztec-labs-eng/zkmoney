/** Guards: an over-limit or uncapacitated deposit waits; failed reads show; closed sheets stop. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import {
  ScreeningProvider,
  memoryStore,
  passThroughScreener,
  type ResourceState,
} from "@obsidion/front-core"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Hex } from "viem"
import type { SipaKeys } from "../../../src/features/deposit/sipaRail"
import { LIMIT, LIMIT_USD, grouped } from "../../support/publicLimit"

const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex
const ADDRESS = "0x7b3E9c41aD02f8B5c6E1d7a9F04c3B8e2A61d9F0"
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
const TUPLE = {
  rollupVersion: "7",
  portal: "0x00000000000000000000000000000000000000a0",
  forwardingTable: "0x00000000000000000000000000000000000000fb",
} as OxideEnvTuple

const aztec = { obsidionWallet: { networkId: "0xnet" } }
const contracts = { contractService: {} }
// The open's pool read hits: the coin row shows the address with no derivation.
const depositAddress = vi.fn(async () => ({ address: ADDRESS, name: "alice.oxide.eth" }))
const gateway = { depositAddress }

const navigate = vi.hoisted(() => vi.fn())
const fireEvent = vi.hoisted(() => vi.fn())
// What the rail observes at the address, in DAI units: the coin it settles in.
const held = vi.hoisted(() => vi.fn(async () => 0n))
// Plenty of shared capacity, read from a fake bucket instead of the network.
const capacity = vi.hoisted(() => ({
  availableAtomic: 40_000n * 10n ** 18n,
  readFails: false,
  epoch: 0,
}))
vi.mock("../../../src/features/deposit/depositArrival", () => ({
  useDepositArrivalMinutes: () => 5,
}))
vi.mock("../../../src/features/deposit/capacityStore", async () =>
  (await import("../../support/fakeCapacity")).fakeCapacityStore(capacity),
)
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("../../../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/lib/analytics")>()),
  fireEvent,
}))
vi.mock("../../../src/ui/usePhoneLayout", () => ({ usePhoneLayout: () => false }))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useContractServiceContext: () => contracts,
}))
// The mainnet coin list: DAI settles, USDC and USDT are swapped into it.
vi.mock("../../../src/features/sipa/loadDepositFacts", async (importOriginal) => {
  const { MAINNET_DAI, mainnetTokens, mockLoadDepositFacts } = await import(
    "../../support/depositTokens"
  )
  const tokens = mainnetTokens()
  return mockLoadDepositFacts(
    importOriginal,
    () => tokens,
    async () => ({
      fee: "0.25",
      token: MAINNET_DAI,
      sweepFeeAtomic: 250_000_000_000_000_000n,
      txAmountCap: 5166n * 10n ** 18n,
    }),
  )
})
vi.mock("../../../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
// No WagmiProvider in the test tree; no wallet is connected.
const l1 = vi.hoisted(() => ({
  account: null,
  accounts: [],
  chainId: null,
  connecting: false,
  wrongChain: false,
  walletName: null,
  pickerOpen: false,
  connect: vi.fn(),
  disconnect: vi.fn(),
}))
vi.mock("../../../src/session/l1Wallet", () => ({ useL1Wallet: () => l1 }))

const { DepositScreen } = await import("../../../src/features/deposit/DepositScreen/DepositScreen")
const { setIdentity } = await import("../../support/identity")
const noClaim = () => async () => {}
const { seedBootConfig } = await import("../../support/seedBootConfig")
const { provideFakeDepositRail } = await import("../../support/fakeDepositRail")

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid='${id}']`)
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === text)
const sheet = () => document.querySelector("dialog[aria-label='Deposit address']")

const { closeSession } = await import("../../../src/session/session")
const { openTestSession } = await import("../../support/session")
const { seedDeviceKeys } = await import("../../support/page")
beforeEach(
  () =>
    openTestSession({ wallet: aztec.obsidionWallet, sipaAddresses: gateway }).registrations.ready,
)
afterEach(closeSession)

describe("DepositScreen with the address sheet", () => {
  beforeAll(seedBootConfig)

  let container: HTMLDivElement
  let root: Root
  let check: ReturnType<typeof provideFakeDepositRail>

  const render = () =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <ScreeningProvider screener={passThroughScreener}>
            <DepositScreen claimName={noClaim} />
          </ScreeningProvider>
        </MemoryRouter>,
      )
    })
  const openCoin = (symbol: string) => act(async () => byTestId(`deposit-coin-${symbol}`)!.click())
  const closeSheet = () =>
    act(async () => sheet()!.querySelector<HTMLButtonElement>("[aria-label='Close']")!.click())
  const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

  beforeEach(async () => {
    vi.clearAllMocks()
    held.mockResolvedValue(0n)
    capacity.availableAtomic = 40_000n * 10n ** 18n
    capacity.readFails = false
    capacity.epoch += 1
    localStorage.clear()
    check = provideFakeDepositRail({ addresses: () => [ADDRESS], held, token: () => USDC as Hex })
    await seedDeviceKeys({ hideDepositPrivacyDisclaimer: "true" })
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } })
    await setIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    vi.useRealTimers()
    await act(async () => root.unmount())
    container.remove()
  })

  it("waits for capacity, not an arrival, when a deposit lands on zero capacity", async () => {
    vi.useFakeTimers()
    capacity.availableAtomic = 0n
    await render()
    await openCoin("DAI")
    await act(async () => byTestId("deposit-copy")!.click())
    await tick(2000)
    held.mockResolvedValue(50n * 10n ** 18n)
    await act(async () => byTestId("deposit-check-again")!.click())

    expect(sheet()!.textContent).toContain("50 DAI spotted")
    expect(sheet()!.textContent).toContain("over what the network can take right now")
    expect(sheet()!.textContent).toContain("Waiting for capacity")
    expect(sheet()!.textContent).not.toContain("should arrive in about")
    expect(byTestId("deposit-arriving")!.textContent).toBe(
      "50 DAI sent · 49.75 DAI arriving · once capacity frees up",
    )
  })

  it("forgets a copy's hand-off when the sheet closes before it", async () => {
    vi.useFakeTimers()
    await render()
    await openCoin("USDC")
    await act(async () => byTestId("deposit-copy")!.click())
    expect(byTestId("deposit-copy")!.textContent).toBe("Address copied!")
    await closeSheet()
    await openCoin("USDC")
    await tick(2000)
    expect(sheet()!.textContent).toContain("Send USDC to this address")
    expect(sheet()!.textContent).not.toContain("Waiting for your USDC")
    expect(byTestId("deposit-copy")).not.toBeNull()
  })

  it("says the address couldn't be checked after a failed read, until a read succeeds", async () => {
    vi.useFakeTimers()
    await render()
    await openCoin("USDC")
    await act(async () => byTestId("deposit-copy")!.click())
    await tick(2000)

    held.mockRejectedValueOnce(new Error("rpc down"))
    await act(async () => byTestId("deposit-check-again")!.click())
    expect(byTestId("deposit-balance")!.textContent).toBe(
      "Couldn't check this address. Check your connection and try again.",
    )
    expect(sheet()!.textContent).toContain("Waiting for your USDC")

    // The pill spins for a moment after a press before it takes another.
    await tick(800)
    const passes = check.mock.calls.length
    await act(async () => byTestId("deposit-check-again")!.click())
    expect(check).toHaveBeenCalledTimes(passes + 1)
    expect(byTestId("deposit-balance")!.textContent).toBe(
      "Balance at this address: $0 USDC · Last checked 0s ago",
    )
  })

  it("holds a deposit over the per-transaction limit for recovery from Activity", async () => {
    vi.useFakeTimers()
    await render()
    await openCoin("DAI")
    await act(async () => byTestId("deposit-copy")!.click())
    await tick(2000)
    held.mockResolvedValue(BigInt(LIMIT + 100) * 10n ** 18n)
    await act(async () => byTestId("deposit-check-again")!.click())

    expect(sheet()!.textContent).toContain(`${grouped(LIMIT + 100)} DAI spotted`)
    expect(sheet()!.textContent).toContain(`This deposit is over the ${LIMIT_USD} limit`)
    expect(sheet()!.textContent).toContain("Over the limit")
    expect(byTestId("deposit-arriving")!.textContent).toBe(
      `${grouped(LIMIT + 100)} DAI sent · recovery needed`,
    )
    expect(sheet()!.textContent).not.toContain("arriving")
    expect(sheet()!.querySelector('[data-testid="deposit-spotted"] .zkm-spinner-icon')).toBeNull()
    expect(sheet()!.textContent).toContain("Recovery sends the whole amount")

    await act(async () => button("Open Activity")!.click())
    expect(navigate).toHaveBeenCalledWith("/activity")
  })

  describe("before the account's keys are ready", () => {
    // The derivation's first L2 read: it shows the derivation started, and holds it there.
    const getBlock = vi.fn(() => new Promise<never>(() => {}))
    const keys = memoryStore<ResourceState<SipaKeys>>({ status: "pending" })
    const failed = () =>
      fireEvent.mock.calls.filter(([event]) => event === "address_resolve_failed")

    beforeEach(async () => {
      const { getConfig } = await import("../../../src/config/env")
      const { primeOxideTuple } = await import("../../../src/config/oxideTuple")
      const { createSipaAddresses } = await import("../../../src/features/deposit/sipaAddresses")
      primeOxideTuple(getConfig(), TUPLE)
      getBlock.mockClear()
      keys.set({ status: "pending" })
      const open = openTestSession({ wallet: { networkId: "0xnet", node: { getBlock } } })
      await openTestSession({
        sipaAddresses: createSipaAddresses({
          store: open.sipaDeposits,
          wallet: open.wallet,
          keys: { ...keys.readonly, name: "sipaKeys", demand() {}, retry() {}, close() {} },
          discovery: open.sipaDiscovery,
          identity: open.identity,
          railPending: open.railPending,
          wakeBroadcasts: () => {},
          wake: async () => {},
        }),
      }).registrations.ready
    })

    it("waits for them with no failure, then derives the address", async () => {
      await render()
      await openCoin("DAI")
      for (let i = 0; i < 3; i++) await act(async () => {})
      expect(failed()).toEqual([])
      expect(getBlock).not.toHaveBeenCalled()

      await act(async () => keys.set({ status: "ready", value: {} as SipaKeys }))
      await vi.waitFor(() => expect(getBlock).toHaveBeenCalledOnce())
      expect(failed()).toEqual([])
    })

    it("stops waiting when the screen closes, and reports nothing", async () => {
      await render()
      await openCoin("DAI")
      await act(async () => root.unmount())
      for (let i = 0; i < 3; i++) await act(async () => {})
      expect(failed()).toEqual([])
      root = createRoot(container)
    })
  })
})
