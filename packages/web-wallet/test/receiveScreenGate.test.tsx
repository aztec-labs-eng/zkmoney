import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest"
import {
  PendingRegistrationStore,
  ScreeningProvider,
  passThroughScreener,
} from "@obsidion/front-core"
import type { Hex } from "viem"

const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex

const depositAddress = vi.fn(async () => ({ address: "0xdeadbeef", name: "alice.oxide.eth" }))
const deposit = vi.fn()
/** Raw `balanceOf` result the hook's publicClient mock returns (10 BOLD at 6 decimals). */
const balanceOf = vi.fn(async () => 10_000_000n)

// Stable identities so `resolveAddress` keeps one identity across renders.
const aztec = { obsidionWallet: {} }
const contracts = { contractService: {} }
const l1 = {
  account: null as string | null,
  accounts: [] as string[],
  connecting: false,
  wrongChain: false,
  kind: "injected" as "injected" | "walletconnect",
  wcUri: null as string | null,
  connect: vi.fn(),
  connectMobile: vi.fn(),
  cancelMobile: vi.fn(),
  disconnectMobile: vi.fn(),
  switchNetwork: vi.fn(),
  switchAccount: vi.fn(),
  selectAccount: vi.fn(),
}

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => aztec,
  useContractServiceContext: () => contracts,
}))
let network = "testnet"
let wcProjectId: string | undefined
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({
    network,
    l1ChainId: 11155111,
    l1RpcUrl: "http://127.0.0.1:8545",
    l1Chain: { name: "Sepolia" },
    walletConnectProjectId: wcProjectId,
  }),
}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: async () => ({ token: "0x00000000000000000000000000000000000000bb" }),
  requireTupleField: (tuple: { token: string }, field: "token") => tuple[field],
}))
vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>()
  return {
    ...actual,
    createPublicClient: () => ({
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === "balanceOf") return balanceOf()
        if (functionName === "decimals") return 6
        if (functionName === "symbol") return "BOLD"
        throw new Error(`unexpected ${functionName}`)
      },
    }),
  }
})
// One instance, like the real singleton — the screen keys effects off the gateway identity.
const gateway = { depositAddress, deposit }
vi.mock("../src/features/deposit/sipaGateway", () => ({ getSipaDepositGateway: () => gateway }))
vi.mock("../src/features/deposit/l1Wallet", () => ({ useL1Wallet: () => l1 }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
// The DS drags in liquid-glass optics jsdom can't render; this test is about which surface shows.
vi.mock("@obsidion/web-ds", () => ({
  AmountChipRow: () => null,
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DoubleCheckIcon: () => null,
  GlassRowCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Icon: () => null,
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button onClick={onClick} disabled={isDisabled}>
      {title}
    </button>
  ),
  ScreenNavBar: () => null,
  Spinner: () => null,
  TextField: ({
    error,
    onChange,
    value,
  }: {
    error?: string
    onChange: (v: string) => void
    value?: string
  }) => (
    <>
      <input value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
      {error && <span>{error}</span>}
    </>
  ),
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
 * The deposit gates are effectful, not cosmetic: no address may be derived or published while the
 * tag is unconfirmed, and even a settled one derives nothing until the user hits the primary CTA —
 * every derivation costs a proof and a sponsored-broadcast slot.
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
          <ScreeningProvider screener={passThroughScreener}>
            <ReceiveScreen />
          </ScreeningProvider>
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    vi.clearAllMocks()
    resetDetectionSettledForTests()
    l1.account = null
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("derives nothing while the tag is unconfirmed, then only on the explicit generate click", async () => {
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

    // Settling opens the form but derives nothing — generation waits for the primary CTA click.
    expect(container.textContent).toContain("Deposit from Ethereum")
    expect(container.textContent).not.toContain("still being claimed")
    expect(depositAddress).not.toHaveBeenCalled()

    const generate = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Generate deposit address",
    )
    expect(generate).toBeDefined()
    expect([...container.querySelectorAll("button")].some((b) => b.textContent === "Deposit")).toBe(
      false,
    )
    await act(async () => generate!.click())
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

/**
 * The overspend gate. Balance is fetched on connect and used as the amount ceiling while typing —
 * Deposit stays disabled (with an inline error) when the field exceeds it.
 */
describe("ReceiveScreen — overspend gate", () => {
  let container: HTMLDivElement
  let root: Root

  const cta = (title: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === title)

  /** React's value tracker swallows a plain `input.value = x`; go through the native setter. */
  const type = (value: string) =>
    act(async () => {
      const input = container.querySelector("input") as HTMLInputElement
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })

  /** Up to a live Deposit CTA — it only exists once an address is generated, and it also waits on
   *  the debounced sender screening. */
  const mount = async () => {
    root = createRoot(container)
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ScreeningProvider screener={passThroughScreener}>
            <ReceiveScreen />
          </ScreeningProvider>
        </MemoryRouter>,
      )
    })
    await act(async () => cta("Generate deposit address")!.click())
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350))
    })
    expect(cta("Deposit")).toBeDefined()
  }

  /** Re-enter the screen under different config — the balance is read once per mount. */
  const remount = async (prep: () => void) => {
    await act(async () => root.unmount())
    prep()
    await mount()
  }

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    vi.clearAllMocks()
    resetDetectionSettledForTests()
    ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
    localStorage.clear()
    network = "testnet"
    l1.account = ACCOUNT
    l1.accounts = [ACCOUNT]
    // 10 BOLD at 6 decimals.
    balanceOf.mockResolvedValue(10_000_000n)
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })

    container = document.createElement("div")
    document.body.appendChild(container)
    await mount()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("blocks more than the wallet holds, allows up to it", async () => {
    await type("25")
    expect(cta("Deposit")!.disabled).toBe(true)
    expect(container.textContent).toContain("Not enough funds — your wallet holds 10 BOLD")

    await type("10")
    expect(cta("Deposit")!.disabled).toBe(false)
    expect(container.textContent).not.toContain("Not enough funds")
  })

  it("stays open when the balance never arrives", async () => {
    await remount(() => balanceOf.mockRejectedValue(new Error("rpc down")))
    await type("25")
    expect(cta("Deposit")!.disabled).toBe(false)
  })

  it("stays open on the sandbox, where the mint tops the wallet up first", async () => {
    // Sandbox defaults the mint checkbox on, and `deposit()` mints the amount before transferring.
    await remount(() => {
      network = "sandbox"
      balanceOf.mockResolvedValue(0n)
    })
    await type("25")
    expect(cta("Deposit")!.disabled).toBe(false)
  })
})

