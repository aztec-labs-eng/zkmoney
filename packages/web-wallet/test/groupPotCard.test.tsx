/** The pot a group started, as the group home shows it: the way to start one, the card, and the
 *  proposals waiting on approval. A pot that saves shows its DAI value, with every add counted as
 *  soon as it is seen, and what it has earned. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { EthAddress } from "@aztec/foundation/eth-address"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { newPotProposal, potProposalToWire } from "@obsidion/sdk"
import type { PotSignatureRow } from "@obsidion/front-core"

const M = (n: number) => AztecAddress.fromStringUnsafe("0x" + n.toString(16).padStart(64, "0"))
const MEMBERS = [M(1), M(2), M(3)]

const s = vi.hoisted(() => ({
  pots: [] as { potFragment: string; by: string; startedAt: number }[],
  rows: [] as unknown[],
  held: "0",
  arriving: 0n,
  parked: true,
  savingsChoice: undefined as unknown,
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
vi.mock("../src/features/group/groupActions", () => ({
  ledgerStore: () => ({ listPots: async () => s.pots, subscribe: () => () => {} }),
}))
vi.mock("../src/features/paylink/splitLink", () => ({ decodeSplitFragment: () => params }))
// A share redeems for 1.25 DAI.
vi.mock("../src/features/paylink/potSavingsSync", () => ({
  potSharePrice: async () => ({ sharePrice: 125n * 10n ** 16n, apy: 0.045, readAt: Date.now() }),
  potValue: (shares: bigint, price?: bigint) =>
    price === undefined ? shares : (shares * price) / 10n ** 18n,
  potPendingArrivals: () =>
    s.arriving ? [{ memberIndex: 1, leafIndex: 1n, amount: s.arriving, parked: s.parked }] : [],
  potEarned: () => 3_200_000n,
  potSavingsChoice: async () => s.savingsChoice,
}))
vi.mock("../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({ records: () => [] }),
}))
vi.mock("../src/features/paylink/potRoster", () => ({
  paylinkEscrowAddress: async () => ({ toString: () => "0xpot" }),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  PotSignatureStore: { get: () => ({ list: async () => s.rows, subscribe: () => () => {} }) },
  PotStatusStore: {
    get: () => ({ get: async () => ({ held: s.held }), subscribe: () => () => {} }),
  },
}))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "me" }),
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("@obsidion/core/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/core/constants")>()),
  tokenDecimalsForNetwork: () => 6,
}))
vi.mock("../src/features/savings/savingsGateway", () => ({
  useLiveSavingsApy: () => ({ settled: true, apy: 0.045 }),
}))
vi.mock("@obsidion/web-ds", () => {
  type P = Record<string, unknown> & { children?: React.ReactNode }
  return {
    Card: ({ children }: P) => <div>{children}</div>,
    RowChevron: () => null,
    GradientInitialAvatar: () => null,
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

const { GroupPotCard, GroupPotProposals } = await import("../src/features/group/groupPot")

const group = {
  groupId: "1700000000-ab12cd",
  name: "Lisbon",
  members: [{ tag: "me" }, { tag: "maya" }, { tag: "ada" }],
  role: "created" as const,
  createdAt: 1,
}

let container: HTMLDivElement
let root: Root

async function render() {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <GroupPotCard group={group} />
        <GroupPotProposals group={group} />
      </MemoryRouter>,
    )
  })
  await act(async () => {})
}

const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  s.pots = []
  s.rows = []
  s.held = "0"
  s.arriving = 0n
  delete params.potArrivalPortal
  navigate.mockClear()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("group pot", () => {
  it("offers to start a pot in a group that has none", async () => {
    await render()
    await act(async () => button("Start a pot")!.click())
    expect(navigate).toHaveBeenCalledWith(`/groups/pot#${group.groupId}`)
  })

  it("shows the pot with its approval rule and what it holds", async () => {
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    s.held = "120000000"
    await render()
    expect(container.textContent).toContain("Flights pot")
    expect(container.textContent).toContain("2 of 3 approve")
    expect(container.textContent).toContain("$120.00")
    expect(container.textContent).not.toContain("Savings")
    await act(async () => button("Add to the pot")!.click())
    expect(navigate).toHaveBeenCalledWith("/pots/pot#frag", { state: { potScreen: "add" } })
  })

  it("shows savings off, not coming soon, for a pot made without savings where it was offered", async () => {
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    s.held = "120000000"
    s.savingsChoice = { token: "0xtoken" }
    await render()
    // The card loads the savings module, which takes a macrotask, to ask whether savings could be had.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(container.textContent).toContain("Savings off")
    expect(container.textContent).not.toContain("coming soon")
    s.savingsChoice = undefined
  })

  it("lists a proposal waiting on the viewer with Approve, opening it on the pot", async () => {
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    const pay = newPotProposal("pay", 3, {
      legs: [{ to: MEMBERS[2]!, amount: 5_000_000n }],
      memo: "Booking dinner",
    })
    const row: PotSignatureRow = {
      proposalHash: "0xpay",
      proposal: potProposalToWire(pay),
      memberIndex: 1,
      pubkey: "0xpub",
      signature: "0xsig",
      receivedAt: 1,
    }
    s.rows = [row]
    await render()
    const entry = button("Pay @ada $5")!
    expect(entry.textContent).toContain("@maya wants to pay @ada $5 for booking dinner")
    expect(container.textContent).toContain("1 of 2")
    const approve = [...container.querySelectorAll("button")].find(
      (b) => b.textContent === "Approve",
    )!
    await act(async () => approve.click())
    expect(navigate).toHaveBeenCalledWith("/pots/pot#frag", { state: { proposal: "0xpay" } })
  })
})

describe("group pot that saves", () => {
  it("shows the pot at its DAI value with an add the moment it is parked, its rate and earnings", async () => {
    params.potArrivalPortal = EthAddress.fromString("0x" + "5a".repeat(20))
    s.pots = [{ potFragment: "frag", by: "me", startedAt: 1 }]
    s.held = "104000000"
    s.arriving = 8_000_000n
    s.parked = true
    await render()
    // 104 shares held, 8 of them not credited yet: all of it counts, $130 at 1.25.
    expect(container.textContent).toContain("$130")
    expect(container.textContent).toContain("Earning 4.5% a year · +$3.20 so far")
    expect(container.textContent).not.toMatch(/on its way/)
    expect(container.textContent).not.toContain("coming soon")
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
  const amount = () => container.querySelector('b[data-size="lg"]')!.textContent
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

  it("ticks a saving pot's amount up, like Home's Savings figure", async () => {
    params.potArrivalPortal = EthAddress.fromString("0x" + "5a".repeat(20))
    await render()
    const before = amount()!
    expect(before).toMatch(/^\$120\.00\d+$/)
    await later()
    expect(amount()! > before).toBe(true)
  })

  it("keeps a DAI pot's amount still", async () => {
    await render()
    expect(amount()).toBe("$96.00")
    await later()
    expect(amount()).toBe("$96.00")
  })
})
