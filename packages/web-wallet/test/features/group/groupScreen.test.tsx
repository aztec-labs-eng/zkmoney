/** The group screens: the home with its feed, the creator's setup step and settle up. The refusal path
 *  is the load-bearing one on settle up: a round that does not match this device's own ledger is
 *  shown as a refusal, never as a demand for money. */
import { readFileSync } from "node:fs"
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { accountLocalStorage } from "../../../src/platform/storage/accountLocalStorage"
import { walletStorage } from "../../../src/platform/storage/walletStorage"

const DECIMALS = 6
const usd = (n: number) => BigInt(Math.round(n * 10 ** DECIMALS))
const GROUP_ID = "1700000000-ab12cd"
const ROSTER = ["me", "alice", "bob"]
const PUBKEY = `0x${"11".repeat(64)}`
const NOW = Date.now()

const navigate = vi.fn()
const ledgerState: { view: unknown; chat: unknown; pots: unknown[] } = {
  view: undefined,
  chat: undefined,
  pots: [],
}
const groupPots: { list: Record<string, unknown>[] } = { list: [] }
const roundState: { value: unknown } = { value: undefined }
const requests: { rows: unknown[] } = { rows: [] }
const addExpense = vi.fn(async () => ({}))
const voidExpense = vi.fn(async () => ({}))
const proposeSettlement = vi.fn(async () => ({ round: { round: "0xproposed" } }))
const announceSettledEdge = vi.fn(async (..._args: unknown[]) => ({}))
const sendMessage = vi.fn(async (..._args: unknown[]) => ({}))
const setReaction = vi.fn(async (..._args: unknown[]) => ({}))
const sendNudge = vi.fn(async (..._args: unknown[]) => ({}))
const sendToContact = vi.fn(async (..._args: unknown[]) => ({ txHash: "0xtx" }))
const reportError = vi.fn()

const expense = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  groupId: GROUP_ID,
  payerTag: "alice",
  description: "Dinner",
  amount: usd(60),
  between: ROSTER,
  splitKind: "equal",
  recordedAt: NOW - 1000,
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

