/**
 * The deposit page opens on its landing: the address, Connect wallet and the saved wallets. Asked to
 * start a deposit, it opens the flow's first step. A bridge-in still bridging never takes it over.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { ScreeningProvider, passThroughScreener, type BridgeInRecord } from "@obsidion/front-core"
import type { Hex } from "viem"

const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex
const MANIFEST_TOKEN = "0x00000000000000000000000000000000000000bb" as Hex
const ORIGIN_TX = `0x${"0b".repeat(32)}` as Hex
const DEPOSITOR = `0x${"a1".repeat(20)}` as Hex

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
const sipaGatewayMock = vi.hoisted(() => () => ({
  getSipaDepositGateway: () => ({
    depositAddress: vi.fn(async () => ({ address: "0xp001ed", name: "alice.oxide.eth" })),
  }),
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
// The profile bridges in from Base; the provider still sees the bridge-in as pending.
const bridgeChainsMock = vi.hoisted(() => async (importOriginal: <T>() => Promise<T>) => {
  const actual = await importOriginal<typeof import("../../../src/features/deposit/bridgeChains")>()
  const bridge = {
    provider: "across",
    apiUrl: "https://across.example/api",
    chains: [
      {
        chainId: 8453,
        name: "Base",
        etaMinutes: 7,
        rpcUrl: "",
        in: [{ symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }],
        out: [],
      },
    ],
  }
  const provider = { quote: vi.fn(), status: vi.fn(async () => ({ status: "pending" })) }
  return { ...actual, profileBridge: () => bridge, bridgeInProvider: () => provider }
})
vi.mock("../../../src/features/deposit/bridgeChains", bridgeChainsMock) // slice-check-ignore: unmigrated screen, the DepositScreen suites' seams
const bridgeInModalMock = vi.hoisted(() => () => ({
  BridgeInModal: () => <div data-testid="bridge-sheet" />,
  SwitchAccountModal: () => null,
}))
vi.mock("../../../src/features/deposit/BridgeInModal", bridgeInModalMock) // slice-check-ignore: unmigrated screen, the DepositScreen suites' seams
const l1WalletMock = vi.hoisted(() => () => ({
  useL1Wallet: () => ({
    account: null,
    accounts: [],
    chainId: null,
    connecting: false,
    wrongChain: false,
    walletName: null,
    pickerOpen: false,
    connect: vi.fn(),
    disconnect: vi.fn(),
    wallets: [],
  }),
}))
vi.mock("../../../src/session/l1Wallet", l1WalletMock) // slice-check-ignore: unmigrated screen, the DepositScreen suites' seams

const { DepositScreen } = await import("../../../src/features/deposit/DepositScreen/DepositScreen")
const { setIdentity } = await import("../../support/identity")
const noClaim = () => async () => {}
const { seedBootConfig } = await import("../../support/seedBootConfig")
const { closeSession } = await import("../../../src/session/session")
const { openTestSession } = await import("../../support/session")
const { testContacts } = await import("../../support/contacts")

const pending: BridgeInRecord = {
  originTxHash: ORIGIN_TX,
  originChainId: 8453,
  depositor: DEPOSITOR,
  recipient: `0x${"d1".repeat(20)}`,
  symbol: "USDC",
  inputAmount: "20500000",
  outputAmount: "20000000000000000000",
  fee: "500000",
  status: "pending",
  startTime: 1,
}

describe("DepositScreen landing", () => {
  beforeAll(seedBootConfig)

  let container: HTMLDivElement
  let root: Root
  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid='${id}']`)
  /** The flow's first step, the network and coin picker. */
  const picker = () => document.querySelector("[data-testid^='deposit-chain-']")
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
  /** The session's contact book; a test adds its saved wallets before it renders. */
  let book: ReturnType<typeof testContacts>
  const settle = async () => {
    for (let i = 0; i < 5; i++) await act(async () => {})
  }

  beforeEach(async () => {
    localStorage.clear()
    book = testContacts()
    await setIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })
    const session = openTestSession({ wallet: {}, contacts: book })
    await session.registrations.ready
    await session.bridgeIns.create(pending)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    closeSession()
  })

  it("offers the address and Connect wallet with no saved wallet, and opens no bridge-in still bridging", async () => {
    await render()
    await settle()
    expect(byTestId("deposit-show-address")).not.toBeNull()
    expect(byTestId("deposit-new-address")).not.toBeNull()
    expect(picker()).toBeNull()
    expect(byTestId("bridge-sheet")).toBeNull()
  })

  it("stays on the landing and the saved wallets when there are some", async () => {
    await book.addEntries([
      {
        name: "Rabby",
        address: DEPOSITOR,
        addressKind: "ethereum-l1",
        l1Wallet: { provider: "rabby", provenance: "deposit-funder", lastUsedAt: 1 },
      },
    ] as never)
    await render()
    await settle()
    expect(byTestId("deposit-new-address")).not.toBeNull()
    expect(container.textContent).toContain("Rabby")
    expect(picker()).toBeNull()
    expect(byTestId("bridge-sheet")).toBeNull()
  })

  it("opens the first step when asked to start a new deposit", async () => {
    await book.addEntries([
      {
        name: "Rabby",
        address: DEPOSITOR,
        addressKind: "ethereum-l1",
        l1Wallet: { provider: "rabby", provenance: "deposit-funder", lastUsedAt: 1 },
      },
    ] as never)
    await render({ startDeposit: true })
    await settle()
    expect(picker()).not.toBeNull()
  })
})
