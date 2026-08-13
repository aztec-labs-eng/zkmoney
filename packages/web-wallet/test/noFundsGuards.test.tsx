/**
 * The "no funds" guards: an unpaid deposit address never surfaces as a pending activity row, and
 * paylink / withdraw / contact-send for more than the balance can't be started (all fail-open while
 * the balance is still unknown — the balance loads after mount, and a false block is worse than a
 * late one).
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  ScreeningProvider,
  passThroughScreener,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import { isRequestLinkedSipaDeposit, isUnfundedSipaDeposit } from "../src/ui/screens/activityView"

const record = (patch: Partial<SIPADepositRecord>): SIPADepositRecord =>
  ({
    sipaAddress: "0xdead",
    recipientL2Address: "0xaa",
    messageSecret: "0x1",
    recipientHash: "0x2",
    recoveryAddress: "0x3",
    l1ChainId: 11155111,
    amount: "0",
    tokenSymbol: "BOLD",
    phase: "broadcast",
    startTime: 1,
    ...patch,
  } as SIPADepositRecord)

describe("isUnfundedSipaDeposit", () => {
  it("hides a broadcast address nobody paid", () => {
    expect(isUnfundedSipaDeposit(record({}))).toBe(true)
    expect(isUnfundedSipaDeposit(record({ phase: "resolved" }))).toBe(true)
  })

  it("shows anything with evidence funds arrived", () => {
    expect(isUnfundedSipaDeposit(record({ amount: "5" }))).toBe(false)
    expect(isUnfundedSipaDeposit(record({ phase: "sweeping" }))).toBe(false)
    expect(isUnfundedSipaDeposit(record({ phase: "claimed", amount: "5" }))).toBe(false)
    // A sweep landed but the claim keeps failing: the phase never advances, and hiding it would
    // hide real money sitting on L1.
    expect(isUnfundedSipaDeposit(record({ sweepTxHash: "0xfeed" as `0x${string}` }))).toBe(false)
    expect(isUnfundedSipaDeposit(record({ inboxIndex: "7" }))).toBe(false)
  })
})

describe("isRequestLinkedSipaDeposit", () => {
  it("hides a deposit whose address is on a stored request", () => {
    expect(
      isRequestLinkedSipaDeposit(record({ sipaAddress: "0xAbC" }), [{ sipaAddress: "0xabc" }]),
    ).toBe(true)
    expect(
      isRequestLinkedSipaDeposit(record({ sipaAddress: "0xdead" }), [{ sipaAddress: "0xabc" }]),
    ).toBe(false)
    expect(isRequestLinkedSipaDeposit(record({}), [])).toBe(false)
  })
})

const balance = { boldAsset: null as { balance: number } | null, boldBalance: "0.00" }
let assetsLoaded = true
let pendingDeposits = false

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ obsidionAccount: {} }),
  useAssetContext: () => ({ tokenService: {}, teeSigner: {} }),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
  useBalance: () => ({ ...balance, assetsLoaded }),
  ContactStorage: {
    get: () => ({
      getEntries: async () => [{ tag: "alice", name: "Alice", address: `0x${"11".repeat(32)}` }],
    }),
  },
}))
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({
  createSponsoredLink: vi.fn(),
  hasPendingDeposits: () => pendingDeposits,
}))
vi.mock("../src/features/withdraw/withdrawGateway", () => ({ submitSponsoredWithdrawal: vi.fn() }))
vi.mock("../src/features/contacts/contactPay", () => ({
  sendToContact: vi.fn(),
  requestFromContact: vi.fn(),
}))
vi.mock("../src/features/contacts/requestActions", () => ({ fulfillRequestById: vi.fn() }))
vi.mock("../src/features/contacts/registryResolution", () => ({ resolveTagForCommit: vi.fn() }))
vi.mock("../src/features/contacts/useInlineContactSearch", () => ({ addContact: vi.fn() }))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadOnboardedIdentity: () => ({ handle: "me" }),
}))
vi.mock("../src/features/deposit/l1Wallet", () => ({
  useL1Wallet: () => ({ account: null, connecting: false, connect: vi.fn() }),
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ l1ChainId: 11155111, l1RpcUrl: "http://localhost:8545" }),
}))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "x",
  lapTimer: () => () => 0,
  amountBucket: () => "under_50",
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
// The DS drags in liquid-glass optics jsdom can't render; this test is about the CTA gate.
vi.mock("@obsidion/web-ds", () => ({
  AmountChipRow: () => null,
  GradientToggle: () => null,
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ConfirmationSheetDetailRow: () => null,
  DoubleCheckIcon: () => null,
  GlassRowCard: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Icon: () => null,
  PrimaryGradientButton: ({ title, isDisabled }: { title: string; isDisabled?: boolean }) => (
    <button disabled={isDisabled}>{title}</button>
  ),
  ScreenNavBar: () => null,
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

const { NewLinkScreen } = await import("../src/features/paylink/NewLinkScreen")
const { WithdrawScreen } = await import("../src/features/withdraw/WithdrawScreen")
const { ContactPayScreen } = await import("../src/features/contacts/ContactPayScreen")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

/** React's value tracker swallows a plain `input.value = x`; go through the native setter. */
function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

