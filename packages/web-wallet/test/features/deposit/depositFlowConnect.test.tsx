/**
 * The flow picks no wallet of its own: RainbowKit's connect modal does, and the flow carries on with
 * the wallet it connects.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { ScreeningProvider, passThroughScreener } from "@obsidion/front-core"
import type { Hex } from "viem"

const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex
const ACCOUNT = `0x${"a1".repeat(20)}` as Hex
const OTHER = `0x${"a2".repeat(20)}` as Hex
const MANIFEST_TOKEN = "0x00000000000000000000000000000000000000bb" as Hex

// Plenty of shared capacity, read from a fake bucket instead of the network.
const capacity = vi.hoisted(() => ({ availableAtomic: 40_000n * 10n ** 18n }))
const capacityStoreMock = vi.hoisted(
  () => async () => (await import("../../support/fakeCapacity")).fakeCapacityStore(capacity),
)
vi.mock("../../../src/features/deposit/capacityStore", capacityStoreMock) // slice-check-ignore: unmigrated screen, the DepositScreen suites' seams
const frontcoreMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useContractServiceContext: () => ({ contractService: {} }),
}))
vi.mock("@obsidion/front-core", frontcoreMock) // slice-check-ignore: unmigrated screen, the DepositScreen suites' seams
const gateway = {
  depositAddress: vi.fn(async () => ({ address: "0xp001ed", name: "alice.oxide.eth" })),
}
const sipaGatewayMock = vi.hoisted(() => () => ({
  getSipaDepositGateway: () => gateway,
}))
vi.mock("../../../src/features/deposit/sipaGateway", sipaGatewayMock) // slice-check-ignore: unmigrated screen, the DepositScreen suites' seams
const loadDepositFactsMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => {
  const { mockLoadDepositFacts, singleToken } = await import("../../support/depositTokens")
  const tokens = singleToken(MANIFEST_TOKEN, "TEST")
  return mockLoadDepositFacts(
    importOriginal,
    () => tokens,
    async () => ({
      fee: "0.25",
      token: MANIFEST_TOKEN,
      sweepFeeAtomic: 250_000_000_000_000_000n,
      txAmountCap: 5166n * 10n ** 18n,
    }),
  )
})
vi.mock("../../../src/features/sipa/loadDepositFacts", loadDepositFactsMock) // slice-check-ignore: unmigrated screen, the DepositScreen suites' seams
const bridge = vi.hoisted(() => ({ active: false }))
const desktopBridgeMock = vi.hoisted(() => () => ({
  isDesktopL1SubmitActive: () => bridge.active,
  getDesktopL1Bridge: () => null,
}))
vi.mock("../../../src/platform/desktopBridge", desktopBridgeMock) // slice-check-ignore: unmigrated screen, the DepositScreen suites' seams
// Which surface shows is the question; the sheet's own behaviour has its own suite.
const sheet = vi.hoisted(() => () => ({
  DepositFromWalletModal: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="fund-sheet">
      <button type="button" onClick={onClose}>
        close-sheet
      </button>
    </div>
  ),
}))
vi.mock("../../../src/features/deposit/DepositFromWalletModal/DepositFromWalletModal", sheet) // slice-check-ignore: unmigrated screen, the DepositScreen suites' seams
// No WagmiProvider in the test tree. `connect` raises the picker in the same render as the click,
// as RainbowKit's `openConnectModal` does; the tests move the rest of the lifecycle by hand.
const l1 = vi.hoisted(() => ({
  account: null as Hex | null,
  accounts: [] as Hex[],
  chainId: null as number | null,
  connecting: false,
  wrongChain: false,
  pickerOpen: false,
  connect: vi.fn(async () => {
    l1.pickerOpen = true
  }),
  disconnect: vi.fn(),
  // Drops the connected wallet and raises the picker for another.
  connectAnother: vi.fn(() => {
    l1.account = null
    l1.accounts = []
    l1.pickerOpen = true
  }),
}))
vi.mock("../../../src/session/l1Wallet", () => ({ useL1Wallet: () => l1 })) // slice-check-ignore: unmigrated screen, the DepositScreen suites' seams

const { DepositScreen } = await import("../../../src/features/deposit/DepositScreen/DepositScreen")
const { setIdentity } = await import("../../support/identity")
const { pickL1Coin, walletMethod } = await import("../../support/depositFlow")
const noClaim = () => async () => {}
import { seedBootConfig } from "../../support/seedBootConfig"

const { closeSession } = await import("../../../src/session/session")
const { openTestSession } = await import("../../support/session")
beforeEach(() => openTestSession({ wallet: {}, sipaAddresses: gateway }).registrations.ready)
afterEach(closeSession)

describe("DepositFlow — connecting the wallet that sends", () => {
  beforeAll(seedBootConfig)

  let container: HTMLDivElement
  let root: Root

  const sheets = () => document.querySelectorAll("[data-testid='fund-sheet']").length
  const render = (state?: object) =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={[{ pathname: "/deposit", state }]}>
          <ScreeningProvider screener={passThroughScreener}>
            <DepositScreen claimName={noClaim} />
          </ScreeningProvider>
        </MemoryRouter>,
      )
    })
  const picker = () => document.querySelector("[data-testid^='deposit-chain-']")
  /** The picker's L1 coin, then the method step's wallet row. */
  const chooseWallet = async () => {
    await pickL1Coin("TEST")
    const row = walletMethod()
    expect(row?.disabled).toBe(false)
    await act(async () => row!.click())
  }
  const walletLands = (account: Hex) => {
    l1.account = account
    l1.accounts = [account]
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    l1.account = null
    l1.accounts = []
    l1.pickerOpen = false
    bridge.active = false
    localStorage.clear()
    await setIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("opens RainbowKit's modal with no wallet connected and carries on once one connects", async () => {
    await render({ startDeposit: true })
    await chooseWallet()
    expect(l1.connect).toHaveBeenCalledOnce()
    expect(sheets()).toBe(0)

    walletLands(ACCOUNT)
    await render()
    expect(sheets()).toBe(1)
  })

  it("sends from the connected wallet with no wallet list in between", async () => {
    walletLands(ACCOUNT)
    await render({ startDeposit: true })
    await chooseWallet()
    expect(l1.connect).not.toHaveBeenCalled()
    expect(sheets()).toBe(1)
  })

  it("asks for another wallet from the landing, then picks the coin it sends", async () => {
    walletLands(ACCOUNT)
    await render()
    await act(async () =>
      container.querySelector<HTMLElement>("[data-testid='deposit-new-address']")!.click(),
    )
    expect(l1.connectAnother).toHaveBeenCalledOnce()
    expect(picker()).toBeNull()

    walletLands(OTHER)
    await render()
    expect(picker()).not.toBeNull()
    await pickL1Coin("TEST")
    // The wallet just connected sends; the coin was all that was left to pick.
    expect(l1.connect).not.toHaveBeenCalled()
    expect(sheets()).toBe(1)
  })

  it("drops the landing's Connect wallet when the picker closes without a wallet", async () => {
    await render()
    await act(async () =>
      container.querySelector<HTMLElement>("[data-testid='deposit-new-address']")!.click(),
    )
    l1.pickerOpen = false
    await render()
    walletLands(ACCOUNT)
    await render()
    expect(picker()).toBeNull()
  })
})
