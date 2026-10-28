/** The pot screen: locked until everyone joins, what it shows, proposals that run once approved,
 *  and the payout landing after close, sent to members from a tap with nothing to claim. A pot that
 *  saves shows its DAI value with every add counted as soon as it is seen, adds by a move into the
 *  pot, and checks every burn before approving it. Nothing on the screen sends without a tap. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { newPotProposal, potProposalToWire, type PotOutLeg, type PotProposal } from "@obsidion/sdk"
import type { SplitLinkStatus } from "@obsidion/core/types"
import {
  POT_OUT_STALE,
  PotOutRefusedError,
  type PotSignatureRow,
  type SavingsQuote,
} from "@obsidion/front-core"

const POT = vi.hoisted(() => "0x" + "09".repeat(32))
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
  /** DAI one share redeems for, 18 decimals; a pot that saves reads it. */
  sharePrice: 125n * 10n ** 16n,
  arrivals: [] as { memberIndex: number; leafIndex: bigint; amount: bigint; parked?: boolean }[],
  earned: 0n,
  outProblem: null as string | null,
  moves: [] as unknown[],
}))
const calls = vi.hoisted(() => ({
  sign: vi.fn(),
  run: vi.fn(async () => ({
    txHash: "0x1",
    creditTxHashes: [],
    followUps: Promise.resolve({ txHashes: [] }),
  })),
  push: vi.fn(async () => []),
  refund: vi.fn(async () => {}),
  add: vi.fn(async () => {}),
  fund: vi.fn(async () => ({ txHash: "0x2", human: 1 })),
  buildPayment: vi.fn(),
  reprice: vi.fn(),
}))

const params: Record<string, unknown> = {
  members: MEMBERS,
  signerPubkeys: [{}, {}, {}],
  memberTags: ["me", "maya", "ada"],
  name: "Flights",
  potGoal: usd(2000),
}
const SUSDS_PORTAL = EthAddress.fromString("0x" + "5a".repeat(20))
const saving = () => {
  params.potArrivalPortal = SUSDS_PORTAL
}

