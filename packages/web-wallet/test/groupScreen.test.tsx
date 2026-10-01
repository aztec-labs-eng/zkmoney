/** The group screen: costs, balances and the one settle-up that moves money. The refusal path is
 *  the load-bearing one — a round that does not match this device's own ledger is shown as a
 *  refusal, never as a demand for money, because that is what stops a member proposing a
 *  settlement in their own favour. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { accountLocalStorage } from "../src/platform/storage/accountLocalStorage"
import { walletStorage } from "../src/platform/storage/walletStorage"

const DECIMALS = 6
const usd = (n: number) => BigInt(Math.round(n * 10 ** DECIMALS))
const GROUP_ID = "1700000000-ab12cd"
const ROSTER = ["me", "alice", "bob"]
const PUBKEY = `0x${"11".repeat(64)}`

const navigate = vi.fn()
const ledgerState: { view: unknown } = { view: undefined }
const roundState: { value: unknown } = { value: undefined }
const addExpense = vi.fn(async () => ({}))
const voidExpense = vi.fn(async () => ({}))
const proposeSettlement = vi.fn(async () => ({}))
const announceSettledEdge = vi.fn(async (..._args: unknown[]) => ({}))
const sendToContact = vi.fn(async (..._args: unknown[]) => ({ txHash: "0xtx" }))
const reportError = vi.fn()
const groups: { rows: unknown[] } = { rows: [] }

const expense = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  groupId: GROUP_ID,
  payerTag: "alice",
  description: "Dinner",
  amount: usd(60),
  between: ROSTER,
  splitKind: "equal",
  recordedAt: 1,
  recordedBy: "alice",
  signature: "0x",
  ...over,
})

const ledger = (over: Record<string, unknown> = {}) => ({
  expenses: [],
  voided: [],
  voids: [],
  rounds: [],
  settled: [],
  malformed: 0,
  ...over,
})

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("@obsidion/core/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/core/constants")>()),
  tokenDecimalsForNetwork: () => DECIMALS,
}))
// The arithmetic is front-core's and covered there; the screen only has to read it back.
/** The XMTP announce a resend goes through, and the bindings it resolves against. */
const announce = vi.fn(async (..._args: unknown[]) => ({ status: "sent" }))
const broadcaster: { value: { announce: typeof announce } | null } = { value: { announce } }
const xmtpAddresses: { byTag: Record<string, string> } = { byTag: {} }
const addIfAbsent = vi.fn(async (..._args: unknown[]) => ({ inserted: false }))

vi.mock("@obsidion/front-core", async () => {
  const actual = await vi.importActual<typeof import("@obsidion/front-core")>(
    "@obsidion/front-core",
  )
  return {
    expenseProblem: actual.expenseProblem,
    expenseShares: actual.expenseShares,
    groupNets: actual.groupNets,
    parseEscrowAmount: actual.parseEscrowAmount,
    sanitizeExpenseDescription: actual.sanitizeExpenseDescription,
    sanitizePotName: actual.sanitizePotName,
    POT_NAME_MAX_BYTES: actual.POT_NAME_MAX_BYTES,
    money: actual.money,
    parsePotInviteRequestId: actual.parsePotInviteRequestId,
    parsePotLinkRequestId: actual.parsePotLinkRequestId,
    potInviteRequestId: actual.potInviteRequestId,
    potLinkRequestId: actual.potLinkRequestId,
    RequestStorage: {
      get: () => ({ list: async () => [], subscribe: () => () => {}, addIfAbsent }),
    },
    useContactsDirectory: () => ({ contacts: [] }),
    getActiveNetworkId: () => "net",
    resolveAssetConstants: () => ({ DAI: { symbol: "zkUSD", decimals: 6 } }),
  }
})
vi.mock("../src/platform/xmtp/xmtpLifecycle", () => ({
  getRequestBroadcaster: () => broadcaster.value,
}))
vi.mock("../src/features/contacts/requestActions", () => ({
  resolveXmtpAddress: async (tag: string) => xmtpAddresses.byTag[tag] ?? null,
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: reportError }))
vi.mock("../src/ui/hooks", () => ({ useBack: () => () => {} }))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "me", address: "0xme" }),
}))
vi.mock("../src/features/contacts/contactPay", () => ({
  sendToContact: (...args: unknown[]) => sendToContact(...(args as [])),
}))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => ({
    account: { getAddress: () => ({ toString: () => "0xme" }) },
    tokenService: { tokenAddress: { toString: () => "0xtoken" } },
  }),
}))
vi.mock("../src/features/group/groupSync", () => ({ syncGroupsFromRequests: () => groups.rows }))
vi.mock("../src/features/group/groupActions", () => ({
  ledgerStore: () => ({
    list: async () => ledgerState.view,
    subscribe: () => () => {},
  }),
  liveRound: () => roundState.value,
  addExpense: (...args: unknown[]) => addExpense(...(args as [])),
  voidExpense: (...args: unknown[]) => voidExpense(...(args as [])),
  proposeSettlement: (...args: unknown[]) => proposeSettlement(...(args as [])),
  announceSettledEdge: (...args: unknown[]) => announceSettledEdge(...(args as [])),
}))
vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ScreenNavBar: ({ title, subtitle }: { title: string; subtitle?: string }) => (
    <header>
      <h1>{title}</h1>
      <p>{subtitle}</p>
    </header>
  ),
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  TextField: ({
    label,
    value,
    onChange,
  }: {
    label?: string
    value?: string
    onChange?: (v: string) => void
  }) => (
    <input aria-label={label} value={value ?? ""} onChange={(e) => onChange?.(e.target.value)} />
  ),
  Icon: () => null,
  GradientInitialAvatar: () => null,
  avatarColors: () => [],
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel?: string; onClick?: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
}))