function mountHarness(ui: React.ReactElement) {
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  return { container, root, ui }
}

describe.each([
  {
    name: "NewLinkScreen",
    render: () => (
      <MemoryRouter>
        <NewLinkScreen />
      </MemoryRouter>
    ),
    // Paylink has a single amount field.
    amountInput: (c: HTMLDivElement) => c.querySelector("input") as HTMLInputElement,
    cta: (c: HTMLDivElement) => c.querySelector("button") as HTMLButtonElement,
    prep: async (_c: HTMLDivElement) => {},
  },
  {
    name: "WithdrawScreen",
    render: () => (
      <MemoryRouter>
        <ScreeningProvider screener={passThroughScreener}>
          <WithdrawScreen />
        </ScreeningProvider>
      </MemoryRouter>
    ),
    // Recipient first, amount second.
    amountInput: (c: HTMLDivElement) => c.querySelectorAll("input")[1] as HTMLInputElement,
    cta: (c: HTMLDivElement) =>
      Array.from(c.querySelectorAll("button")).find((b) => b.textContent === "Continue")!,
    prep: async (c: HTMLDivElement) => {
      await act(async () => {
        typeInto(
          c.querySelectorAll("input")[0] as HTMLInputElement,
          "0x1111111111111111111111111111111111111111",
        )
      })
      // Continue also gates on recipient screening; let the debounced pass-through verdict land.
      await act(async () => {
        await new Promise((r) => setTimeout(r, 350))
      })
    },
  },
  {
    name: "ContactPayScreen (send)",
    render: () => (
      <MemoryRouter initialEntries={["/contacts/alice/send"]}>
        <Routes>
          <Route path="/contacts/:idOrTag/send" element={<ContactPayScreen mode="send" />} />
        </Routes>
      </MemoryRouter>
    ),
    amountInput: (c: HTMLDivElement) => c.querySelector("input") as HTMLInputElement,
    cta: (c: HTMLDivElement) => c.querySelector("button") as HTMLButtonElement,
    // ContactStorage.getEntries resolves on the next microtask before the amount field mounts.
    prep: async (c: HTMLDivElement) => {
      await act(async () => {
        await Promise.resolve()
      })
      expect(c.querySelector("input")).toBeTruthy()
    },
  },
])("$name — overspend gate", ({ render, amountInput, cta, prep }) => {
  let container: HTMLDivElement
  let root: Root

  const type = (value: string) =>
    act(async () => {
      typeInto(amountInput(container), value)
    })

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    assetsLoaded = true
    pendingDeposits = false
    balance.boldAsset = null
    balance.boldBalance = "0.00"
    ;({ container, root } = mountHarness(render()))
    await act(async () => {
      root.render(render())
    })
    await prep(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("blocks an empty account — the balance is known to be $0", async () => {
    await type("5")
    expect(cta(container).disabled).toBe(true)
    expect(container.textContent).toContain("Not enough funds")
  })

  it("blocks more than the balance, allows up to it", async () => {
    balance.boldAsset = { balance: 10 }
    balance.boldBalance = "10.00"
    await type("25")
    expect(cta(container).disabled).toBe(true)
    await type("10")
    expect(cta(container).disabled).toBe(false)
    expect(container.textContent).not.toContain("Not enough funds")
  })

  it("stays open while the balance is still loading", async () => {
    assetsLoaded = false
    await type("25")
    expect(cta(container).disabled).toBe(false)
  })
})

/**
 * Parked funding deposits are spendable without ever reaching `assets` — create redeems them and
 * the escrow claims them in the same tx. This is how the sandbox e2e funds, so a gate that reads
 * only the displayed balance blocks a create that would have succeeded.
 */
describe("NewLinkScreen — parked deposits", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    assetsLoaded = true
    pendingDeposits = true
    balance.boldAsset = null
    balance.boldBalance = "0.00"
    ;({ container, root } = mountHarness(<div />))
    await act(async () => {
      root.render(
        <MemoryRouter>
          <NewLinkScreen />
        </MemoryRouter>,
      )
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("stays open at a zero displayed balance", async () => {
    await act(async () => {
      typeInto(container.querySelector("input") as HTMLInputElement, "5")
    })
    expect((container.querySelector("button") as HTMLButtonElement).disabled).toBe(false)
    expect(container.textContent).not.toContain("Not enough funds")
  })
})