const status = (over: Partial<SplitLinkStatus> = {}): SplitLinkStatus => ({
  memberCount: 3,
  mode: "multisig",
  threshold: 2,
  expiresAt: 0n,
  tokenAddress: "0xtoken",
  arrivalPortal: "0x0000000000000000000000000000000000000000",
  ended: null,
  settled: false,
  slots: [usd(30), usd(30), usd(30)],
  potTotal: usd(90),
  held: usd(90),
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

vi.mock("../../../../src/features/paylink/splitLink", () => ({
  decodeSplitFragment: () => params,
  splitMemberIndex: () => s.meIdx,
  splitLinkStatus: async () => ({ params, status: s.status }),
  knownSplitSignatures: async () => ({ potAddress: POT, rows: s.rows }),
  executedPotProposals: async () => s.executed,
  potJoinedSlots: async () => s.joined,
  potJoinStore: () => ({ subscribe: () => () => {} }),
  ownPotKeyMatches: async () => s.keyOk,
  potHasCreditsToPush: (st: SplitLinkStatus, now: bigint) =>
    st.ended
      ? st.pendingPayouts.length > 0
      : st.expiresAt > 0n && now > st.expiresAt && st.slots.some((v) => v > 0n),
  potGoalCheck: () => undefined,
  potRaised: () => undefined,
  sendPotPayouts: calls.push,
  refundEveryone: calls.refund,
  runPotProposal: calls.run,
  signPotProposals: calls.sign,
  syncPotJoin: async () => {},
  fundSplitLinkWeb: calls.fund,
  nudgePotProposal: vi.fn(),
  WRONG_POT_KEY: "This pot has the wrong key for you.",
}))
vi.mock("../../../../src/features/paylink/potRoster", () => ({
  paylinkEscrowAddress: async () => ({ toString: () => POT }),
}))
vi.mock("../../../../src/features/paylink/potSavingsSync", () => ({
  potSaves: (p: { potArrivalPortal?: EthAddress }) => !!p.potArrivalPortal,
  potVersionGate: async () => null,
  usePotPendingArrivals: () => s.arrivals,
  potPendingArrivals: () => s.arrivals,
  potSkyAddressFunded: async () => false,
  potSharePrice: async () => ({ sharePrice: s.sharePrice, apy: 0.045, readAt: Date.now() }),
  potEarned: () => s.earned,
  potValue: (shares: bigint, price?: bigint) =>
    price === undefined ? shares : (shares * price) / 10n ** 18n,
  potShares: (dai: bigint, price?: bigint) =>
    price === undefined ? dai : (dai * 10n ** 18n) / price,
  addToSavingPot: calls.add,
  potAddQuote: async () => ({ fee: usd(3) }),
  potGrossUp: async () => ({ shares: 0n, fee: usd(2) }),
  buildPotPayment: calls.buildPayment,
  repricePotPayment: calls.reprice,
  potOutProblem: async () => s.outProblem,
  potSkyDepositAddress: async () => ({
    address: "0x" + "cd".repeat(20),
    minimum: usd(5),
    published: Promise.resolve(),
  }),
}))
vi.mock("../../../../src/features/savings/savingsMoveStore", () => ({
  getSavingsMoveStore: () => ({
    load: async () => {},
    list: () => s.moves,
    onListChanged: () => () => {},
  }),
}))
const BALANCES = vi.hoisted(() => {
  const value = { main: { atomic: 5000n, decimals: 2 } }
  return { get: () => value, subscribe: () => () => {} }
})
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  PotSignatureStore: { get: () => ({ subscribe: () => () => {} }) },
  PotStatusStore: { get: () => ({ put: async () => {} }) },
  potStatusSnapshot: () => ({}),
  useContactsDirectory: () => ({ contacts: [] }),
  useAssetContext: () => ({ balances: { view: BALANCES } }),
}))
vi.mock("../../../../src/features/paylink/liveRefresh", () => ({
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
vi.mock("../../../../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({
    potDepositAddress: async () => ({
      address: "0x" + "ab".repeat(20),
      published: new Promise(() => {}),
    }),
    records: () => [],
    subscribe: () => () => {},
  }),
}))
vi.mock("../../../../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("../../../../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../../../../src/ui/hooks", () => ({
  useBack: () => () => {},
  useCopy: () => ({ copied: false, copy: async () => true }),
}))
vi.mock("../../../../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => ({ account: { getAddress: () => MEMBERS[s.meIdx] } }),
}))
vi.mock("../../../../src/features/broadcasts/BroadcastStatusRow", () => ({ BroadcastStatusRow: () => null }))
vi.mock("../../../../src/features/broadcasts/useBroadcastStatus", () => ({
  useBroadcastStatus: () => undefined,
}))
vi.mock("@obsidion/web-ds", () => {
  type P = Record<string, unknown> & { children?: React.ReactNode }
  return {
    Card: ({ children }: P) => <div>{children}</div>,
    Icon: () => null,
    RowChevron: () => null,
    ComingSoonPill: () => <span>Coming soon</span>,
    ScreenNavBar: ({ title, trailing }: P) => (
      <>
        <h1>{title as string}</h1>
        {trailing as React.ReactNode}
      </>
    ),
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
    GlassCircleButton: () => null,
    SheetDragHandle: () => null,
    TopNavIconButton: ({ ariaLabel, onClick }: P) => (
      <button aria-label={ariaLabel as string} onClick={onClick as () => void} />
    ),
  }
})