const { GroupScreen } = await import("../src/features/group/GroupScreen")
const { rememberGroup } = await import("../src/features/group/groupStore")

describe("GroupScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async (fragment = GROUP_ID) => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/groups#${fragment}`]}>
          <GroupScreen />
        </MemoryRouter>,
      )
    })
  }

  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!

  /** The waiting-roster row for one member, addressed by the label it leads with. */
  const rowFor = (who: string) =>
    [...container.querySelectorAll(".ww-pot-row")].find((row) =>
      row.querySelector(".ww-pot-row__who")?.textContent?.includes(who),
    )

  const resendFor = (who: string) => rowFor(who)?.querySelector("button") ?? undefined

  /** A group where only the viewer has delivered a signing key. */
  const waitingOn = async (tags: string[]) => {
    for (const key of walletStorage.keys()) walletStorage.removeItem(key)
    rememberGroup(accountLocalStorage, {
      groupId: GROUP_ID,
      name: "Ski trip",
      members: [{ tag: "me", signerPubkey: PUBKEY }, ...tags.map((tag) => ({ tag }))],
      role: "created",
    })
    await render()
  }

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    for (const key of walletStorage.keys()) walletStorage.removeItem(key)
    navigate.mockClear()
    reportError.mockClear()
    addExpense.mockClear()
    voidExpense.mockClear()
    proposeSettlement.mockClear()
    announceSettledEdge.mockClear()
    sendToContact.mockClear()
    announce.mockClear()
    addIfAbsent.mockClear()
    broadcaster.value = { announce }
    xmtpAddresses.byTag = {}
    ledgerState.view = ledger()
    roundState.value = undefined
    groups.rows = []
    rememberGroup(accountLocalStorage, {
      groupId: GROUP_ID,
      name: "Ski trip",
      members: ROSTER.map((tag) => ({ tag, signerPubkey: PUBKEY })),
      role: "created",
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("turns away a group this device does not hold", async () => {
    for (const key of walletStorage.keys()) walletStorage.removeItem(key)
    await render("1700000000-ffffff")
    expect(container.textContent).toContain("This group isn't on this device")
  })

  it("leads with the viewer's own balance, over the group's own state", async () => {
    ledgerState.view = ledger({ expenses: [expense()] })
    await render()
    expect(container.querySelector("h1")?.textContent).toBe("Ski trip")
    expect(container.querySelector("p")?.textContent).toBe("3 members")
    const hero = container.querySelector(".ww-pot-hero")!
    expect(hero.textContent).toContain("You owe")
    expect(hero.textContent).toContain("$20")
    expect(hero.textContent).toContain("$60 across 1 cost")
  })

  it("names a settled-up viewer rather than showing them a zero", async () => {
    await render()
    expect(container.querySelector(".ww-pot-hero")!.textContent).toContain("Settled up")
  })

  it("lists each cost with its payer and the viewer's own share", async () => {
    ledgerState.view = ledger({ expenses: [expense()] })
    await render()
    expect(container.textContent).toContain("Dinner")
    expect(container.textContent).toContain("@alice paid")
    expect(container.textContent).toContain("your share $20")
  })

  it("keeps the history and what it nets out to on separate tabs", async () => {
    ledgerState.view = ledger({ expenses: [expense()] })
    await render()
    expect(container.textContent).toContain("Dinner")
    expect(container.textContent).not.toContain("is owed $40")
    await act(async () => button("Balances").click())
    expect(container.textContent).toContain("is owed $40")
    expect(container.textContent).not.toContain("Dinner")
  })

  it("offers no Remove on somebody else's entry", async () => {
    ledgerState.view = ledger({ expenses: [expense()] })
    await render()
    expect(button("Remove")).toBeUndefined()
  })

  it("retracts the viewer's own entry", async () => {
    ledgerState.view = ledger({ expenses: [expense({ recordedBy: "me" })] })
    await render()
    await act(async () => button("Remove").click())
    expect(voidExpense).toHaveBeenCalledOnce()
  })

  it("says the balances do not add up rather than rendering nonsense", async () => {
    // An entry naming somebody outside the roster makes `groupNets` throw.
    ledgerState.view = ledger({
      expenses: [expense({ payerTag: "mallory", between: ["mallory"] })],
    })
    await render()
    expect(container.textContent).toContain("These balances don't add up")
    expect(container.textContent).not.toContain("is owed")
    expect(container.querySelector(".ww-pot-hero")!.textContent).toContain("Not adding up")
  })

  it("opens the add-cost form on demand rather than holding it open", async () => {
    await render()
    expect(container.querySelectorAll("input")).toHaveLength(0)
    expect(button("Add cost")).toBeUndefined()
    await act(async () => button("Add a cost").click())
    expect(container.querySelector('[role="dialog"]')).toBeTruthy()
    expect(button("Add cost")).toBeTruthy()
  })

  it("gates Add cost until the entry is one every device would accept", async () => {
    await render()
    await act(async () => button("Add a cost").click())
    expect(button("Add cost").disabled).toBe(true)
    const [description, amount] = [...container.querySelectorAll("input")]
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(description!, "Dinner")
      description!.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(button("Add cost").disabled).toBe(true)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      setter.call(amount!, "60")
      amount!.dispatchEvent(new Event("input", { bubbles: true }))
    })
    expect(button("Add cost").disabled).toBe(false)
    await act(async () => button("Add cost").click())
    expect(addExpense).toHaveBeenCalledOnce()
  })

  describe("settle up", () => {
    it("says there is nothing to settle when everyone is square", async () => {
      await render()
      expect(container.textContent).toContain("Everyone is square")
      expect(button("Settle up")).toBeUndefined()
    })

    it("proposes the round the ledger implies", async () => {
      ledgerState.view = ledger({ expenses: [expense()] })
      await render()
      await act(async () => button("Settle up").click())
      expect(proposeSettlement).toHaveBeenCalledOnce()
    })

    it("shows the netted transfers and offers Pay only on the viewer's own", async () => {
      ledgerState.view = ledger({ expenses: [expense()] })
      roundState.value = {
        round: { round: "0xr1", proposedBy: "alice", edges: [] },
        edges: [
          {
            round: "0xr1",
            fromTag: "me",
            toTag: "alice",
            amount: usd(20),
            paid: false,
            direction: "owe",
            counterpartyTag: "alice",
          },
          {
            round: "0xr1",
            fromTag: "bob",
            toTag: "me",
            amount: usd(5),
            paid: false,
            direction: "owed",
            counterpartyTag: "bob",
          },
        ],
      }
      await render()
      expect(container.textContent).toContain("You pay @alice $20")
      expect(container.textContent).toContain("@bob pays you $5")
      expect(button("Pay")).toBeTruthy()
      expect(container.textContent).toContain("Waiting")
    })

    it("drives the ordinary transfer flow and announces the edge it cleared", async () => {
      ledgerState.view = ledger({ expenses: [expense()] })
      roundState.value = {
        round: { round: "0xr1", proposedBy: "alice", edges: [] },
        edges: [
          {
            round: "0xr1",
            fromTag: "me",
            toTag: "alice",
            amount: usd(20),
            paid: false,
            direction: "owe",
            counterpartyTag: "alice",
          },
        ],
      }
      await render()
      await act(async () => button("Pay").click())
      expect(sendToContact.mock.calls[0]![1]).toMatchObject({ tag: "alice", amountDisplay: "20" })
      expect(announceSettledEdge.mock.calls[0]![2]).toMatchObject({
        round: "0xr1",
        toTag: "alice",
        amount: usd(20),
        txHash: "0xtx",
      })
    })

    it("marks an edge that has been paid instead of offering it again", async () => {
      roundState.value = {
        round: { round: "0xr1", proposedBy: "alice", edges: [] },
        edges: [
          {
            round: "0xr1",
            fromTag: "me",
            toTag: "alice",
            amount: usd(20),
            paid: true,
            txHash: "0xtx",
            direction: "owe",
            counterpartyTag: "alice",
          },
        ],
      }
      await render()
      expect(container.textContent).toContain("Paid")
      expect(button("Pay")).toBeUndefined()
    })

    it("refuses a round that does not match this device's ledger, and asks for nothing", async () => {
      ledgerState.view = ledger({ expenses: [expense()] })
      roundState.value = {
        round: { round: "0xr1", proposedBy: "alice", edges: [] },
        refusal: "settlement edges do not match the ledger",
      }
      await render()
      expect(container.textContent).toContain(
        "@alice proposed a settle up that doesn't match this group's costs",
      )
      expect(container.textContent).toContain("settlement edges do not match the ledger")
      expect(container.textContent).toContain("Nothing has been accepted")
      expect(button("Pay")).toBeUndefined()
    })
  })

  it("names the members whose entries cannot be verified yet", async () => {
    await waitingOn(["alice", "bob"])
    expect(container.textContent).toContain("Waiting on 2 members to join")
    expect(container.textContent).toContain("@alice")
    expect(container.textContent).toContain("@bob")
  })

  describe("resending an invite", () => {
    it("offers it to every member still outstanding, whatever the first send reported", async () => {
      await waitingOn(["alice", "bob"])
      expect(resendFor("@alice")).toBeDefined()
      expect(resendFor("@bob")).toBeDefined()
      expect(resendFor("@alice")?.disabled).toBe(false)
    })

    it("never offers it to a member who has joined", async () => {
      await waitingOn(["alice"])
      expect(rowFor("@me")).toBeUndefined()
    })

    it("re-announces the same invite rather than minting a second row", async () => {
      await waitingOn(["alice"])
      xmtpAddresses.byTag.alice = "0xalice"
      await act(async () => resendFor("@alice")!.click())

      expect(announce).toHaveBeenCalledTimes(1)
      expect(announce.mock.calls[0]![0]).toMatchObject({
        requestId: `pot-invite-${GROUP_ID}-alice`,
        invite: "split-pot",
        potKind: "group",
      })
      // The row write is addIfAbsent, so a resend can only ever re-announce.
      expect(addIfAbsent).toHaveBeenCalledTimes(1)
    })

    it("says so when the resend also fails", async () => {
      await waitingOn(["alice"])
      xmtpAddresses.byTag.alice = "0xalice"
      announce.mockResolvedValueOnce({ status: "failed" })
      await act(async () => resendFor("@alice")!.click())

      expect(rowFor("@alice")?.textContent).toContain("Not delivered")
    })

    it("names the stale-binding case rather than blaming the send", async () => {
      await waitingOn(["alice"])
      await act(async () => resendFor("@alice")!.click())

      expect(announce).not.toHaveBeenCalled()
      expect(rowFor("@alice")?.textContent).toContain("No messaging address")
    })

    it("disables the action after one, so an impatient second tap cannot double it", async () => {
      await waitingOn(["alice"])
      xmtpAddresses.byTag.alice = "0xalice"
      await act(async () => resendFor("@alice")!.click())

      expect(resendFor("@alice")?.disabled).toBe(true)
      expect(resendFor("@alice")?.textContent).toBe("Sent")
      await act(async () => resendFor("@alice")!.click())
      expect(announce).toHaveBeenCalledTimes(1)
    })
  })
})
