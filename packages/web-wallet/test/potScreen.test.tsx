/** The pot screen: locked until everyone joins, what it shows, proposals that run once approved,
 *  and the payout landing after close, pushed to members with nothing to claim. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { newPotProposal, potProposalToWire, type PotProposal } from "@obsidion/sdk"
import type { SplitLinkStatus } from "@obsidion/core/types"
import type { PotSignatureRow } from "@obsidion/front-core"

const M = (n: number) => AztecAddress.fromStringUnsafe("0x" + n.toString(16).padStart(64, "0"))
const MEMBERS = [M(1), M(2), M(3)]
const usd = (n: number) => BigInt(Math.round(n * 1e6))

const s = vi.hoisted(() => ({
  status: undefined as unknown,
  rows: [] as unknown[],
  executed: new Set<string>(),
  joined: [0, 1, 2],
  keyOk: true,
  meIdx: 0,
}))
const calls = vi.hoisted(() => ({
  sign: vi.fn(),
  run: vi.fn(async () => ({ txHash: "0x1", pushTxHashes: [] })),
  push: vi.fn(async () => []),
}))

const params = {
  members: MEMBERS,
  signerPubkeys: [{}, {}, {}],
  memberTags: ["me", "maya", "ada"],
  name: "Flights",
  potGoal: usd(2000),
}

const status = (over: Partial<SplitLinkStatus> = {}): SplitLinkStatus => ({
  memberCount: 3,
  mode: "multisig",
  threshold: 2,
  expiresAt: 0n,
  tokenAddress: "0xtoken",
  savingsToken: "0x0",
  ended: null,
  settled: false,
  slots: [usd(30), usd(30), usd(30)],
  potTotal: usd(90),
  held: usd(90),
  savingsShares: 0n,
  contributions: [
    { memberIndex: 0, amount: usd(30) },
    { memberIndex: 1, amount: usd(30) },
    { memberIndex: 2, amount: usd(30) },
  ],
  pendingPayouts: [],
  approvedActions: 0,
  ...over,
})

function signed(p: PotProposal, memberIndex: number, hash: string): PotSignatureRow {
  return {
    proposalHash: hash,
    proposal: potProposalToWire(p),
    memberIndex,
    pubkey: "0xpub",
    signature: `0xsig${memberIndex}`,
    receivedAt: 1_000 + memberIndex,
  }
}

vi.mock("../src/features/paylink/splitLink", () => ({
  decodeSplitFragment: () => params,
  splitMemberIndex: () => s.meIdx,
  splitLinkStatus: async () => ({ params, status: s.status }),
  knownSplitSignatures: async () => ({ potAddress: "0xpot", rows: s.rows }),
  executedPotProposals: async () => s.executed,
  potJoinedSlots: async () => s.joined,
  potJoinStore: () => ({ subscribe: () => () => {} }),
  ownPotKeyMatches: async () => s.keyOk,
  potSavingsValue: async () => undefined,
  potSavingsToken: async () => undefined,
  potHasCreditsToPush: (st: SplitLinkStatus) => !!st.ended && st.pendingPayouts.length > 0,
  pushPotCredits: calls.push,
  runPotProposal: calls.run,
  signPotProposals: calls.sign,
  syncPotJoin: async () => {},
  fundSplitLinkWeb: vi.fn(),
  nudgePotProposal: vi.fn(),
  WRONG_POT_KEY: "This pot has the wrong key for you.",
}))
vi.mock("../src/features/paylink/potRoster", () => ({
  paylinkEscrowAddress: async () => ({ toString: () => "0xpot" }),
}))
vi.mock("../src/features/savings/savingsGateway", () => ({
  useLiveSavingsApy: () => ({ settled: true, apy: 0.045 }),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  PotSignatureStore: { get: () => ({ subscribe: () => () => {} }) },
  PotStatusStore: { get: () => ({ put: async () => {} }) },
  potStatusSnapshot: () => ({}),
  useContactsDirectory: () => ({ contacts: [] }),
  useBalance: () => ({ walletBalance: "50.00" }),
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
  usePaylinkDeps: () => ({ account: { getAddress: () => MEMBERS[s.meIdx] } }),
}))
vi.mock("../src/features/broadcasts/BroadcastStatusRow", () => ({ BroadcastStatusRow: () => null }))
vi.mock("../src/features/broadcasts/useBroadcastStatus", () => ({
  useBroadcastStatus: () => undefined,
}))
vi.mock("@obsidion/web-ds", () => {
  type P = Record<string, unknown> & { children?: React.ReactNode }
  return {
    Card: ({ children }: P) => <div>{children}</div>,
    Icon: () => null,
    RowChevron: () => null,
    ComingSoonPill: () => <span>Coming soon</span>,
    ScreenNavBar: ({ title }: P) => <h1>{title as string}</h1>,
    PrimaryGradientButton: ({ title, onClick, isDisabled }: P) => (
      <button aria-label={title as string} disabled={!!isDisabled} onClick={onClick as () => void}>
        {title as string}
      </button>
    ),
    SettingsRow: ({ label, description, trailing, onClick, disabled }: P) => (
      <button aria-label={label as string} disabled={!!disabled} onClick={onClick as () => void}>
        {label as string}
        {description as React.ReactNode}
        {trailing as React.ReactNode}
      </button>
    ),
    TextField: ({ label, placeholder, value, onChange, error }: P) => (
      <label>
        <input
          aria-label={(label ?? placeholder) as string}
          value={value as string}
          onChange={(e) => (onChange as (v: string) => void)(e.target.value)}
        />
        {error as string}
      </label>
    ),
    GradientToggle: ({ isOn, onChange }: P) => (
      <input
        type="checkbox"
        role="switch"
        checked={!!isOn}
        onChange={(e) => (onChange as (v: boolean) => void)(e.target.checked)}
      />
    ),
    AmountChipRow: () => null,
    GradientInitialAvatar: () => null,
    TopNavIconButton: () => null,
  }
})

const { SplitLinkScreen } = await import("../src/features/paylink/SplitLinkScreen")
type GroupTab = NonNullable<React.ComponentProps<typeof SplitLinkScreen>["groupTab"]>

let container: HTMLDivElement
let root: Root

async function render(groupTab?: GroupTab) {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <SplitLinkScreen fragment="frag" host="app" {...(groupTab ? { groupTab } : {})} />
      </MemoryRouter>,
    )
  })
  await act(async () => {})
}

const button = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
const buttonByText = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === text)

async function click(el: HTMLElement | null | undefined) {
  if (!el) throw new Error("no such control")
  await act(async () => el.click())
  await act(async () => {})
}

async function type(label: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  s.status = status()
  s.rows = []
  s.executed = new Set()
  s.joined = [0, 1, 2]
  s.keyOk = true
  s.meIdx = 0
  calls.sign.mockReset()
  calls.sign.mockImplementation(async (_d: unknown, _f: unknown, proposals: PotProposal[]) => ({
    signed: proposals.map((p, i) => ({ ...signed(p, s.meIdx, `0xmine${i}`), mine: true })),
    deliveries: [],
  }))
  calls.run.mockClear()
  calls.push.mockClear()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("pot screen", () => {
  it("stays locked until every member has joined", async () => {
    s.joined = [0]
    await render()
    expect(container.textContent).toContain("Opens on its own when everyone has joined.")
    expect(button("Add to the pot")!.disabled).toBe(true)
    expect(button("Propose")!.disabled).toBe(true)
    expect(container.textContent).toContain("Waiting to join")
  })

  it("refuses a roster that holds the wrong key for this wallet", async () => {
    s.keyOk = false
    await render()
    expect(container.textContent).toContain("This pot has the wrong key for you.")
    expect(button("Add to the pot")!.disabled).toBe(true)
  })

  it("shows what is in the pot, the goal and who added it", async () => {
    await render()
    expect(container.textContent).toContain("In the pot")
    expect(container.textContent).toContain("$90 of $2,000")
    expect(container.textContent).toContain("@maya")
    expect(button("Add to the pot")!.disabled).toBe(false)
  })

  it("lists the actions behind Propose with the approval rule", async () => {
    await render()
    await click(button("Propose"))
    expect(container.textContent).toContain(
      "Anything that moves the pot needs 2 of 3 to approve, and you count as the first.",
    )
    for (const label of ["Pay someone", "Pay out and close", "Refund everyone"]) {
      expect(button(label)).not.toBeNull()
    }
  })

  it("pays out equal shares that add up to the pot, and runs at once when only the creator decides", async () => {
    s.status = status({ mode: "creator-only", threshold: 1 })
    await render()
    await click(button("Propose"))
    await click(button("Pay out and close"))
    await click(buttonByText("Equal"))
    expect(container.textContent).toContain("The pot closes after this.")
    await click(button("Propose payout"))

    const [, , proposals] = calls.sign.mock.calls[0] as [unknown, unknown, PotProposal[]]
    expect(proposals[0]!.action).toBe("close")
    expect(proposals[0]!.shares).toEqual([usd(30), usd(30), usd(30)])
    expect(calls.run).toHaveBeenCalledTimes(1)
  })

  it("holds back custom amounts that do not add up", async () => {
    await render()
    await click(button("Propose"))
    await click(button("Pay out and close"))
    await click(buttonByText("Custom"))
    const inputs = container.querySelectorAll<HTMLInputElement>('input[aria-label="0.00"]')
    expect([...inputs].map((i) => i.value)).toEqual(["30", "30", "30"])
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        inputs[0],
        "10",
      )
      inputs[0]!.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(container.textContent).toContain("$70.00 of $90.00 assigned")
    expect(button("Propose payout")!.disabled).toBe(true)
  })

  it("proposes a payment from the pot and waits for the second approval", async () => {
    await render()
    await click(button("Propose"))
    await click(button("Pay someone"))
    await click(buttonByText("@maya"))
    await type("Amount", "12")
    expect(container.textContent).toContain("Needs 1 more approval. It runs as soon as it has 2.")
    await click(button("Propose and approve"))

    const [, , proposals] = calls.sign.mock.calls[0] as [unknown, unknown, PotProposal[]]
    expect(proposals[0]!.action).toBe("pay")
    expect(proposals[0]!.legs[0]!.amount).toBe(usd(12))
    expect(proposals[0]!.debits.reduce((a, b) => a + b, 0n)).toBe(usd(12))
    expect(calls.run).not.toHaveBeenCalled()
  })

  it("runs a proposal when this wallet's approval completes it", async () => {
    const pay = newPotProposal("pay", 3, {
      legs: [{ to: MEMBERS[1]!, amount: usd(20) }],
      debits: [usd(20), 0n, 0n],
      memo: "Booking flights",
    })
    s.rows = [signed(pay, 1, "0xpay")]
    await render()
    expect(container.textContent).toContain("Waiting for approval")
    await click(button("Pay @maya $20"))
    expect(container.textContent).toContain("@maya asks the pot to")
    expect(container.textContent).toContain('"Booking flights"')
    await click(button("Approve"))

    expect(calls.sign).toHaveBeenCalledTimes(1)
    const [, , , sigs] = calls.run.mock.calls[0] as unknown as [
      unknown,
      unknown,
      unknown,
      { memberIndex: number }[],
    ]
    expect(sigs.map((x) => x.memberIndex).sort()).toEqual([0, 1])
  })

  it("lands a closed pot as paid out, pushes what is left, and offers nothing to claim", async () => {
    const close = newPotProposal("close", 3, { shares: [usd(40), usd(50), 0n] })
    s.rows = [signed(close, 0, "0xclose"), signed(close, 1, "0xclose")]
    s.executed = new Set(["0xclose"])
    s.status = status({
      ended: "closed",
      settled: true,
      held: usd(50),
      pendingPayouts: [{ memberIndex: 1, amount: usd(50) }],
    })
    await render()
    expect(container.textContent).toContain("The Flights pot paid out")
    expect(container.textContent).toContain("$40.00")
    expect(container.textContent).toContain("$50.00 · sending")
    expect(container.textContent).not.toMatch(/claim/i)
    expect(calls.push).toHaveBeenCalledTimes(1)
  })
})

describe("pot in a group", () => {
  const SETTLES = { groupId: "g1", round: "0xround" }
  const tab = (nets: [string, number][], extra: Partial<GroupTab> = {}): GroupTab => ({
    name: "Lisbon",
    settle: {
      nets: nets.map(([tag, n]) => ({ tag, paid: 0n, owed: 0n, settled: 0n, net: usd(n) })),
      settles: SETTLES,
    },
    ...extra,
  })

  it("settles the tab inside the payout and records it once the payout runs", async () => {
    s.status = status({ mode: "creator-only", threshold: 1 })
    const onPayout = vi.fn()
    await render(
      tab(
        [
          ["me", 20],
          ["maya", -20],
          ["ada", 0],
        ],
        { onPayout },
      ),
    )
    await click(button("Propose"))
    await click(button("Pay out and close"))
    await click(buttonByText("Equal"))
    expect(container.textContent).toContain("Settle the group's tab in this payout")
    await click(button("Propose payout"))

    const [, , proposals] = calls.sign.mock.calls[0] as [unknown, unknown, PotProposal[]]
    expect(proposals[0]!.shares).toEqual([usd(50), usd(10), usd(30)])
    expect(proposals[0]!.settles).toEqual(SETTLES)
    expect(onPayout).toHaveBeenCalledWith(proposals[0], "0x1")
  })

  it("refuses to settle when a member owes more than their share, and leaves the tab alone when off", async () => {
    await render(
      tab([
        ["me", 40],
        ["maya", -40],
        ["ada", 0],
      ]),
    )
    await click(button("Propose"))
    await click(button("Pay out and close"))
    await click(buttonByText("Equal"))
    expect(container.textContent).toContain(
      "@maya owes $40 on the tab, more than their $30. Settle up first, or turn off settling.",
    )
    expect(button("Propose payout")!.disabled).toBe(true)

    const toggle = container.querySelector<HTMLInputElement>('input[role="switch"]')!
    await click(toggle)
    expect(button("Propose payout")!.disabled).toBe(false)
    await click(button("Propose payout"))
    const [, , proposals] = calls.sign.mock.calls[0] as [unknown, unknown, PotProposal[]]
    expect(proposals[0]!.shares).toEqual([usd(30), usd(30), usd(30)])
    expect(proposals[0]!.settles).toBeUndefined()
  })

  it("posts a comment to the group's chat with the approval", async () => {
    const pay = newPotProposal("pay", 3, {
      legs: [{ to: MEMBERS[1]!, amount: usd(20) }],
      debits: [usd(20), 0n, 0n],
    })
    s.rows = [signed(pay, 1, "0xpay")]
    const onComment = vi.fn(async () => {})
    await render(tab([], { onComment }))
    await click(button("Pay @maya $20"))
    await type("Comment", "Get the window seats")
    await click(button("Approve"))
    expect(onComment).toHaveBeenCalledWith("Get the window seats")
    expect(calls.sign).toHaveBeenCalledTimes(1)
  })

  it("holds back approval of a payout that does not match this device's tab", async () => {
    const close = newPotProposal("close", 3, {
      shares: [usd(30), usd(30), usd(30)],
      settles: SETTLES,
    })
    s.rows = [signed(close, 1, "0xclose")]
    await render(tab([], { payoutProblem: () => "This payout doesn't match the group's tab." }))
    await click(button("Pay out $90 and close"))
    expect(container.textContent).toContain("This payout doesn't match the group's tab.")
    expect(button("Approve")!.disabled).toBe(true)
  })
})