const { SplitLinkScreen } = await import("../../../../src/features/paylink/SplitLinkScreen")
const { listLinkRecords } = await import("../../../../src/features/paylink/linkRecords")
const { accountLocalStorage } = await import("../../../../src/platform/storage/accountLocalStorage")
const { showReportableError } = await import("../../../../src/errors/errorModal")
const { trackBackgroundProve } = await import("../../../../src/features/provingGate")
const { SavingsQuoteChangedError } = await import("../../../../src/features/savings/quoteChanged")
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
  s.arrivals = []
  s.earned = 0n
  s.outProblem = null
  s.moves = []
  delete params.potArrivalPortal
  calls.add.mockClear()
  calls.fund.mockClear()
  calls.buildPayment.mockReset()
  calls.sign.mockReset()
  calls.sign.mockImplementation(async (_d: unknown, _f: unknown, proposals: PotProposal[]) => ({
    signed: proposals.map((p, i) => ({ ...signed(p, s.meIdx, `0xmine${i}`), mine: true })),
    deliveries: [],
  }))
  calls.run.mockClear()
  calls.push.mockClear()
  calls.refund.mockClear()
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

  it("signs a proposal while a background proof runs: signing needs no prover", async () => {
    let finish = () => {}
    const proving = trackBackgroundProve(() => new Promise<void>((r) => (finish = r)))
    await render()
    await click(button("Propose"))
    await click(button("Pay someone"))
    await click(buttonByText("@maya"))
    await type("Amount", "12")
    await click(button("Propose and approve"))
    expect(calls.sign).toHaveBeenCalled()
    await act(async () => {
      finish()
      await proving
    })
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

  it("lands a closed pot as paid out, and sends what is left only from a tap", async () => {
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
    expect(container.textContent).toContain("$50.00 · not sent yet")
    expect(container.textContent).not.toMatch(/claim/i)
    expect(calls.push).not.toHaveBeenCalled()
    await click(button("Send payouts"))
    expect(calls.push).toHaveBeenCalledTimes(1)
  })

  it("offers Refund everyone past the refund date, and sends nothing until it is tapped", async () => {
    s.status = status({ expiresAt: 1_000n })
    await render()
    expect(container.textContent).toContain("The refund date has passed.")
    expect(calls.refund).not.toHaveBeenCalled()
    expect(calls.push).not.toHaveBeenCalled()
    await click(button("Refund everyone"))
    expect(calls.refund).toHaveBeenCalledTimes(1)
  })
})

