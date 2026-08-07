import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest"
import { PendingRegistrationStore } from "@obsidion/front-core"
import type { Hex } from "viem"

const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex

const depositAddress = vi.fn(async () => ({ address: "0xdeadbeef", name: "alice.oxide.eth" }))
const accountNeedsInit = vi.fn(async () => false)

// Stable identities: the resolve effect keys on these, and a fresh object per render would
// re-fire it forever.
const aztec = { obsidionWallet: {} }
const contracts = { contractService: {} }
const accountCtx = { obsidionAccount: {} }

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => accountCtx,
  useAztecContext: () => aztec,
  useContractServiceContext: () => contracts,
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({
    network: "testnet",
    l1ChainId: 11155111,
    l1RpcUrl: "http://127.0.0.1:8545",
    l1Chain: { name: "Sepolia" },
  }),
}))
vi.mock("../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({ depositAddress, deposit: vi.fn() }),
}))
vi.mock("../src/features/deposit/l1Wallet", () => ({
  useL1Wallet: () => ({
    account: null,
    accounts: [],
    connecting: false,
    wrongChain: false,
    connect: vi.fn(),
    switchNetwork: vi.fn(),
    switchAccount: vi.fn(),
    selectAccount: vi.fn(),
  }),
}))
vi.mock("../src/features/onboarding/accountSetup", () => ({ accountNeedsInit }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
// The DS drags in liquid-glass optics jsdom can't render; this test is about which surface shows.
vi.mock("@obsidion/web-ds", () => ({
  AmountChipRow: () => null,
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DoubleCheckIcon: () => null,
  GlassRowCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Icon: () => null,
  PrimaryGradientButton: ({ title }: { title: string }) => <button>{title}</button>,
  ScreenNavBar: () => null,
  Spinner: () => null,
  TextField: () => null,
}))

const { ReceiveScreen } = await import("../src/features/deposit/ReceiveScreen")
const { saveWalletIdentity } = await import("../src/features/identity/walletIdentity")
const { applyIdentityOutcome, getPendingStore, resetDetectionSettledForTests, runBootDetection } =
  await import("../src/features/onboarding/webRegistration")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

/**
 * The deposit gate is effectful, not cosmetic: no address may be derived or published while the
 * tag is unconfirmed. The transition is what this covers — settling must open the gate in place,
 * without the remount that would otherwise be the only thing to reset the once-per-mount ref.
 */
describe("ReceiveScreen — claiming gate", () => {
  let container: HTMLDivElement
  let root: Root

  async function seedPendingClaim() {
    ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
    localStorage.clear()
    const store = getPendingStore()
    await store.upsert(
      ACCOUNT,
      {},
      {
        tag: "alice",
        nameHash: `0x${"77".repeat(32)}` as Hex,
        l2Address: L2_ADDRESS,
        l1ChainId: 11155111,
        phase: "submitted",
        retries: 0,
        startTime: Date.now(),
      },
    )
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1, pending: true })
    return store
  }

  const render = () =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <ReceiveScreen />
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    vi.clearAllMocks()
    resetDetectionSettledForTests()
    accountNeedsInit.mockResolvedValue(false)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("derives nothing while the tag is unconfirmed, then resolves once it settles in place", async () => {
    const store = await seedPendingClaim()
    await render()

    expect(container.textContent).toContain("still being claimed")
    expect(depositAddress).not.toHaveBeenCalled()

    // Confirmation as detection applies it: the identity write, then the record close whose
    // listener is what re-renders this screen.
    await act(async () => {
      applyIdentityOutcome("confirmed")
      await store.close(ACCOUNT, "confirmed")
    })

    expect(container.textContent).not.toContain("still being claimed")
    expect(depositAddress).toHaveBeenCalledTimes(1)
  })

  it("stays shut after a boot that found no record to settle the pending identity", async () => {
    // Fail closed: a missing record is not evidence the name was won, and this screen is where
    // that difference costs a derivation and a broadcast.
    const store = await seedPendingClaim()
    await store.remove(ACCOUNT)
    expect(await runBootDetection({} as never)).toBe("idle")

    await render()
    expect(container.textContent).toContain("still being claimed")
    expect(depositAddress).not.toHaveBeenCalled()
  })
})
