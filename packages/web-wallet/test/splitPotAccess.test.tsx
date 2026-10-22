/** Shared-pot access gates: a locked wallet routes through /enter with a `next` back to the pot,
 *  and a non-member gets a closed door — no pot data, no invite framing, no signup offer. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const FRAGMENT = "splitfrag"
const navigate = vi.fn()
const depsState: { deps?: unknown } = {}
const memberIndex = vi.fn(() => -1)
const pot = vi.hoisted(() => ({ open: false }))

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  sanitizePotName: (v: unknown) =>
    typeof v === "string" && v.trim() !== "" ? v.trim() : undefined,
  parseEscrowAmount: vi.fn(),
  PotSignatureStore: { get: () => ({ subscribe: () => () => {} }) },
  PotStatusStore: { get: () => ({ put: async () => {} }) },
  potStatusSnapshot: () => ({}),
  useContactsDirectory: () => ({ contacts: [] }),
  useBalance: () => ({ walletAsset: undefined, walletBalance: "0.00", assetsLoaded: true }),
}))
vi.mock("../src/features/savings/savingsGateway", () => ({
  useLiveSavingsApy: () => ({ settled: false }),
}))
vi.mock("../src/features/paylink/PotChipInView", () => ({
  PotChipInView: ({ deps, onSignIn }: { deps?: unknown; onSignIn: () => void }) => (
    <button onClick={onSignIn}>{deps ? "chip in with wallet" : "chip in signed out"}</button>
  ),
}))
vi.mock("../src/features/paylink/potSavingsSync", () => ({
  potSaves: () => pot.open,
  potVersionGate: async () => null,
  usePotPendingArrivals: () => [],
}))
vi.mock("../src/features/savings/savingsMoveStore", () => ({
  getSavingsMoveStore: () => ({
    load: async () => {},
    list: () => [],
    onListChanged: () => () => {},
  }),
}))
vi.mock("../src/features/paylink/potRoster", () => ({
  paylinkEscrowAddress: async () => ({ toString: () => "0xpot" }),
}))
vi.mock("../src/features/paylink/liveRefresh", () => ({
  createLiveRefresher: (deps: { refresh: () => Promise<void> }) => ({
    start: () => {},
    stop: () => {},
    trigger: () => void deps.refresh(),
  }),
}))
vi.mock("@obsidion/core/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/core/constants")>()),
  tokenDecimalsForNetwork: () => 6,
}))
vi.mock("../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({
    potDepositAddress: async () => ({
      address: "0x" + "ab".repeat(20),
      published: new Promise(() => {}),
    }),
    records: () => [],
    subscribe: () => () => {},
  }),
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/ui/hooks", () => ({
  useBack: () => () => {},
  useCopy: () => ({ copied: false, copy: async () => true }),
}))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => depsState.deps,
}))
vi.mock("../src/features/paylink/splitLink", () => ({
  decodeSplitFragment: () => ({
    members: [{ toString: () => "0xa" }, { toString: () => "0xb" }],
    ...(pot.open && { potOpen: true }),
  }),
  splitMemberIndex: (...args: unknown[]) => memberIndex(...(args as [])),
  splitLinkStatus: vi.fn(async () => ({ status: {} })),
  knownSplitSignatures: vi.fn(async () => ({ potAddress: "0xpot", rows: [] })),
  executedPotProposals: async () => new Set(),
  potJoinedSlots: async () => [],
  potJoinStore: () => ({ subscribe: () => () => {} }),
  ownPotKeyMatches: async () => true,
  potHasCreditsToPush: () => false,
  potGoalCheck: () => undefined,
  potRaised: () => undefined,
  pushPotCredits: vi.fn(),
  runPotProposal: vi.fn(),
  signPotProposals: vi.fn(),
  syncPotJoin: async () => {},
  fundSplitLinkWeb: vi.fn(),
  nudgePotProposal: vi.fn(),
  WRONG_POT_KEY: "This pot has the wrong key for you.",
}))
vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  DoubleCheckIcon: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  ScreenNavBar: () => null,
  TextField: () => null,
  SettingsRow: () => null,
  RowChevron: () => null,
  ComingSoonPill: () => null,
  GradientToggle: () => null,
  AmountChipRow: () => null,
}))

const { SplitLinkScreen, SplitPotScreen } = await import("../src/features/paylink/SplitLinkScreen")

describe("SplitLinkScreen access gates", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/link#${FRAGMENT}`]}>
          <SplitLinkScreen fragment={FRAGMENT} />
        </MemoryRouter>,
      )
    })
  }

  /** The in-app host (/pots/pot#fragment) reads the fragment from the location itself. */
  const renderInApp = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/pots/pot#${FRAGMENT}`]}>
          <SplitPotScreen />
        </MemoryRouter>,
      )
    })
  }

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    navigate.mockClear()
    memberIndex.mockReturnValue(-1)
    delete depsState.deps
    pot.open = false
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("routes a locked wallet through /enter and back to the pot", async () => {
    await render()
    expect(container.textContent).toContain("Open your wallet to see this pot")
    const cta = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Open wallet",
    )!
    await act(async () => cta.click())
    expect(navigate).toHaveBeenCalledWith("/enter", { state: { next: `/link#${FRAGMENT}` } })
  })

  it("shows a non-member a closed door with no pot data", async () => {
    depsState.deps = { account: { getAddress: () => ({ toString: () => "0xoutsider" }) } }
    memberIndex.mockReturnValue(-1)
    await render()
    expect(container.textContent).toContain("This pot isn't shared with your wallet")
    expect(container.textContent).not.toContain("Add to the pot")
    expect(container.textContent).not.toContain("Propose")
    expect(container.textContent).not.toContain("watch")
  })

  it("shows a pot open to its link to anyone, and signs a visitor in to chip in", async () => {
    pot.open = true
    await render()
    expect(container.textContent).not.toContain("Open your wallet")
    const cta = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "chip in signed out",
    )!
    await act(async () => cta.click())
    expect(navigate).toHaveBeenCalledWith("/enter", { state: { next: `/link#${FRAGMENT}` } })

    depsState.deps = { account: { getAddress: () => ({ toString: () => "0xoutsider" }) } }
    await render()
    // A signed-in outsider chips in from a sheet over Home.
    expect(sessionStorage.getItem("obsidion.pending-pot")).toBe(FRAGMENT)
    expect(navigate).toHaveBeenLastCalledWith("/", { replace: true })
    expect(container.textContent).not.toContain("This pot isn't shared with your wallet")
    expect(container.textContent).not.toContain("Propose")
  })

  it("in-app host waits for deps instead of offering /enter (already behind the unlock gate)", async () => {
    await renderInApp()
    expect(container.textContent).toContain("Loading…")
    expect(container.textContent).not.toContain("Open wallet")
    expect(navigate).not.toHaveBeenCalled()
  })

  it("in-app host gives a non-member the same closed door", async () => {
    depsState.deps = { account: { getAddress: () => ({ toString: () => "0xoutsider" }) } }
    memberIndex.mockReturnValue(-1)
    await renderInApp()
    expect(container.textContent).toContain("This pot isn't shared with your wallet")
    expect(container.textContent).not.toContain("Add to the pot")
    expect(container.textContent).not.toContain("Propose")
  })
})