const chat = (over: Record<string, unknown> = {}) => ({
  messages: [],
  reactions: [],
  nudges: [],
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
/** The XMTP announce a resend goes through, and the bindings it resolves against. */
const announce = vi.fn(async (..._args: unknown[]) => ({ status: "sent" }))
const xmtpAddresses: { byTag: Record<string, string> } = { byTag: {} }
const addIfAbsent = vi.fn(async (..._args: unknown[]) => ({ inserted: false }))

vi.mock("@obsidion/front-core", async () => {
  const actual = await vi.importActual<typeof import("@obsidion/front-core")>(
    "@obsidion/front-core",
  )
  return {
    ...actual,
    useContactsDirectory: () => ({ contacts: [] }),
    getActiveNetworkId: () => "net",
    resolveAssetConstants: () => ({ DAI: { symbol: "zkUSD", decimals: 6 } }),
  }
})
vi.mock("../../../src/platform/session", () => ({
  session: () => ({
    requests: { all: async () => requests.rows, view: { subscribe: () => () => {} }, addIfAbsent },
  }),
}))
vi.mock("../../../src/platform/xmtp/xmtpLifecycle", () => ({
  getRequestBroadcaster: () => ({ announce }),
  getXmtpSender: () => null,
  getXmtpUiState: () => "leader",
  subscribeXmtpUiState: () => () => {},
  replayParkedRequests: async () => 0,
  XMTP_STATE_COPY: {},
}))
const outbox = { undelivered: new Set<string>() }
vi.mock("../../../src/features/group/messageOutbox", () => ({
  useUndelivered: () => outbox.undelivered,
  sendOrQueue: async () => [],
}))
vi.mock("../../../src/features/contacts/requestActions", () => ({
  resolveXmtpAddress: async (tag: string) => xmtpAddresses.byTag[tag] ?? null,
}))
vi.mock("../../../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("../../../src/errors/errorModal", () => ({ showReportableError: reportError }))
vi.mock("../../../src/ui/hooks", () => ({ useBack: () => () => {} }))
const layout = { phone: true }
vi.mock("../../../src/ui/usePhoneLayout", () => ({ usePhoneLayout: () => layout.phone }))
vi.mock("../../../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "me", address: "0xme" }),
}))
vi.mock("../../../src/features/contacts/contactPay", () => ({
  sendToContact: (...args: unknown[]) => sendToContact(...(args as [])),
}))
vi.mock("../../../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => ({
    account: { getAddress: () => ({ toString: () => "0xme" }) },
    tokenService: { tokenAddress: { toString: () => "0xtoken" } },
  }),
}))
// Group pots have their own suite.
vi.mock("../../../src/features/group/groupPot", () => ({
  useGroupPotList: () => groupPots.list,
  useGroupPots: () => new Map(),
  pickPot: (pots: { ended?: boolean }[]) => pots.find((p) => !p.ended) ?? pots[0],
  potTitle: (name: string) => (/\bpot$/i.test(name) ? name : `${name} pot`),
  GroupPotCard: () => <div className="ww-group-pot-stub" />,
  ProgressBar: () => null,
}))
vi.mock("../../../src/features/group/groupActions", () => ({
  ledgerStore: () => ({
    list: async () => ledgerState.view,
    listChat: async () => ledgerState.chat,
    listPots: async () => ledgerState.pots,
    subscribe: () => () => {},
  }),
  liveRound: () => roundState.value,
  addExpense: (...args: unknown[]) => addExpense(...(args as [])),
  voidExpense: (...args: unknown[]) => voidExpense(...(args as [])),
  proposeSettlement: (...args: unknown[]) => proposeSettlement(...(args as [])),
  announceSettledEdge: (...args: unknown[]) => announceSettledEdge(...(args as [])),
  sendMessage: (...args: unknown[]) => sendMessage(...(args as [])),
  setReaction: (...args: unknown[]) => setReaction(...(args as [])),
  sendNudge: (...args: unknown[]) => sendNudge(...(args as [])),
}))
vi.mock("@obsidion/web-ds", () => {
  const Button = ({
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
  )
  return {
    Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
    ScreenNavBar: ({
      title,
      subtitle,
      trailing,
    }: {
      title: string
      subtitle?: string
      trailing?: React.ReactNode
    }) => (
      <header>
        <h1>{title}</h1>
        <p>{subtitle}</p>
        {trailing}
      </header>
    ),
    PrimaryGradientButton: Button,
    HomeQuickActionsRow: ({
      actions,
    }: {
      actions: { title: string; onClick?: () => void; disabled?: boolean }[]
    }) => (
      <div>
        {actions.map((a) => (
          <Button key={a.title} title={a.title} onClick={a.onClick} isDisabled={a.disabled} />
        ))}
      </div>
    ),
    CopyableLinkRow: ({ url, onCopy }: { url: string; onCopy?: () => void }) => (
      <button aria-label="Copy" onClick={onCopy}>
        {url}
      </button>
    ),
    GlassCircleButton: ({
      ariaLabel,
      ariaExpanded,
      onClick,
      disabled,
    }: {
      ariaLabel?: string
      ariaExpanded?: boolean
      onClick?: () => void
      disabled?: boolean
    }) => (
      <button
        aria-label={ariaLabel}
        aria-expanded={ariaExpanded}
        disabled={disabled}
        onClick={onClick}
      />
    ),
    TextField: ({
      label,
      placeholder,
      value,
      onChange,
    }: {
      label?: string
      placeholder?: string
      value?: string
      onChange?: (v: string) => void
    }) => (
      <input
        aria-label={label ?? placeholder}
        value={value ?? ""}
        onChange={(e) => onChange?.(e.target.value)}
      />
    ),
    Icon: () => null,
    SheetDragHandle: () => null,
    GradientInitialAvatar: () => null,
    avatarColors: () => [],
    GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
    TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel?: string; onClick?: () => void }) => (
      <button aria-label={ariaLabel} onClick={onClick} />
    ),
  }
})

const { GroupChatRedirect, GroupScreen } = await import("../../../src/features/group/GroupScreen")
const { GroupSetupScreen } = await import("../../../src/features/group/GroupSetupScreen")
const { GroupSettleScreen } = await import("../../../src/features/group/GroupSettleScreen")
const { loadGroup, rememberGroup } = await import("../../../src/features/group/groupStore")
const { markChatSeen } = await import("../../../src/features/group/groupChatSeen")

let container: HTMLDivElement
let root: Root

const render = async (element: React.ReactElement, path: string, fragment = GROUP_ID) => {
  await act(async () => {
    root.render(<MemoryRouter initialEntries={[`${path}#${fragment}`]}>{element}</MemoryRouter>)
  })
}

const button = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label,
  )!

const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

const seed = (over: Record<string, unknown> = {}) => {
  for (const key of walletStorage.keys()) walletStorage.removeItem(key)
  rememberGroup(accountLocalStorage, {
    groupId: GROUP_ID,
    name: "Ski trip",
    members: ROSTER.map((tag) => ({ tag, signerPubkey: PUBKEY })),
    role: "created",
    openedAt: 1,
    ...over,
  })
}