/**
 * The mobile-connect (WalletConnect) entry point: offered whenever a project id is configured
 * (including sandbox, so the WC path can be exercised locally — a phone still needs a reachable
 * `VITE_L1_RPC_URL` to actually pay anvil).
 */
describe("ReceiveScreen — mobile connect button", () => {
  let container: HTMLDivElement
  let root: Root

  const btn = (title: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === title)

  const action = (title: string) =>
    [...container.querySelectorAll('[role="button"], button')].find((b) => b.textContent === title)

  const render = () =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <ScreeningProvider screener={passThroughScreener}>
            <ReceiveScreen />
          </ScreeningProvider>
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    vi.clearAllMocks()
    resetDetectionSettledForTests()
    ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
    localStorage.clear()
    network = "testnet"
    wcProjectId = undefined
    l1.account = null
    l1.accounts = []
    l1.kind = "injected"
    l1.wcUri = null
    saveWalletIdentity({ handle: "alice", address: L2_ADDRESS, claimedAt: 1 })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("is hidden without a project id", async () => {
    await render()
    expect(btn("Connect wallet")).toBeDefined()
    expect(btn("Connect mobile wallet")).toBeUndefined()
  })

  it("shows on the sandbox when configured", async () => {
    network = "sandbox"
    wcProjectId = "pid"
    await render()
    expect(btn("Connect mobile wallet")).toBeDefined()
  })

  it("shows on testnet when configured and starts the mobile connect on click", async () => {
    wcProjectId = "pid"
    await render()
    const b = btn("Connect mobile wallet")
    expect(b).toBeDefined()
    await act(async () => b!.click())
    expect(l1.connectMobile).toHaveBeenCalledTimes(1)
  })

  it("stays available when an injected browser wallet is already connected", async () => {
    wcProjectId = "pid"
    l1.account = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    l1.accounts = [l1.account]
    l1.kind = "injected"
    await render()
    const b = action("Use phone")
    expect(b).toBeDefined()
    await act(async () => (b as HTMLElement).click())
    expect(l1.connectMobile).toHaveBeenCalledTimes(1)
  })
})