describe("removing an ended pot from the list", () => {
  const paidOut = (over: Partial<SplitLinkStatus> = {}) =>
    status({ ended: "closed", settled: true, slots: [0n, 0n, 0n], held: 0n, ...over })
  const sheet = () => container.querySelector(".ww-confirm-sheet")

  beforeEach(() => localStorage.clear())

  it("hides a pot that holds nothing on this device only, with no transaction", async () => {
    s.status = paidOut()
    await act(async () => {
      root.render(
        <MemoryRouter>
          <Routes>
            <Route path="/" element={<SplitLinkScreen fragment="frag" host="app" />} />
            <Route path="/pots" element={<p>Pots list</p>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    await act(async () => {})
    await click(button("Pot settings"))
    expect(sheet()!.querySelector("h2")?.textContent).toBe("Remove Flights pot from your list?")
    expect(sheet()!.textContent).toContain(
      "It's paid out, so nothing is left in it. This only hides it on this device: the others keep it, and its payments stay in Activity.",
    )
    expect(sheet()!.textContent).toContain(
      "A pot with money in it stays on your list. Pay it out, refund everyone or cancel it first.",
    )
    await click(button("Remove from list"))
    expect(listLinkRecords(accountLocalStorage)).toEqual([
      expect.objectContaining({ fragment: "frag", hidden: true }),
    ])
    expect(container.textContent).toBe("Pots list")
    expect(calls.push).not.toHaveBeenCalled()
    expect(calls.run).not.toHaveBeenCalled()
    expect(calls.sign).not.toHaveBeenCalled()
  })

  it("says a refunded pot was refunded, and Cancel keeps it", async () => {
    s.status = paidOut({ ended: "refunded" })
    await render()
    await click(button("Pot settings"))
    expect(sheet()!.textContent).toContain("It's refunded, so nothing is left in it.")
    await click(buttonByText("Cancel"))
    expect(sheet()).toBeNull()
    expect(listLinkRecords(accountLocalStorage)[0]?.hidden).toBeUndefined()
  })

  it("is not offered while the pot is open or still holds money", async () => {
    await render()
    expect(button("Pot settings")).toBeNull()
    await act(async () => root.unmount())
    root = createRoot(container)
    s.status = paidOut({ held: usd(50), pendingPayouts: [{ memberIndex: 1, amount: usd(50) }] })
    await render()
    expect(container.textContent).toContain("$50.00 · not sent yet")
    expect(button("Pot settings")).toBeNull()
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
      slotsTotal: usd(90),
      settles: SETTLES,
    })
    s.rows = [signed(close, 1, "0xclose")]
    await render(tab([], { payoutProblem: () => "This payout doesn't match the group's tab." }))
    await click(button("Pay out $90 and close"))
    expect(container.textContent).toContain("This payout doesn't match the group's tab.")
    expect(button("Approve")!.disabled).toBe(true)
  })
})

describe("pot that saves", () => {
  // The vault pays 1.25 DAI a share, so 80 shares are worth 100 DAI.
  const shares = (n: number) => BigInt(Math.round(n * 1e6))
  const burn = (amount: bigint, memberIndex = 1): PotOutLeg => ({
    l1Executor: EthAddress.fromString("0x" + "5e".repeat(20)),
    userPayloadHash: Fr.random(),
    amount,
    build: {
      kind: "member",
      factory: "0x" + "fa".repeat(20),
      escrowArgs: {
        route: 1,
        recoveryCommitment: "0x" + "00".repeat(32),
        relayerTip: "1",
        nonce: "0x" + "01".repeat(32),
      },
      releaseTip: "1",
      fpcCut: "0",
      member: { memberIndex, ticket: {} as never },
    },
  })

  beforeEach(() => {
    saving()
    s.status = status({
      slots: [shares(40), shares(40), 0n],
      potTotal: shares(80),
      held: shares(80),
      contributions: [
        { memberIndex: 0, amount: shares(40) },
        { memberIndex: 1, amount: shares(40) },
      ],
    })
  })

  it("shows the pot at its DAI value, what it has earned, and an add the moment it is seen", async () => {
    s.earned = usd(2.5)
    s.arrivals = [{ memberIndex: 2, leafIndex: 7n, amount: shares(8), parked: true }]
    s.status = status({
      slots: [shares(40), shares(40), 0n],
      potTotal: shares(80),
      held: shares(88),
      contributions: [
        { memberIndex: 0, amount: shares(40) },
        { memberIndex: 1, amount: shares(40) },
      ],
    })
    await render()
    // Ada's 8 shares are parked but not credited: they count, in the total and as hers.
    expect(container.textContent).toContain("$110 of $2,000")
    // Digits tick under the cents while the pot earns.
    expect(container.textContent).toMatch(/Earning 4\.5% a year · \+\$2\.50\d+ so far/)
    expect(container.textContent).toContain("@ada$10.00")
    expect(container.textContent).not.toMatch(/on its way/)
  })

  it("counts an add no slot holds yet into the payout it proposes", async () => {
    s.arrivals = [{ memberIndex: 2, leafIndex: 7n, amount: shares(8), parked: true }]
    s.status = status({
      mode: "creator-only",
      threshold: 1,
      slots: [shares(40), shares(40), 0n],
      potTotal: shares(80),
      held: shares(88),
    })
    await render()
    await click(button("Propose"))
    await click(button("Pay out and close"))
    await click(button("Propose payout"))
    const [, , proposals] = calls.sign.mock.calls[0] as [unknown, unknown, PotProposal[]]
    expect(proposals[0]!.credits).toEqual([{ memberIndex: 2, leafIndex: 7n, amount: shares(8) }])
    expect(proposals[0]!.slotsTotal).toBe(shares(88))
    expect(proposals[0]!.shares.reduce((a, b) => a + b, 0n)).toBe(shares(88))
    expect(calls.run).toHaveBeenCalledTimes(1)
  })

  it("offers no savings switch: savings are set when the pot is made", async () => {
    await render()
    await click(button("Propose"))
    expect(container.textContent).not.toMatch(/Turn savings/)
  })

  it("adds from the balance by a move into the pot, with its fee, and shows the pot's L1 address", async () => {
    await render()
    await click(button("Add to the pot"))
    expect(container.textContent).toContain(
      "Your own address for this pot. Money sent here counts as yours.",
    )
    expect(container.textContent!.toLowerCase()).toContain("0xcdcd…cdcd")
    await type("Amount", "50")
    await act(async () => new Promise((r) => setTimeout(r, 350)))
    expect(container.textContent).toContain("Fee about $3")
    await click(button("Add $50"))
    expect(calls.add).toHaveBeenCalledWith(expect.anything(), "frag", usd(50))
    expect(calls.fund).not.toHaveBeenCalled()
  })

  it("shows fees that rose before the add inline, and adds at them on the next tap", async () => {
    vi.mocked(showReportableError).mockClear()
    calls.add.mockRejectedValueOnce(
      new SavingsQuoteChangedError({ fee: usd(4) } as unknown as SavingsQuote),
    )
    await render()
    await click(button("Add to the pot"))
    await type("Amount", "50")
    await act(async () => new Promise((r) => setTimeout(r, 350)))
    await click(button("Add $50"))
    expect(container.textContent).toMatch(
      /Fees went up since your review: .* now\. Nothing was sent\./,
    )
    expect(container.textContent).toContain("Fee about $4")
    expect(showReportableError).not.toHaveBeenCalled()
    await click(button("Add $50"))
    expect(calls.add).toHaveBeenCalledTimes(2)
  })

  it("waits out a background proof before it adds, so the two never prove at once", async () => {
    let finish = () => {}
    const proving = trackBackgroundProve(() => new Promise<void>((r) => (finish = r)))
    await render()
    await click(button("Add to the pot"))
    await type("Amount", "50")
    await act(async () => new Promise((r) => setTimeout(r, 350)))
    await click(button("Add $50"))
    expect(calls.add).not.toHaveBeenCalled()
    await act(async () => {
      finish()
      await proving
    })
    expect(calls.add).toHaveBeenCalledWith(expect.anything(), "frag", usd(50))
  })

  it("pays a member by a burn whose debits match it", async () => {
    calls.buildPayment.mockImplementation(async () => ({ out: burn(shares(10)), fee: usd(2) }))
    await render()
    await click(button("Propose"))
    await click(button("Pay someone"))
    await click(buttonByText("@maya"))
    await type("Amount", "10")
    await click(button("Propose and approve"))

    expect(calls.buildPayment).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      { slot: 1 },
      usd(10),
    )
    const [, , proposals] = calls.sign.mock.calls[0] as [unknown, unknown, PotProposal[]]
    expect(proposals[0]!.legs).toEqual([])
    expect(proposals[0]!.out!.amount).toBe(shares(10))
    expect(proposals[0]!.debits.reduce((a, b) => a + b, 0n)).toBe(shares(10))
  })

  it("refuses to approve a burn its own check rejects", async () => {
    const pay = newPotProposal("pay", 3, { out: burn(shares(10)), debits: [shares(10), 0n, 0n] })
    s.rows = [signed(pay, 1, "0xpay")]
    s.outProblem = "the payout pays another escrow"
    await render()
    await click(container.querySelector<HTMLButtonElement>('button[aria-label^="Pay @maya"]'))
    await click(button("Approve"))
    expect(calls.sign).not.toHaveBeenCalled()
    expect(calls.run).not.toHaveBeenCalled()
  })

  describe("a payment whose fee is out of date", () => {
    const pay = () =>
      newPotProposal("pay", 3, {
        out: burn(shares(10)),
        debits: [shares(10), 0n, 0n],
        memo: "Flights",
      })
    const openPay = () =>
      click(container.querySelector<HTMLButtonElement>('button[aria-label^="Pay @maya"]'))
    beforeEach(() => vi.mocked(showReportableError).mockClear())

    it("asks the approver to have the proposer propose it again, with no error report", async () => {
      s.rows = [signed(pay(), 1, "0xpay")]
      s.outProblem = POT_OUT_STALE
      await render()
      await openPay()
      expect(container.textContent).toContain(
        "The fee on this payment is out of date. Ask @maya to propose it again.",
      )
      expect(button("Approve")!.disabled).toBe(true)
      expect(button("Propose again")).toBeNull()
      expect(showReportableError).not.toHaveBeenCalled()
    })

    it("shows a refusal at approval inline, not as an error report", async () => {
      s.rows = [signed(pay(), 1, "0xpay")]
      await render()
      await openPay()
      s.outProblem = POT_OUT_STALE
      await click(button("Approve"))
      expect(container.textContent).toContain("The fee on this payment is out of date.")
      expect(calls.sign).not.toHaveBeenCalled()
      expect(showReportableError).not.toHaveBeenCalled()
    })

    it("shows a refusal at run inline, not as an error report", async () => {
      const p = pay()
      s.rows = [signed(p, 1, "0xpay"), signed(p, 2, "0xpay")]
      calls.run.mockRejectedValueOnce(new PotOutRefusedError(POT_OUT_STALE))
      await render()
      await openPay()
      await click(button("Run it now"))
      expect(container.textContent).toContain(
        "The fee on this payment is out of date. Ask @maya to propose it again.",
      )
      expect(button("Run it now")!.disabled).toBe(true)
      expect(showReportableError).not.toHaveBeenCalled()
    })

    it("lets the proposer propose the same payment again at fresh fees", async () => {
      const old = pay()
      s.rows = [signed(old, 0, "0xpay")]
      s.outProblem = POT_OUT_STALE
      const fresh = burn(shares(10))
      calls.reprice.mockResolvedValue(fresh)
      await render()
      await openPay()
      expect(container.textContent).toContain(
        "The fee on this payment is out of date. Propose it again.",
      )
      s.outProblem = null
      await click(button("Propose again"))

      expect(calls.reprice).toHaveBeenCalledWith(expect.anything(), expect.anything(), old.out)
      const [, , proposals] = calls.sign.mock.calls[0] as [unknown, unknown, PotProposal[]]
      expect(proposals[0]!.out).toBe(fresh)
      expect(proposals[0]!.debits).toEqual(old.debits)
      expect(proposals[0]!.memo).toBe("Flights")
      expect(proposals[0]!.salt.equals(old.salt)).toBe(false)
      expect(showReportableError).not.toHaveBeenCalled()
    })
  })

  it("lands a closed pot as paid out, with payouts still on their way to members", async () => {
    const close = newPotProposal("close", 3, { shares: [shares(40), shares(40), 0n] })
    s.rows = [signed(close, 0, "0xclose"), signed(close, 1, "0xclose")]
    s.executed = new Set(["0xclose"])
    s.status = status({
      ended: "closed",
      settled: true,
      slots: [0n, shares(40), 0n],
      held: shares(40),
      pendingPayouts: [{ memberIndex: 1, amount: shares(40) }],
    })
    await render()
    expect(container.textContent).toContain("You$50.00")
    expect(container.textContent).toContain("$50.00 · not sent yet")
    expect(calls.push).not.toHaveBeenCalled()
  })
})

describe("pot figure between reads", () => {
  const shares = (n: number) => BigInt(Math.round(n * 1e6))
  const held = () => container.querySelector('[data-testid="pot-held"]')!.textContent
  const later = () => act(() => void vi.advanceTimersByTime(60_000))

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] })
    vi.setSystemTime(1_700_000_000_000)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("ticks a saving pot's amount and earnings up, like Home's Savings figure", async () => {
    saving()
    s.earned = usd(2.5)
    s.status = status({
      slots: [shares(40), shares(40), 0n],
      potTotal: shares(80),
      held: shares(80),
    })
    await render()
    const amount = held()
    const earned = container.textContent!.match(/\+(\$[\d.]+) so far/)![1]
    expect(amount).toMatch(/^\$100\.00\d+$/)
    expect(earned).toMatch(/^\$2\.50\d+$/)
    await later()
    expect(held()! > amount!).toBe(true)
    expect(container.textContent!.match(/\+(\$[\d.]+) so far/)![1]! > earned!).toBe(true)
  })

  it("keeps a DAI pot's amount still", async () => {
    await render()
    expect(held()).toBe("$90.00")
    await later()
    expect(held()).toBe("$90.00")
  })

  it("keeps a closed saving pot's figures still", async () => {
    saving()
    s.status = status({
      ended: "closed",
      settled: true,
      slots: [0n, shares(40), 0n],
      held: shares(40),
      pendingPayouts: [{ memberIndex: 1, amount: shares(40) }],
    })
    await render()
    const before = container.textContent
    expect(before).toContain("$50.00")
    await later()
    expect(container.textContent).toBe(before)
  })
})