const inviteRow = (tag: string, status: string, createdAt = NOW - 5 * 60_000) => ({
  id: `pot-invite-${GROUP_ID}-${tag}`,
  contactTag: tag,
  direction: "outgoing",
  status,
  createdAt,
  invite: "split-pot",
  potKind: "group",
})

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  for (const fn of [
    navigate,
    reportError,
    addExpense,
    voidExpense,
    proposeSettlement,
    announceSettledEdge,
    sendMessage,
    setReaction,
    sendNudge,
    sendToContact,
    announce,
    addIfAbsent,
  ])
    fn.mockClear()
  xmtpAddresses.byTag = {}
  ledgerState.view = ledger()
  ledgerState.chat = chat()
  ledgerState.pots = []
  groupPots.list = []
  roundState.value = undefined
  requests.rows = []
  layout.phone = true
  seed()
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("group home", () => {
  const home = () => render(<GroupScreen />, "/groups")

  it("turns away a group this device does not hold", async () => {
    await render(<GroupScreen />, "/groups", "1700000000-ffffff")
    expect(container.textContent).toContain("This group isn't on this device")
  })

  it("leads with the viewer's own position and who the group owes", async () => {
    ledgerState.view = ledger({ expenses: [expense()] })
    await home()
    expect(container.querySelector("h1")?.textContent).toBe("Ski trip")
    const hero = container.querySelector(".ww-pot-hero")!
    expect(hero.textContent).toContain("You owe")
    expect(hero.textContent).toContain("$20")
    expect(hero.textContent).toContain("@alice is owed $40 · 1 cost")
  })

  it("names a settled-up viewer rather than showing them a zero", async () => {
    await home()
    expect(container.querySelector(".ww-pot-hero")!.textContent).toContain("Settled up")
  })

  it("shows costs in the feed with the viewer's own share", async () => {
    ledgerState.view = ledger({ expenses: [expense()] })
    await home()
    expect(container.querySelector(".ww-group-feed")!.textContent).toContain("$60 · Dinner")
    expect(container.textContent).toContain("you owe $20")
  })

  it("offers no Remove on somebody else's cost", async () => {
    ledgerState.view = ledger({ expenses: [expense()] })
    await home()
    expect(button("Remove Dinner")).toBeUndefined()
  })

  it("retracts the viewer's own cost", async () => {
    ledgerState.view = ledger({ expenses: [expense({ recordedBy: "me" })] })
    await home()
    await act(async () => button("Remove Dinner").click())
    expect(voidExpense).toHaveBeenCalledOnce()
  })

  it("sets the viewer's own cost on the right with no avatar, Remove under it", async () => {
    ledgerState.view = ledger({ expenses: [expense({ payerTag: "me", recordedBy: "me" })] })
    await home()
    const item = container.querySelector(".ww-group-item")!
    expect(item.getAttribute("data-side")).toBe("right")
    expect(item.hasAttribute("data-lead")).toBe(false)
    expect(item.textContent).toContain("you paid")
    const remove = button("Remove Dinner")
    expect(remove.closest(".ww-group-row")).toBeNull()
    expect(remove.getAttribute("data-side")).toBe("right")
    expect(remove.textContent).toBe("Remove")
  })

  it("keeps a cost someone else paid on the left under their avatar", async () => {
    ledgerState.view = ledger({ expenses: [expense({ recordedBy: "me" })] })
    await home()
    const item = container.querySelector(".ww-group-item")!
    expect(item.getAttribute("data-side")).toBe("left")
    expect(item.hasAttribute("data-lead")).toBe(true)
    expect(button("Remove Dinner").getAttribute("data-side")).toBe("left")
  })

  it("says the balances do not add up rather than rendering nonsense", async () => {
    ledgerState.view = ledger({
      expenses: [expense({ payerTag: "mallory", between: ["mallory"] })],
    })
    await home()
    expect(container.textContent).toContain("These balances don't add up")
    expect(container.querySelector(".ww-pot-hero")!.textContent).toContain("Not adding up")
  })

  it("opens settle up on its own screen, with no separate chat", async () => {
    await home()
    await act(async () => button("Settle up").click())
    expect(navigate).toHaveBeenCalledWith(`/groups/settle#${GROUP_ID}`)
    const actions = [...container.querySelectorAll(".ww-group-actions .zkm-quick-action__caption")]
    expect(actions.map((a) => a.textContent)).toEqual(["Add a cost", "Settle up", "Members"])
  })

  describe("new messages", () => {
    const said = (id: string, sentBy: string, sentAt: number) => ({
      groupId: GROUP_ID,
      id,
      text: id,
      sentBy,
      sentAt,
      signature: "0x",
    })
    const dates = () =>
      [...container.querySelectorAll(".ww-group-feed > .ww-chat__date")].map((d) => d.textContent)

    it("marks where other members' messages since the last visit start", async () => {
      markChatSeen(accountLocalStorage, GROUP_ID, [], NOW - 1000)
      ledgerState.chat = chat({
        messages: [said("old", "alice", NOW - 2000), said("a", "alice", NOW - 500)],
      })
      await home()
      const text = container.querySelector(".ww-group-feed")!.textContent!
      expect(dates()).toEqual(["Today", "New"])
      expect(text.indexOf("old")).toBeLessThan(text.indexOf("New"))
      expect(text.indexOf("New")).toBeLessThan(text.lastIndexOf("a"))
    })

    it("marks nothing for the viewer's own messages, or on a first visit", async () => {
      markChatSeen(accountLocalStorage, GROUP_ID, [], NOW - 1000)
      ledgerState.chat = chat({ messages: [said("mine", "me", NOW)] })
      await home()
      expect(dates()).toEqual(["Today"])
    })

    it("clears once the group has been open", async () => {
      ledgerState.chat = chat({ messages: [said("a", "alice", NOW + 60_000)] })
      markChatSeen(accountLocalStorage, GROUP_ID, [], NOW - 1000)
      await home()
      expect(dates()).toContain("New")
      await act(async () => root.unmount())
      root = createRoot(container)
      await home()
      expect(dates()).not.toContain("New")
    })
  })

  it("adds a cost only once every device would accept it", async () => {
    await home()
    await act(async () => button("Add a cost").click())
    expect(container.querySelector('[role="dialog"]')).toBeTruthy()
    expect(button("Add to the tab").disabled).toBe(true)
    await type(container.querySelector<HTMLInputElement>('input[aria-label="Amount"]')!, "60")
    await type(container.querySelector<HTMLInputElement>('input[aria-label="What for"]')!, "Dinner")
    expect(button("Add to the tab").disabled).toBe(false)
    await act(async () => button("Add to the tab").click())
    expect(addExpense).toHaveBeenCalledOnce()
  })

  it("fills every split in and carries it across modes", async () => {
    await home()
    await act(async () => button("Add a cost").click())
    await type(container.querySelector<HTMLInputElement>('input[aria-label="Amount"]')!, "60")
    expect(container.textContent).toContain("You$20.00@alice$20.00@bob$20.00")
    await act(async () => button("Amounts").click())
    const amounts = () =>
      [...container.querySelectorAll<HTMLInputElement>('input[aria-label="0.00"]')].map(
        (i) => i.value,
      )
    expect(amounts()).toEqual(["20.00", "20.00", "20.00"])
    await type(container.querySelector<HTMLInputElement>('input[aria-label="0.00"]')!, "30")
    expect(amounts()).toEqual(["30", "15.00", "15.00"])
    await act(async () => button("Shares").click())
    const shares = [...container.querySelectorAll<HTMLInputElement>('input[aria-label="1"]')]
    expect(shares.map((i) => i.value)).toEqual(["2", "1", "1"])
    expect(container.textContent).toContain("You$30.00@alice$15.00@bob$15.00")
  })

  it("lists every member's balance under Members", async () => {
    ledgerState.view = ledger({ expenses: [expense()] })
    await home()
    await act(async () => button("Members").click())
    expect(container.textContent).toContain("is owed $40")
  })

  describe("leaving", () => {
    const sheet = () => container.querySelector(".ww-group-leave")
    const openSheet = async () => {
      await home()
      await act(async () => button("Group settings").click())
    }

    it("names what the viewer owes and holds in the pot before they leave", async () => {
      ledgerState.view = ledger({ expenses: [expense()] })
      groupPots.list = [
        {
          fragment: "frag",
          name: "Flights",
          mine: usd(250),
          ended: false,
          proposals: [],
          events: [],
        },
      ]
      await openSheet()
      expect(sheet()!.querySelector("h2")?.textContent).toBe("Leave Ski trip?")
      expect(sheet()!.textContent).toContain(
        "You still owe $20.00 on the tab. Settle up first, or leave and it stays on the tab for the others.",
      )
      const lines = [...sheet()!.querySelectorAll(".ww-group-leave__lines > span")]
      expect(lines.map((l) => l.textContent)).toEqual([
        "Ski trip goes from this device",
        "The others see that you left",
        "Your $250 in Flights pot stays yours: it pays out to you with everyone else's",
      ])
      await act(async () => button("Settle up first").click())
      expect(navigate).toHaveBeenCalledWith(`/groups/settle#${GROUP_ID}`)
      expect(sendMessage).not.toHaveBeenCalled()
    })

    it("says what the viewer is owed", async () => {
      ledgerState.view = ledger({ expenses: [expense({ payerTag: "me" })] })
      await openSheet()
      expect(sheet()!.textContent).toContain("You are still owed $40.00 on the tab.")
    })

    it("offers only Leave group when the viewer is square and holds nothing in a pot", async () => {
      await openSheet()
      expect(sheet()!.querySelector(".ww-group-leave__note")).toBeNull()
      expect(sheet()!.textContent).not.toContain("stays yours")
      expect(button("Settle up first")).toBeUndefined()
    })

    it("tells the others in the chat, then drops the group from this device", async () => {
      await openSheet()
      await act(async () => button("Leave group").click())
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({ groupId: GROUP_ID }),
        "me",
        "Left the group",
      )
      expect(loadGroup(accountLocalStorage, GROUP_ID)).toBeNull()
      expect(navigate).toHaveBeenCalledWith("/pots", { replace: true })
    })

    it("stays in the group when the line cannot be signed", async () => {
      sendMessage.mockRejectedValueOnce(new Error("wallet is locked"))
      await openSheet()
      await act(async () => button("Leave group").click())
      expect(reportError).toHaveBeenCalledOnce()
      expect(loadGroup(accountLocalStorage, GROUP_ID)).not.toBeNull()
      expect(navigate).not.toHaveBeenCalledWith("/pots", { replace: true })
      expect(sheet()).toBeTruthy()
    })
  })

  it("keeps the same single column on a wide screen", async () => {
    layout.phone = false
    ledgerState.view = ledger({ expenses: [expense()] })
    await home()
    expect(container.querySelector("h1")?.textContent).toBe("Ski trip")
    expect(container.querySelector(".ww-pot-hero")!.textContent).toContain("You owe")
    expect(container.textContent).toContain("$60 · Dinner")
    expect(container.querySelector('input[aria-label="Message the group"]')).toBeTruthy()
    await act(async () => button("Members").click())
    expect(container.textContent).toContain("is owed $40")
  })

  it("lands an old chat link on the group home", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/groups/chat#${GROUP_ID}`]}>
          <Routes>
            <Route path="/groups/chat" element={<GroupChatRedirect />} />
            <Route path="/groups" element={<GroupScreen />} />
          </Routes>
        </MemoryRouter>,
      )
    })
    expect(container.querySelector("h1")?.textContent).toBe("Ski trip")
    expect(container.querySelector('input[aria-label="Message the group"]')).toBeTruthy()
  })

  it("holds no invite controls", async () => {
    seed({ members: [{ tag: "me", signerPubkey: PUBKEY }, { tag: "alice" }] })
    await home()
    expect(container.textContent).toContain(
      "Waiting on @alice to join. Nothing they add counts until they do.",
    )
    expect(button("Resend")).toBeUndefined()
  })

  it("names who has not joined, under the pot", async () => {
    seed({ members: [{ tag: "me", signerPubkey: PUBKEY }, { tag: "alice" }, { tag: "bob" }] })
    await home()
    const wait = container.querySelector(".ww-group-pot-stub + .ww-group-wait")
    expect(wait?.textContent).toContain("Waiting on @alice and @bob to join")
  })

  it("says nothing about joining once everyone has", async () => {
    await home()
    expect(container.textContent).not.toContain("Waiting on")
  })

  it("sends the creator to setup while members are still joining", async () => {
    seed({ openedAt: undefined })
    requests.rows = [inviteRow("alice", "accepted"), inviteRow("bob", "pending")]
    await home()
    expect(navigate).toHaveBeenCalledWith(`/groups/setup#${GROUP_ID}`, { replace: true })
  })

  it("never sends an invited member to setup", async () => {
    seed({ openedAt: undefined, role: "joined" })
    await home()
    expect(navigate).not.toHaveBeenCalled()
  })
})

