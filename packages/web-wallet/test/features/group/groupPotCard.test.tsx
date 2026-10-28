/** The pot a group started, as the group home shows it: the way to start one, the card, and what
 *  happened in it for the group's feed. A pot that saves shows its DAI value, with every add counted
 *  as soon as it is seen. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { newPotProposal, potProposalToWire } from "@obsidion/sdk"
import type { PotSignatureRow } from "@obsidion/front-core"

const M = (n: number) => AztecAddress.fromStringUnsafe("0x" + n.toString(16).padStart(64, "0"))
const MEMBERS = [M(1), M(2), M(3)]

const s = vi.hoisted(() => ({
  pots: [] as { potFragment: string; by: string; startedAt: number }[],
  rows: [] as unknown[],
  held: "0",
  slots: undefined as string[] | undefined,
  seenAt: 0,
  ended: null as string | null,
  arriving: 0n,
  parked: true,
}))
const navigate = vi.hoisted(() => vi.fn())

const params: Record<string, unknown> = {
  members: MEMBERS,
  memberTags: ["me", "maya", "ada"],
  name: "Flights",
  potMode: "multisig",
  potThreshold: 2,
}

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("../../../src/features/group/groupActions", () => ({
  ledgerStore: () => ({ listPots: async () => s.pots, subscribe: () => () => {} }),
}))
vi.mock("../../../src/features/paylink/splitLink", () => ({ decodeSplitFragment: () => params }))
// A share redeems for 1.25 DAI.
vi.mock("../../../src/features/paylink/potSavingsSync", () => ({
  potSharePrice: async () => ({ sharePrice: 125n * 10n ** 16n, apy: 0.045, readAt: Date.now() }),
  potValue: (shares: bigint, price?: bigint) =>
    price === undefined ? shares : (shares * price) / 10n ** 18n,
  potPendingArrivals: () =>
    s.arriving ? [{ memberIndex: 1, leafIndex: 1n, amount: s.arriving, parked: s.parked }] : [],
  potEarned: () => 3_200_000n,
}))
vi.mock("../../../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({ records: () => [] }),
}))
vi.mock("../../../src/features/paylink/potRoster", () => ({
  paylinkEscrowAddress: async () => ({ toString: () => "0xpot" }),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  PotSignatureStore: { get: () => ({ list: async () => s.rows, subscribe: () => () => {} }) },
  PotStatusStore: {
    get: () => ({
      get: async () => ({ held: s.held, slots: s.slots, seenAt: s.seenAt, ended: s.ended }),
      subscribe: () => () => {},
    }),
  },
}))
vi.mock("../../../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "me" }),
}))
vi.mock("../../../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("@obsidion/core/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/core/constants")>()),
  tokenDecimalsForNetwork: () => 6,
}))
vi.mock("../../../src/features/savings/savingsGateway", () => ({
  useLiveSavingsApy: () => ({ settled: true, apy: 0.045 }),
}))
vi.mock("@obsidion/web-ds", () => {
  type P = Record<string, unknown> & { children?: React.ReactNode }
  return {
    Card: ({ children }: P) => <div>{children}</div>,
    RowChevron: () => null,
    GradientInitialAvatar: () => null,
    Icon: () => null,
    PrimaryGradientButton: ({ title, onClick }: P) => (
      <button aria-label={title as string} onClick={onClick as () => void}>
        {title as string}
      </button>
    ),
    SettingsRow: ({ label, description, trailing, onClick }: P) => (
      <button aria-label={label as string} onClick={onClick as () => void}>
        {label as string}
        {description as React.ReactNode}
        {trailing as React.ReactNode}
      </button>
    ),
  }
})

const { GroupPotCard, useGroupPotList, useGroupPots } = await import(
  "../../../src/features/group/groupPot"
)
const { GROUP_POT_LOG_KEY } = await import("../../../src/features/group/groupPotEvents")
const { accountLocalStorage } = await import("../../../src/platform/storage/accountLocalStorage")
type GroupPotEvent = import("../../../src/features/group/groupPotEvents").GroupPotEvent

const group = {
  groupId: "1700000000-ab12cd",
  name: "Lisbon",
  members: [{ tag: "me" }, { tag: "maya" }, { tag: "ada" }],
  role: "created" as const,
  createdAt: 1,
}

let container: HTMLDivElement
let root: Root

let events: GroupPotEvent[] = []
let shown: { proposals: unknown[]; mine: bigint } | undefined

function Home() {
  const pot = useGroupPots([group.groupId]).get(group.groupId)
  shown = pot
  events = useGroupPotList(group.groupId).flatMap((p) => p.events)
  return <GroupPotCard groupId={group.groupId} pot={pot} />
}

async function render() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <Home />
      </MemoryRouter>,
    )
  })
  await act(async () => {})
}

/** Renders again from scratch, as a later visit would. */
async function revisit() {
  await act(async () => root.unmount())
  root = createRoot(container)
  await render()
}

