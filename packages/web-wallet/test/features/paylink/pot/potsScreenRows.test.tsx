/** The Groups page: where each row reopens, the live pot totals that make two escrows
 *  tellable apart, and the balance line a group shows instead — a group holds no money, so its row
 *  says where the viewer stands in it. A row that cannot be read keeps what the record stored. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { SplitLinkStatus } from "@obsidion/core/types"
import { accountLocalStorage } from "../../../../src/platform/storage/accountLocalStorage"

const DECIMALS = 6
const usd = (n: number) => BigInt(Math.round(n * 10 ** DECIMALS))
const navigate = vi.fn()
const records: { rows: unknown[] } = { rows: [] }
const requests: { rows: unknown[] } = { rows: [] }
const splitStatus = vi.fn()
const ledgers: { byGroup: Record<string, unknown> } = { byGroup: {} }
const groupPots: { byGroup: Record<string, string[]> } = { byGroup: {} }
const goals: Record<string, bigint> = {}

const record = (fragment: string, flavor: string, detail: string) => ({
  fragment,
  flavor,
  role: "opened",
  detail,
  createdAt: 1,
})

const pot = (over: Partial<SplitLinkStatus> = {}): SplitLinkStatus => ({
  memberCount: 4,
  mode: "multisig",
  threshold: 2,
  expiresAt: 9_999_999_999n,
  tokenAddress: "0xtoken",
  arrivalPortal: "0x0000000000000000000000000000000000000000",
  ended: null,
  settled: false,
  slots: [],
  approvedActions: 0,
  potTotal: usd(120),
  held: 0n,
  contributions: [{ memberIndex: 0, amount: usd(120) }],
  pendingPayouts: [],
  ...over,
})

const emptyLedger = { expenses: [], voided: [], voids: [], rounds: [], settled: [], malformed: 0 }

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("@obsidion/core/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/core/constants")>()),
  tokenDecimalsForNetwork: () => DECIMALS,
}))
vi.mock("../../../../src/platform/session", () => ({
  session: () => ({ requests: { all: async () => requests.rows, view: { subscribe: () => () => {} } } }),
}))
vi.mock("@obsidion/front-core", async () => {
  const actual = await vi.importActual<typeof import("@obsidion/front-core")>(
    "@obsidion/front-core",
  )
  return {
    ...actual,
    GroupLedgerStore: {
      get: () => ({
        list: async (groupId: string) => ledgers.byGroup[groupId] ?? emptyLedger,
        subscribe: () => () => {},
      }),
    },
    // The real arithmetic is front-core's; the rows only have to read it back.
    groupNets: (expenses: { payerTag: string; amount: bigint }[], roster: string[]) =>
      roster.map((tag) => {
        const paid = expenses
          .filter((e) => e.payerTag === tag)
          .reduce((sum, e) => sum + e.amount, 0n)
        const owed =
          expenses.reduce((sum, e) => sum + e.amount, 0n) / BigInt(Math.max(roster.length, 1))
        return { tag, paid, owed, settled: 0n, net: paid - owed }
      }),
    potKindOf: (v: { potKind?: string } | null) => (v?.potKind === "group" ? "group" : "pot"),
    sanitizePotName: (v: unknown) =>
      typeof v === "string" && v.trim() !== "" ? v.trim() : undefined,
    money: actual.money,
    potBalance: actual.potBalance,
    parsePotInviteRequestId: actual.parsePotInviteRequestId,
    parsePotLinkRequestId: actual.parsePotLinkRequestId,
    potInviteRequestId: actual.potInviteRequestId,
    potLinkRequestId: actual.potLinkRequestId,
  }
})
vi.mock("../../../../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("../../../../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "me" }),
}))
vi.mock("../../../../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../../../../src/features/paylink/linkRecords", () => ({
  listLinkRecords: () => records.rows,
  forgetLink: vi.fn(),
}))
const paylinkDeps = {}
vi.mock("../../../../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => paylinkDeps }))
vi.mock("../../../../src/features/paylink/splitLink", () => ({
  splitLinkStatus: async (...args: unknown[]) => ({
    params: {},
    ...(await splitStatus(...(args as []))),
  }),
  decodeSplitFragment: (fragment: string) => ({ potGoal: goals[fragment] }),
}))
vi.mock("../../../../src/ui/hooks", () => ({ useBack: () => () => {} }))
vi.mock("../../../../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({ records: () => [] }),
}))
// Group pots have their own suite.
vi.mock("../../../../src/features/group/groupPot", () => ({
  useGroupPots: () => new Map(),
  useGroupPotFragments: (ids: string[]) =>
    new Set(ids.flatMap((id) => groupPots.byGroup[id] ?? [])),
  GroupPotStrip: () => null,
  ProgressBar: () => null,
}))
vi.mock("../../../../src/features/paylink/liveRefresh", () => ({
  createLiveRefresher: (deps: { refresh: () => Promise<void> }) => ({
    start: () => {},
    stop: () => {},
    trigger: () => void deps.refresh(),
  }),
}))
vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children, className }: { children?: React.ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  GradientInitialAvatar: () => null,
  ScreenNavBar: ({ title }: { title: string }) => <h1>{title}</h1>,
  GlassCircleButton: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  IconCircle: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
}))

const { PotsScreen } = await import("../../../../src/ui/screens/PotsScreen")
const { resetLinkTotalsForTests } = await import("../../../../src/features/paylink/linkTotals")
const { forgetGroup, rememberGroup } = await import("../../../../src/features/group/groupStore")
const { groupManifestUrl } = await import("../../../../src/features/group/groupManifest")

const GROUP_ID = "1700000000-ab12cd"

describe("PotsScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <PotsScreen />
        </MemoryRouter>,
      )
    })
  }

  const openRow = async (title: string) => {
    const row = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(title),
    )!
    await act(async () => row.click())
  }

  const seedGroup = (name?: string) =>
    rememberGroup(accountLocalStorage, {
      groupId: GROUP_ID,
      ...(name ? { name } : {}),
      members: [{ tag: "me" }, { tag: "alice" }],
      role: "joined",
    })

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    navigate.mockClear()
    resetLinkTotalsForTests()
    localStorage.clear()
    splitStatus.mockResolvedValue({ status: pot() })
    records.rows = []
    requests.rows = []
    ledgers.byGroup = {}
    groupPots.byGroup = {}
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("reopens each row on its own surface", async () => {
    seedGroup("Ski trip")
    records.rows = [record("p1", "split", "4 members"), record("d1", "direct", "$12.50")]
    await render()
    await openRow("Ski trip")
    expect(navigate).toHaveBeenCalledWith(`/groups#${GROUP_ID}`)
    await openRow("$120.00")
    expect(navigate).toHaveBeenCalledWith("/pots/pot#p1")
    await openRow("Payment link ·")
    expect(navigate).toHaveBeenCalledWith("/link#d1")
  })

  it("shows a pot's live total next to its member count", async () => {
    records.rows = [record("p1", "split", "4 members")]
    await render()
    expect(container.textContent).toContain("Pot4 members$120.00")
  })

  it("says when a pot has reached its goal", async () => {
    goals.p1 = usd(120)
    records.rows = [{ ...record("p1", "split", "4 members"), name: "Gift" }]
    await render()
    expect(container.textContent).toContain("GiftGoal reached · ready to pay out$120.00")
    delete goals.p1
  })

  it("keeps the stored detail when a pot cannot be read", async () => {
    splitStatus.mockRejectedValue(new Error("node down"))
    records.rows = [record("p1", "split", "4 members")]
    await render()
    expect(container.textContent).toContain("Pot4 members")
    expect(container.textContent).not.toContain("$")
  })

  it("does not claim $0.00 for a pot this device has not synced", async () => {
    splitStatus.mockResolvedValue({
      status: pot({ potTotal: 0n, contributions: [], pendingPayouts: [] }),
    })
    records.rows = [record("p1", "split", "4 members")]
    await render()
    expect(container.textContent).toContain("Pot4 members")
    expect(container.textContent).not.toContain("$0")
  })

  it("lists groups in their own section, apart from pots", async () => {
    seedGroup("Ski trip")
    records.rows = [record("p1", "split", "4 members")]
    await render()
    const sections = [...container.querySelectorAll(".ww-contacts__section")].map(
      (el) => el.textContent ?? "",
    )
    expect(sections[0]).toMatch(/^Groups.*Ski trip/)
    expect(sections[1]).toMatch(/^Pots.*Pot4 members/)
  })

  it("leaves a pot started in a group to the group's row", async () => {
    seedGroup("Ski trip")
    groupPots.byGroup[GROUP_ID] = ["p1"]
    records.rows = [
      { ...record("p1", "split", "4 members"), name: "Flights" },
      { ...record("p2", "split", "4 members"), name: "Gift" },
    ]
    await render()
    const pots = [...container.querySelectorAll(".ww-contacts__section")]
      .map((el) => el.textContent ?? "")
      .find((t) => t.startsWith("Pots"))!
    expect(pots).toContain("Gift")
    expect(pots).not.toContain("Flights")
  })

  it("calls an empty group settled and counts its members, never a total", async () => {
    seedGroup("Ski trip")
    await render()
    expect(container.textContent).toContain("Ski trip")
    expect(container.textContent).toContain("2 members")
    expect(container.textContent).toContain("Settled")
    expect(container.textContent).not.toContain("$")
  })

  it("leads a group row with the viewer's own balance", async () => {
    seedGroup("Ski trip")
    ledgers.byGroup[GROUP_ID] = {
      ...emptyLedger,
      expenses: [{ id: "e1", payerTag: "alice", amount: usd(60) }],
    }
    await render()
    expect(container.textContent).toContain("You owe $30")
    expect(container.textContent).toContain("2 members · 1 cost")
  })

  it("names an unnamed group rather than leaving the row blank", async () => {
    seedGroup()
    await render()
    expect(container.querySelector(".ww-links__title")?.textContent).toBe("Group")
  })

  it("shows an unanswered group invite as the invite, not as a group", async () => {
    seedGroup("Ski trip")
    requests.rows = [
      {
        id: `pot-invite-${GROUP_ID}-me`,
        contactTag: "alice",
        direction: "incoming",
        status: "pending",
        createdAt: 5,
        invite: "split-pot",
        potKind: "group",
        potName: "Ski trip",
      },
    ]
    await render()
    expect(container.textContent).toContain("Ski trip · Invited")
    expect(container.textContent).toContain("@alice added you to a group")
    expect(container.querySelectorAll(".ww-links__row")).toHaveLength(1)
  })

  it("replaces the invite with the group itself once it is joined", async () => {
    seedGroup("Ski trip")
    requests.rows = [
      {
        id: `pot-invite-${GROUP_ID}-me`,
        contactTag: "alice",
        direction: "incoming",
        status: "accepted",
        createdAt: 5,
        invite: "split-pot",
        potKind: "group",
        potName: "Ski trip",
      },
    ]
    await render()
    expect(container.textContent).toContain("Ski trip")
    expect(container.textContent).not.toContain("Invited")
    expect(container.querySelectorAll(".ww-links__row")).toHaveLength(1)
  })

  it("keeps a group this device left off the list, and its pot on its own row", async () => {
    seedGroup("Ski trip")
    forgetGroup(accountLocalStorage, GROUP_ID)
    groupPots.byGroup[GROUP_ID] = ["p1"]
    records.rows = [{ ...record("p1", "split", "4 members"), name: "Flights" }]
    requests.rows = [
      {
        id: `pot-invite-${GROUP_ID}-me`,
        contactTag: "alice",
        direction: "incoming",
        status: "accepted",
        createdAt: 5,
        invite: "split-pot",
        potKind: "group",
        potName: "Ski trip",
        link: groupManifestUrl("https://wallet.test", {
          groupId: GROUP_ID,
          name: "Ski trip",
          members: [{ tag: "alice" }, { tag: "me" }],
        }),
      },
    ]
    await render()
    expect(container.textContent).not.toContain("Ski trip")
    const sections = [...container.querySelectorAll(".ww-contacts__section")].map(
      (el) => el.textContent ?? "",
    )
    expect(sections).toHaveLength(1)
    expect(sections[0]).toMatch(/^Pots.*Flights/)
  })

  it("shows a pot invited but not yet created, with this member's own state", async () => {
    requests.rows = [
      {
        id: "pot-invite-1700000000-ab12ce-me",
        contactTag: "alice",
        direction: "incoming",
        status: "pending",
        createdAt: 5,
        invite: "split-pot",
        potName: "Poker night",
      },
    ]
    await render()
    expect(container.textContent).toContain("Poker night · Invited")
    expect(container.textContent).toContain("@alice invited you. Starts when they create it")
  })

  it("replaces the pending row with the pot itself, never both", async () => {
    requests.rows = [
      {
        id: "pot-invite-1700000000-ab12ce-me",
        contactTag: "alice",
        direction: "incoming",
        status: "accepted",
        createdAt: 5,
        invite: "split-pot",
        potName: "Poker night",
      },
      {
        id: "pot-link-1700000000-ab12ce",
        contactTag: "alice",
        direction: "incoming",
        status: "pending",
        createdAt: 9,
        link: "https://w/link#p1",
        potName: "Poker night",
      },
    ]
    await render()
    expect(container.textContent).not.toContain("Invited")
    expect(container.textContent).not.toContain("Starts when")
    expect(container.textContent).toContain("Poker night4 members$120.00")
    expect(container.querySelectorAll(".ww-links__row")).toHaveLength(1)
  })

  it("does not double a delivered pot this browser has also opened", async () => {
    records.rows = [{ ...record("p1", "split", "4 members"), name: "Poker night" }]
    requests.rows = [
      {
        id: "pot-link-1700000000-ab12ce",
        contactTag: "alice",
        direction: "incoming",
        status: "pending",
        createdAt: 9,
        link: "https://w/link#p1",
        potName: "Poker night",
      },
    ]
    await render()
    expect(container.querySelectorAll(".ww-links__row")).toHaveLength(1)
  })

  it("keeps a pot taken off the list off it, even as chat delivers it again", async () => {
    records.rows = [{ ...record("p1", "split", "4 members"), name: "Poker night", hidden: true }]
    requests.rows = [
      {
        id: "pot-link-1700000000-ab12ce",
        contactTag: "alice",
        direction: "incoming",
        status: "pending",
        createdAt: 9,
        link: "https://w/link#p1",
        potName: "Poker night",
      },
    ]
    await render()
    expect(container.textContent).not.toContain("Poker night")
    expect(container.querySelectorAll(".ww-links__row")).toHaveLength(0)
  })

  it("offers a group and a pot to start", async () => {
    await render()
    const titles = [...container.querySelectorAll("button")].map((b) => b.textContent)
    expect(titles).toEqual(expect.arrayContaining(["New pot", "New group"]))
  })
})

describe("groupInitials", () => {
  it("takes the first two words that start with a letter, else two letters", async () => {
    const { groupInitials } = await import("../../../../src/features/group/GroupListRows")
    expect(["Lisbon trip", "Sam's 30th gift", "Flat 4B", "x"].map(groupInitials)).toEqual([
      "LT",
      "SG",
      "FL",
      "X",
    ])
  })
})