describe("group setup", () => {
  const setup = async () => {
    seed({ openedAt: undefined })
    await render(<GroupSetupScreen />, "/groups/setup")
  }

  it("counts who has joined and offers a resend to who has not", async () => {
    requests.rows = [inviteRow("alice", "accepted"), inviteRow("bob", "pending")]
    await setup()
    expect(container.textContent).toContain("2 of 3 have joined")
    expect(container.textContent).toContain("Invite sent 5m ago")
    expect(container.querySelectorAll("button")).toSatisfy(
      (buttons: NodeListOf<Element>) =>
        [...buttons].filter((b) => b.textContent === "Resend").length === 1,
    )
  })

  it("re-announces the same invite rather than minting a second row", async () => {
    requests.rows = [inviteRow("alice", "accepted"), inviteRow("bob", "pending")]
    xmtpAddresses.byTag.bob = "0xbob"
    await setup()
    await act(async () => button("Resend").click())
    expect(announce).toHaveBeenCalledTimes(1)
    expect(announce.mock.calls[0]![0]).toMatchObject({
      requestId: `pot-invite-${GROUP_ID}-bob`,
      potKind: "group",
    })
    expect(button("Sent").disabled).toBe(true)
  })

  it("names the stale-binding case rather than blaming the send", async () => {
    requests.rows = [inviteRow("alice", "accepted"), inviteRow("bob", "pending")]
    await setup()
    await act(async () => button("Resend").click())
    expect(announce).not.toHaveBeenCalled()
    expect(container.textContent).toContain("No messaging address")
  })

  it("opens the group on demand", async () => {
    requests.rows = [inviteRow("alice", "pending"), inviteRow("bob", "pending")]
    await setup()
    await act(async () => button("Open the group").click())
    expect(loadGroup(accountLocalStorage, GROUP_ID)?.openedAt).toBeTypeOf("number")
    expect(navigate).toHaveBeenCalledWith(`/groups#${GROUP_ID}`, { replace: true })
  })

  it("opens on its own once everyone has joined", async () => {
    requests.rows = [inviteRow("alice", "accepted"), inviteRow("bob", "accepted")]
    await setup()
    expect(loadGroup(accountLocalStorage, GROUP_ID)?.openedAt).toBeTypeOf("number")
    expect(navigate).toHaveBeenCalledWith(`/groups#${GROUP_ID}`, { replace: true })
  })

  it("hands out the join link", async () => {
    const writeText = vi.fn(async (_text: string) => {})
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    requests.rows = [inviteRow("alice", "pending"), inviteRow("bob", "pending")]
    await setup()
    await act(async () => button("Copy").click())
    expect(writeText.mock.calls[0]![0]).toMatch(/\/groups#g1\./)
  })
})

describe("settle up", () => {
  const settle = () => render(<GroupSettleScreen />, "/groups/settle")

  it("says what the viewer owes, to whom and for what, then proposes and pays", async () => {
    ledgerState.view = ledger({ expenses: [expense()] })
    await settle()
    expect(container.textContent).toContain("You owe")
    expect(container.textContent).toContain("to @alice for dinner")
    await act(async () => button("Pay @alice $20").click())
    expect(proposeSettlement).toHaveBeenCalledOnce()
    expect(sendToContact.mock.calls[0]![1]).toMatchObject({ tag: "alice", amountDisplay: "20" })
    expect(announceSettledEdge.mock.calls[0]![2]).toMatchObject({
      round: "0xproposed",
      toTag: "alice",
      amount: usd(20),
      txHash: "0xtx",
    })
  })

  it("pays into a round already under way without proposing another", async () => {
    const edges = [
      { fromTag: "me", toTag: "alice", amount: usd(20) },
      { fromTag: "bob", toTag: "alice", amount: usd(20) },
    ]
    ledgerState.view = ledger({ expenses: [expense()] })
    roundState.value = { round: { round: "0xr1", proposedBy: "alice", edges }, edges: [] }
    await settle()
    await act(async () => button("Pay @alice $20").click())
    expect(proposeSettlement).not.toHaveBeenCalled()
    expect(announceSettledEdge.mock.calls[0]![2]).toMatchObject({ round: "0xr1" })
  })

  it("tracks the round edge by edge once someone has paid", async () => {
    const edges = [
      { fromTag: "me", toTag: "alice", amount: usd(20) },
      { fromTag: "bob", toTag: "alice", amount: usd(20) },
    ]
    ledgerState.view = ledger({
      expenses: [expense()],
      settled: [{ ...edges[0], round: "0xr1", txHash: "0xtx", groupId: GROUP_ID }],
    })
    roundState.value = { round: { round: "0xr1", proposedBy: "alice", edges }, edges: [] }
    await settle()
    expect(container.textContent).toContain("1 of 2 paid")
    expect(container.textContent).toContain("You to @alice · $20")
    expect(container.textContent).toContain("Waiting")
    expect(button("Pay @alice $20")).toBeUndefined()
  })

  it("lets a viewer who is owed nudge everyone who owes them", async () => {
    ledgerState.view = ledger({ expenses: [expense({ payerTag: "me" })] })
    await settle()
    expect(container.textContent).toContain("You're owed")
    expect(container.textContent).toContain("@alice owes you $20")
    await act(async () => button("Nudge everyone").click())
    expect(sendNudge.mock.calls.map((c) => c[2])).toEqual(["alice", "bob"])
    expect(button("Nudged")).toBeTruthy()
  })

  it("nudges one member from their row", async () => {
    ledgerState.view = ledger({ expenses: [expense()] })
    await settle()
    expect(container.textContent).toContain("@bob owes @alice $20")
    await act(async () => button("Nudge").click())
    expect(sendNudge.mock.calls[0]!.slice(2)).toEqual(["bob", usd(20)])
  })

  it("refuses a round that does not match this device's ledger", async () => {
    ledgerState.view = ledger({ expenses: [expense()] })
    roundState.value = {
      round: { round: "0xr1", proposedBy: "alice", edges: [] },
      refusal: "settlement edges do not match the ledger",
    }
    await settle()
    expect(container.textContent).toContain(
      "@alice proposed a settle up that doesn't match this group's costs",
    )
    expect(container.textContent).toContain("Nothing has been accepted")
  })
})

describe("group feed", () => {
  const open = () => render(<GroupScreen />, "/groups")
  const message = (over: Record<string, unknown> = {}) => ({
    groupId: GROUP_ID,
    id: "m1",
    text: "Dinner was great",
    sentBy: "alice",
    sentAt: NOW - 500,
    signature: "0x",
    ...over,
  })

  it("puts messages, costs and nudges in one feed, the viewer's own on the right", async () => {
    ledgerState.view = ledger({ expenses: [expense()] })
    ledgerState.chat = chat({
      messages: [message(), message({ id: "m2", text: "Paid you back", sentBy: "me" })],
      nudges: [
        {
          groupId: GROUP_ID,
          id: "n1",
          fromTag: "alice",
          toTag: "me",
          nudgedAt: NOW,
          signature: "0x",
        },
      ],
    })
    await open()
    expect(container.textContent).toContain("Today")
    expect(container.textContent).toContain("$60 · Dinner")
    expect(container.textContent).toContain("you owe $20")
    expect(container.textContent).toContain("@alice nudged you")
    const sides = [...container.querySelectorAll(".ww-bubble")].map((b) =>
      b.getAttribute("data-side"),
    )
    expect(sides).toEqual(["left", "right"])
  })

  it("marks the viewer's own message until every member has it", async () => {
    ledgerState.chat = chat({
      messages: [message({ id: "m2", sentBy: "me", signature: "0xmine" })],
    })
    outbox.undelivered = new Set(["0xmine"])
    await open()
    expect(container.textContent).toContain("Not delivered yet")
    outbox.undelivered = new Set()
  })

  it("sends what the viewer types, and nothing when it is empty", async () => {
    await open()
    expect(button("Send").disabled).toBe(true)
    await type(
      container.querySelector<HTMLInputElement>('input[aria-label="Message the group"]')!,
      "hi all",
    )
    await act(async () => button("Send").click())
    expect(sendMessage.mock.calls[0]![2]).toBe("hi all")
  })

  it("takes back the viewer's own reaction, and offers one only to a viewer without", async () => {
    ledgerState.chat = chat({
      messages: [message()],
      reactions: [
        {
          groupId: GROUP_ID,
          targetId: "m1",
          symbol: "heart",
          action: "add",
          reactedBy: "me",
          reactedAt: NOW,
          signature: "0x",
        },
      ],
    })
    await open()
    expect(container.querySelector('[aria-label="Add a reaction"]')).toBeNull()
    await act(async () => button("heart 1").click())
    expect(setReaction.mock.calls[0]!.slice(2)).toEqual(["m1", "heart", "remove"])
  })

  it("opens the reaction picker when an item is tapped", async () => {
    ledgerState.chat = chat({ messages: [message()] })
    await open()
    expect(container.querySelector('[aria-label="React heart"]')).toBeNull()
    await act(async () => container.querySelector<HTMLElement>(".ww-bubble__memo")!.click())
    await act(async () => button("React heart").click())
    expect(setReaction.mock.calls[0]!.slice(2)).toEqual(["m1", "heart", "add"])
  })

  const potEvent = (over: Record<string, unknown>) => ({
    fragment: "frag",
    name: "Flights",
    ...over,
  })
  const flights = (over: Record<string, unknown> = {}) => ({
    fragment: "frag",
    ended: false,
    need: 2,
    path: "/pots/pot#frag",
    proposals: [],
    events: [],
    ...over,
  })

  it("says when a pot started and who added what, in time order", async () => {
    ledgerState.chat = chat({ messages: [message({ sentAt: NOW - 3000 })] })
    groupPots.list = [
      flights({
        events: [
          potEvent({
            kind: "started",
            key: "s",
            at: NOW - 4000,
            by: "me",
            goal: usd(2000),
          }),
          potEvent({ kind: "add", key: "a", at: NOW - 2000, tag: "bob", amount: usd(300) }),
        ],
      }),
    ]
    await open()
    const text = container.querySelector(".ww-group-feed")!.textContent!
    expect(text).toContain("You started Flights pot · goal $2,000")
    expect(text).toContain("@bob added $300 to Flights")
    expect(text.indexOf("started Flights")).toBeLessThan(text.indexOf("Dinner was great"))
    expect(text.indexOf("Dinner was great")).toBeLessThan(text.indexOf("@bob added"))
    await act(async () => button("@bob added $300 to Flights").click())
    expect(navigate).toHaveBeenCalledWith("/pots/pot#frag")
  })

  it("says what a pot paid and how it ended", async () => {
    groupPots.list = [
      flights({
        ended: true,
        events: [
          potEvent({ kind: "approved", key: "p", at: NOW - 2000, label: "Pay @bob $5" }),
          potEvent({ kind: "ended", key: "e", at: NOW - 1000, ended: "closed" }),
        ],
      }),
    ]
    await open()
    const text = container.querySelector(".ww-group-feed")!.textContent!
    expect(text).toContain("Pay @bob $5 from Flights pot · approved")
    expect(text).toContain("Flights pot paid out")
  })

  it("weaves the open pot's proposals into the feed, ready to approve", async () => {
    ledgerState.chat = chat({ messages: [message({ sentAt: NOW - 3000 })] })
    groupPots.list = [
      flights({
        proposals: [
          {
            hash: "0xpay",
            label: "Pay @bob $5.00",
            by: "@alice",
            approvals: 1,
            mine: false,
            proposedAt: NOW - 1000,
          },
        ],
      }),
      flights({ fragment: "old", ended: true, path: "/pots/pot#old" }),
    ]
    await open()
    const text = container.textContent ?? ""
    expect(text.indexOf("Dinner was great")).toBeLessThan(text.indexOf("Pay @bob $5.00"))
    expect(text).toContain("1 of 2")
    await act(async () => button("Approve").click())
    expect(navigate).toHaveBeenCalledWith("/pots/pot#frag", { state: { proposal: "0xpay" } })
  })

  it("reacts to a proposal like any other item", async () => {
    groupPots.list = [
      flights({
        proposals: [
          {
            hash: "0xpay",
            label: "Pay @bob $5.00",
            by: "@alice",
            approvals: 1,
            mine: true,
            proposedAt: NOW,
          },
        ],
      }),
    ]
    await open()
    expect(container.textContent).toContain("Approved")
    await act(async () => button("Add a reaction").click())
    await act(async () => button("React thumbs").click())
    expect(setReaction.mock.calls[0]!.slice(2)).toEqual(["0xpay", "thumbs", "add"])
  })

  it("adds a cost from the composer", async () => {
    await open()
    await act(async () => button("Add a cost or proposal").click())
    const menuItem = [
      ...container.querySelectorAll<HTMLButtonElement>(
        ".ww-group-composer .ww-links__actions button",
      ),
    ].find((b) => b.textContent === "Add a cost")!
    await act(async () => menuItem.click())
    expect(button("Add to the tab")).toBeTruthy()
    expect(container.querySelector(".ww-group-composer .ww-links__actions")).toBeNull()
  })

  it("opens the + menu in the composer and closes it on a second tap, a choice or Escape", async () => {
    await open()
    const plus = button("Add a cost or proposal")
    const menu = () => container.querySelector(".ww-group-composer .ww-links__actions")
    expect(plus.getAttribute("aria-expanded")).toBe("false")
    await act(async () => plus.click())
    expect(plus.getAttribute("aria-expanded")).toBe("true")
    expect([...menu()!.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Add a cost",
      "Start a pot",
    ])
    await act(async () => plus.click())
    expect(menu()).toBeNull()
    await act(async () => plus.click())
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    })
    expect(menu()).toBeNull()
    await act(async () => plus.click())
    await act(async () => button("Start a pot").click())
    expect(navigate).toHaveBeenCalledWith(`/groups/pot#${GROUP_ID}`)
    expect(menu()).toBeNull()
  })

  it("offers Propose in the + menu while a pot is open", async () => {
    groupPots.list = [flights()]
    await open()
    await act(async () => button("Add a cost or proposal").click())
    await act(async () => button("Propose").click())
    expect(navigate).toHaveBeenCalledWith("/pots/pot#frag", { state: { potScreen: "propose" } })
  })

  it("wraps a long unbroken message inside its bubble", async () => {
    ledgerState.chat = chat({ messages: [message({ text: "x".repeat(400) })] })
    await open()
    const memo = container.querySelector(".ww-bubble .ww-bubble__memo")!
    expect(memo.textContent).toBe("x".repeat(400))
    const css = readFileSync("src/ui/shell.css", "utf8")
    expect(css).toMatch(/\.ww-bubble__memo \{[^}]*overflow-wrap: anywhere/)
    expect(css).toMatch(/\.ww-group-row > \.ww-links__text \{[^}]*overflow-wrap: anywhere/)
  })
})