const buttons = (label: string) =>
  [...container.querySelectorAll("button")].filter(
    (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  )
const button = (label: string) => buttons(label)[0]

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  s.pots = []
  s.rows = []
  s.held = "0"
  s.arriving = 0n
  s.slots = undefined
  s.seenAt = 0
  s.ended = null
  delete params.potArrivalPortal
  delete params.potGoal
  accountLocalStorage.removeItem(GROUP_POT_LOG_KEY)
  navigate.mockClear()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("group pot", () => {
  it("offers to start a pot in a group that has none, from one small button", async () => {
    await render()
    expect(container.textContent).toContain("No pot yet")
    expect(container.textContent).toContain("Pool money, then pay from it together")
    expect(buttons("Start a pot")).toHaveLength(1)
    await act(async () => button("Start a pot")!.click())
    expect(navigate).toHaveBeenCalledWith(`/groups/pot#${group.groupId}`)
  })

  it("offers a new pot in the same slot once the last one has ended", async () => {
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    s.ended = "closed"
    await render()
    expect(container.textContent).toContain("Flights pot has ended")
    expect(container.textContent).not.toContain("No pot yet")
    expect(button("Add to the pot")).toBeUndefined()
    await act(async () => button("Start a pot")!.click())
    expect(navigate).toHaveBeenCalledWith(`/groups/pot#${group.groupId}`)
  })

  it("shows the pot by name with what it holds, and opens it", async () => {
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    s.held = "120000000"
    await render()
    expect(container.textContent).toContain("Flights pot")
    expect(container.textContent).toContain("$120")
    expect(container.textContent).not.toContain("approve")
    await act(async () => button("Add to the pot")!.click())
    expect(navigate).toHaveBeenCalledWith("/pots/pot#frag", { state: { potScreen: "add" } })
    await act(async () => button("Flights pot")!.click())
    expect(navigate).toHaveBeenCalledWith("/pots/pot#frag", { state: {} })
  })

  it("knows how much of the pot is the viewer's own", async () => {
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    s.slots = ["25000000", "30000000", "0"]
    s.held = "55000000"
    await render()
    expect(shown?.mine).toBe(25_000_000n)
  })
})

describe("group pot events", () => {
  const kinds = () => events.map((e) => e.kind)

  it("starts with who started the pot and its goal", async () => {
    params.potGoal = 2_000_000_000n
    s.pots = [{ potFragment: "frag", by: "maya", startedAt: 5 }]
    await render()
    expect(events[0]).toMatchObject({ kind: "started", by: "maya", at: 5, goal: 2_000_000_000n })
  })

  it("times each add by the read that first saw it", async () => {
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    s.slots = ["0", "0", "0"]
    s.seenAt = 100
    await render()
    expect(kinds()).toEqual(["started"])
    s.slots = ["0", "0", "30000000"]
    s.seenAt = 200
    await revisit()
    s.seenAt = 300
    await revisit()
    expect(events.filter((e) => e.kind === "add")).toEqual([
      expect.objectContaining({ tag: "ada", amount: 30_000_000n, at: 200, name: "Flights" }),
    ])
  })

  it("dates an approved payment by the signature that met the rule, and drops it from the waiting list", async () => {
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    const pay = newPotProposal("pay", 3, { legs: [{ to: MEMBERS[2]!, amount: 5_000_000n }] })
    const row = (memberIndex: number, receivedAt: number): PotSignatureRow => ({
      proposalHash: "0xpay",
      proposal: potProposalToWire(pay),
      memberIndex,
      pubkey: "0xpub",
      signature: "0xsig",
      receivedAt,
    })
    s.rows = [row(1, 10), row(0, 20)]
    await render()
    expect(events.find((e) => e.kind === "approved")).toMatchObject({
      label: "Pay @ada $5",
      at: 20,
    })
    expect(shown?.proposals).toEqual([])
  })

  it("keeps the time the pot was first seen ended", async () => {
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    s.slots = ["0", "0", "0"]
    s.ended = "closed"
    s.seenAt = 300
    await render()
    s.seenAt = 400
    await revisit()
    expect(events.find((e) => e.kind === "ended")).toMatchObject({ ended: "closed", at: 300 })
  })
})

describe("group pot that saves", () => {
  it("shows the pot at its DAI value with an add the moment it is parked", async () => {
    params.potArrivalPortal = EthAddress.fromString("0x" + "5a".repeat(20))
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    s.held = "104000000"
    s.arriving = 8_000_000n
    s.parked = true
    await render()
    // 104 shares held, 8 of them not credited yet: all of it counts, $130 at 1.25.
    expect(container.textContent).toContain("$130")
    // The rate and earnings are the pot screen's.
    expect(container.textContent).not.toContain("Earning")
    expect(container.textContent).not.toMatch(/on its way/)
  })

  it("counts an add not yet on L2 in the pot already", async () => {
    params.potArrivalPortal = EthAddress.fromString("0x" + "5a".repeat(20))
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    s.held = "96000000"
    s.arriving = 8_000_000n
    s.parked = false
    await render()
    expect(container.textContent).toContain("$130")
    expect(container.textContent).not.toMatch(/on its way/)
  })
})

describe("group pot amount between reads", () => {
  const amount = () => container.querySelector("b[data-amount]")!.textContent
  const later = () => act(() => void vi.advanceTimersByTime(60_000))

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] })
    vi.setSystemTime(1_700_000_000_000)
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    s.held = "96000000"
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("keeps a saving pot's amount still; the pot screen ticks", async () => {
    params.potArrivalPortal = EthAddress.fromString("0x" + "5a".repeat(20))
    await render()
    expect(amount()).toBe("$120")
    await later()
    expect(amount()).toBe("$120")
  })

  it("keeps a DAI pot's amount still", async () => {
    await render()
    expect(amount()).toBe("$96")
    await later()
    expect(amount()).toBe("$96")
  })
})
