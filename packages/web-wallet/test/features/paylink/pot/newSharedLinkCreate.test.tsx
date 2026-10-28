/** The pot create surface: the form's choices ride the draft into the pot; while invites are out
 *  the "Just me" box takes over the approval stepper, which stays put rather than vanishing under
 *  the pointer. A pot cannot start until at least two members have delivered a signing key, so who
 *  is seated and who is left out is checked. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { walletStorage } from "../../../../src/platform/storage/walletStorage"

const requestRows: { rows: unknown[] } = { rows: [] }
/** Contacts the picker offers, and the pot keys published beside names. */
const picker = vi.hoisted(() => ({ rows: [] as { tag: string; name: string; address: string }[] }))
const published = vi.hoisted(() => ({
  keys: {} as Record<string, { l2Address: string; pubkey: string }>,
}))
const publishedPotKeys = vi.hoisted(() =>
  vi.fn(async (tags: string[]) =>
    Object.fromEntries(tags.filter((t) => published.keys[t]).map((t) => [t, published.keys[t]!])),
  ),
)
const created = {
  url: "https://w/link#frag",
  fragment: "frag",
  amount: "0",
  status: "unclaimed",
  flavor: "split",
}
const createSplitLink = vi.fn(async (..._args: unknown[]) => created)
/** What the announce reports back per member, keyed by tag; anything unnamed comes back delivered. */
const inviteResults: { byTag: Record<string, { delivered: boolean; reason?: string }> } = {
  byTag: {},
}
const sendPotInvites = vi.fn(
  async (_draftId: string, members: { tag: string; name: string }[], ..._rest: unknown[]) =>
    members.map((m) => ({
      tag: m.tag,
      name: m.name,
      ...(inviteResults.byTag[m.tag] ?? { delivered: true }),
    })),
)

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}))
vi.mock("@aztec-labs/stdlib/aztec-address", () => ({
  AztecAddress: { fromStringUnsafe: (v: string) => ({ address: v }) },
}))
// Stated rather than re-exported: the real module reaches @obsidion/sdk, which this suite mocks
// down to a single export.
vi.mock("../../../../src/platform/session", () => ({
  session: () => ({
    requests: {
      all: async () => requestRows.rows,
      view: { subscribe: () => () => {} },
      cancel: async () => ({ applied: true }),
      remove: async () => {},
      addIfAbsent: async () => ({ inserted: true }),
    },
  }),
}))
vi.mock("@obsidion/front-core", () => ({
  getActiveNetworkId: () => "net",
  money: (v: bigint) => String(v),
  POT_NAME_MAX_BYTES: 48,
  sanitizePotName: (v: unknown) =>
    typeof v === "string" && v.trim() !== "" ? v.trim() : undefined,

  resolveAssetConstants: () => ({ DAI: { symbol: "zkUSD", decimals: 6 } }),
  useContactsDirectory: () => ({ contacts: [], refresh: async () => {} }),
  potInviteRequestId: (draftId: string, tag: string) => `pot-invite-${draftId}-${tag}`,
  potLinkRequestId: (draftId: string) => `pot-link-${draftId}`,
  parsePotInviteRequestId: (id: string) => {
    const match = /^pot-invite-([0-9]+-[a-z0-9]+)-(.+)$/.exec(id)
    return match ? { draftId: match[1]!, tag: match[2]! } : null
  },
  parsePotLinkRequestId: (id: string) =>
    id.startsWith("pot-link-") ? id.slice("pot-link-".length) || null : null,
}))
vi.mock("@obsidion/sdk", () => ({ decodePotPubkey: (v: string) => ({ key: v }) }))
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: string }) => (
    <div>
      {label}: {value}
    </div>
  ),
  CopyableLinkRow: () => null,
  ScreenNavBar: ({ title, subtitle }: { title: string; subtitle?: string }) => (
    <header>
      <h1>{title}</h1>
      <p>{subtitle}</p>
    </header>
  ),
  TopNavIconButton: () => null,
  GradientToggle: ({ isOn, onChange }: { isOn: boolean; onChange?: (on: boolean) => void }) => (
    <button role="switch" aria-checked={isOn} onClick={() => onChange?.(!isOn)}>
      toggle
    </button>
  ),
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
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  TextField: ({ label }: { label?: string }) => <input aria-label={label} />,
}))
vi.mock("../../../../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../../../../src/lib/analytics", () => ({ failureCode: () => "x", fireEvent: vi.fn() }))
vi.mock("../../../../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("../../../../src/platform/xmtp/xmtpLifecycle", () => ({
  getRequestBroadcaster: () => null,
  getXmtpSenderAddress: () => null,
}))
vi.mock("../../../../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "creator" }),
}))
vi.mock("../../../../src/features/contacts/ContactPicker", () => ({
  ContactPicker: ({ onPick }: { onPick: (row: unknown) => void }) => (
    <>
      {picker.rows.map((row) => (
        <button key={row.tag} onClick={() => onPick(row)}>
          Pick {row.tag}
        </button>
      ))}
    </>
  ),
}))
vi.mock("../../../../src/features/contacts/registryResolution", () => ({
  verifyTag: vi.fn(),
  publishedPotKeys,
}))
vi.mock("../../../../src/features/contacts/requestActions", () => ({
  ownPotSigningPubkey: vi.fn(),
  resolveXmtpAddress: vi.fn(),
}))
vi.mock("../../../../src/features/paylink/sponsoredPaylink", () => ({ hasPendingDeposits: () => false }))
vi.mock("../../../../src/features/paylink/linkRecords", () => ({ rememberLink: vi.fn() }))
vi.mock("../../../../src/features/paylink/splitLink", () => ({ createSplitLink }))
vi.mock("../../../../src/features/paylink/NewPotForm", () => ({
  potDateLabel: () => "1 Dec",
  NewPotForm: ({
    children,
    roster,
    submitLabel,
    disabled,
    onSubmit,
  }: {
    children?: React.ReactNode
    roster?: React.ReactNode
    submitLabel?: string
    disabled?: boolean
    onSubmit: (name: string | undefined, settings: Record<string, unknown>) => void
  }) => (
    <div>
      {roster}
      {children}
      <span data-submit-label>{submitLabel}</span>
      <button
        disabled={disabled}
        onClick={() =>
          onSubmit("Ski trip", {
            mode: "multisig",
            threshold: 2,
            goal: 2_000_000_000n,
            refundIfMissed: false,
            savings: true,
          })
        }
      >
        Submit form
      </button>
    </div>
  ),
}))
vi.mock("../../../../src/features/paylink/splitShare", () => ({
  sendPotInvites,
  sharePotWithMembers: vi.fn(async () => []),
}))
vi.mock("../../../../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => ({
    account: { getAddress: () => ({ toString: () => "0xa" }) },
    tokenService: { tokenAddress: { toString: () => "0xtoken" } },
  }),
}))
vi.mock("../../../../src/features/paylink/PotComposers", () => ({
  CopyField: ({ text }: { text: string }) => <span>{text}</span>,
}))
vi.mock("../../../../src/features/group/groupPot", () => ({ ProgressBar: () => null }))
vi.mock("../../../../src/features/group/messageOutbox", () => ({ sendOrQueue: vi.fn() }))
vi.mock("../../../../src/ui/usePhoneLayout", () => ({ usePhoneLayout: () => true }))
vi.mock("../../../../src/ui/StageProgress", () => ({ StageProgress: () => null }))
vi.mock("../../../../src/ui/hooks", () => ({
  useBack: () => () => {},
  useCopy: () => ({ copied: false, copy: vi.fn() }),
}))
vi.mock("../../../../src/ui/format", () => ({
  usd: (n: number) => `$${n}`,
  usdAtomic: (v: bigint) => `$${Number(v) / 1e6}`,
}))

const { NewSplitLinkScreen } = await import("../../../../src/features/paylink/NewSplitLinkScreen")

describe("NewSplitLinkScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <NewSplitLinkScreen />
        </MemoryRouter>,
      )
    })
  }

  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!
  const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]')!

  /** The waiting-roster row for one member, addressed by the name it leads with. */
  const rowFor = (who: string) =>
    [...container.querySelectorAll(".ww-pot-row")].find((row) =>
      row.querySelector(".ww-pot-row__who")?.textContent?.includes(who),
    )

  // The Remove control is an icon button with an aria-label; the resend is the one carrying text.
  const resendFor = (who: string) =>
    [...(rowFor(who)?.querySelectorAll("button") ?? [])].find(
      (b) => !b.getAttribute("aria-label")?.startsWith("Remove"),
    )
  const stepper = (label: string) =>
    container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    for (const key of walletStorage.keys()) walletStorage.removeItem(key)
    requestRows.rows = []
    createSplitLink.mockClear()
    sendPotInvites.mockClear()
    inviteResults.byTag = {}
    picker.rows = []
    published.keys = {}
    publishedPotKeys.mockClear()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  const DRAFT_ID = "1700000000-ab12cd"

  const seedDraft = (over: Record<string, unknown> = {}) =>
    walletStorage.setItem(
      "obsidion.pot-draft",
      JSON.stringify({
        draftId: DRAFT_ID,
        members: [
          { tag: "bob", name: "Bob", address: "0xb" },
          { tag: "carol", name: "Carol", address: "0xc" },
        ],
        mode: "multisig",
        threshold: 2,
        seedAmount: "",
        createdAt: 1,
        name: "Ski trip",
        ...over,
      }),
    )

  const joinRow = (tag: string, joined: boolean) => ({
    id: `pot-invite-${DRAFT_ID}-${tag}`,
    contactTag: tag,
    direction: "outgoing",
    status: joined ? "accepted" : "pending",
    createdAt: 2,
    invite: "split-pot",
    ...(joined ? { signingPubkey: `0x${"11".repeat(64)}` } : {}),
  })

  it("heads the pot surface, with no flavor to choose", async () => {
    await render()
    expect(container.querySelector("h1")?.textContent).toBe("New pot")
    expect(container.textContent).not.toContain("Group")
  })

  it("keeps the form's goal and savings on the draft and creates the pot with them", async () => {
    await render()
    await act(async () => button("Submit form").click())
    expect(container.textContent).toContain("The pot starts as soon as everyone is in")
    const draft = JSON.parse(walletStorage.getItem("obsidion.pot-draft")!)
    expect(draft.settings).toEqual({ goal: "2000000000", refundIfMissed: false, savings: true })
    expect(draft.name).toBe("Ski trip")

    requestRows.rows = [joinRow("bob", true)]
    seedDraft({ settings: draft.settings, members: [{ tag: "bob", name: "Bob", address: "0xb" }] })
    await act(async () => root.unmount())
    root = createRoot(container)
    await render()
    await act(async () => {})
    expect(createSplitLink).toHaveBeenCalledOnce()
    expect(createSplitLink.mock.calls[0]![2]).toEqual({
      mode: "multisig",
      threshold: 2,
      goal: 2_000_000_000n,
      refundIfMissed: false,
      savings: true,
    })
  })

  describe("starting without everyone", () => {
    it("offers no start while nobody has joined", async () => {
      seedDraft()
      requestRows.rows = [joinRow("bob", false), joinRow("carol", false)]
      await render()
      expect(container.textContent).toContain("You can still edit members while invites are out")
      expect(
        [...container.querySelectorAll("button")].some((b) => b.textContent?.includes("Start")),
      ).toBe(false)
      expect(createSplitLink).not.toHaveBeenCalled()
    })

    it("seats exactly the members who joined and names the ones left out", async () => {
      seedDraft()
      requestRows.rows = [joinRow("bob", true), joinRow("carol", false)]
      await render()
      // Two seatable members is the contract's minimum, so this can start without the rest.
      expect(container.textContent).toContain("The pot starts when @carol joins")
      await act(async () => button("Start without them").click())
      expect(container.textContent).toContain("@carol has not joined")
      expect(container.textContent).toContain("leaves them out for good")
      expect(container.textContent).toContain("You + Bob")
      await act(async () => button("Create pot").click())
      expect(createSplitLink).toHaveBeenCalledOnce()
      const roster = createSplitLink.mock.calls[0]![1] as { memberTags: string[]; name?: string }
      expect(roster).toBeDefined()
      expect(roster.memberTags).toEqual(["creator", "bob"])
      // The draft's name rides through to the created link.
      expect(roster.name).toBe("Ski trip")
    })

    it("offers Resend to anyone outstanding, whatever the first send reported", async () => {
      seedDraft()
      requestRows.rows = [joinRow("bob", false), joinRow("carol", false)]
      await render()
      // Neither send failed. A delivery can still not arrive, so the action is offered anyway.
      expect(resendFor("Bob")?.textContent).toBe("Resend")
      expect(resendFor("Carol")?.textContent).toBe("Resend")
    })

    it("never offers Resend to a member who has joined", async () => {
      seedDraft()
      requestRows.rows = [joinRow("bob", true), joinRow("carol", false)]
      await render()
      expect(rowFor("Bob")?.textContent).toContain("Joined")
      expect(resendFor("Bob")).toBeUndefined()
      expect(resendFor("Carol")).toBeDefined()
    })

    it("re-announces the same invite and reports what came back", async () => {
      seedDraft()
      requestRows.rows = [joinRow("bob", false)]
      await render()
      inviteResults.byTag.bob = { delivered: false, reason: "failed" }
      await act(async () => resendFor("Bob")!.click())

      expect(sendPotInvites).toHaveBeenCalledTimes(1)
      expect(sendPotInvites.mock.calls[0]![0]).toBe(DRAFT_ID)
      expect(sendPotInvites.mock.calls[0]![1]).toEqual([
        { tag: "bob", name: "Bob", address: "0xb" },
      ])
      expect(rowFor("Bob")?.textContent).toContain("Not delivered")
    })

    it("names the stale-binding case rather than blaming the send", async () => {
      seedDraft()
      requestRows.rows = [joinRow("bob", false)]
      await render()
      inviteResults.byTag.bob = { delivered: false, reason: "unreachable" }
      await act(async () => resendFor("Bob")!.click())

      expect(rowFor("Bob")?.textContent).toContain("No messaging address")
    })

    it("disables Resend after one, so an impatient second tap cannot double it", async () => {
      seedDraft()
      requestRows.rows = [joinRow("bob", false)]
      await render()
      await act(async () => resendFor("Bob")!.click())

      expect(resendFor("Bob")?.textContent).toBe("Sent")
      expect(resendFor("Bob")?.disabled).toBe(true)
      await act(async () => resendFor("Bob")!.click())
      expect(sendPotInvites).toHaveBeenCalledTimes(1)
    })

    it("starts by itself once everyone has joined", async () => {
      seedDraft()
      requestRows.rows = [joinRow("bob", true), joinRow("carol", true)]
      await render()
      await act(async () => {})
      expect(createSplitLink).toHaveBeenCalledOnce()
      const roster = createSplitLink.mock.calls[0]![1] as { memberTags: string[] }
      expect(roster.memberTags).toEqual(["creator", "bob", "carol"])
      expect(container.textContent).not.toContain("has not joined")
    })
  })

  describe("published pot keys", () => {
    const KEY = `0x${"d".repeat(128)}`
    const submitLabel = () => container.querySelector("[data-submit-label]")?.textContent

    it("starts at once for a picked member who published a key, inviting nobody", async () => {
      picker.rows = [{ tag: "dave", name: "Dave", address: "0xdave-contact" }]
      published.keys = { dave: { l2Address: "0xdave-registry", pubkey: KEY } }
      await render()
      await act(async () => button("Pick dave").click())
      expect(publishedPotKeys).toHaveBeenCalledWith(["dave"])
      expect(submitLabel()).toBe("Create pot")

      await act(async () => button("Submit form").click())
      expect(sendPotInvites).not.toHaveBeenCalled()
      expect(createSplitLink).toHaveBeenCalledOnce()
      const roster = createSplitLink.mock.calls[0]![1] as {
        members: { address: string }[]
        signerPubkeys: { key: string }[]
        memberTags: string[]
      }
      expect(roster.memberTags).toEqual(["creator", "dave"])
      expect(roster.members[1]).toEqual({ address: "0xdave-registry" })
      expect(roster.signerPubkeys[1]).toEqual({ key: KEY })
    })

    it("still invites a picked member with no published key", async () => {
      picker.rows = [{ tag: "erin", name: "Erin", address: "0xerin" }]
      await render()
      await act(async () => button("Pick erin").click())
      expect(submitLabel()).toBe("Send invites")
      await act(async () => button("Submit form").click())
      expect(sendPotInvites).toHaveBeenCalledOnce()
      expect(createSplitLink).not.toHaveBeenCalled()
    })

    it("seats a member added while invites are out without inviting them", async () => {
      seedDraft({ members: [{ tag: "bob", name: "Bob", address: "0xb" }] })
      requestRows.rows = [joinRow("bob", false)]
      picker.rows = [{ tag: "dave", name: "Dave", address: "0xdave-contact" }]
      published.keys = { dave: { l2Address: "0xdave-registry", pubkey: KEY } }
      await render()
      await act(async () => button("Pick dave").click())
      expect(sendPotInvites).not.toHaveBeenCalled()
      expect(rowFor("Dave")?.textContent).toContain("In ✓")
      const draft = JSON.parse(walletStorage.getItem("obsidion.pot-draft")!)
      expect(draft.members[1]).toMatchObject({
        tag: "dave",
        address: "0xdave-registry",
        signingPubkey: KEY,
      })
    })
  })

  it("greys the approval stepper out when only the creator decides", async () => {
    seedDraft()
    requestRows.rows = [joinRow("bob", false), joinRow("carol", false)]
    await render()
    expect(container.textContent).toContain("Just me")
    expect(stepper("Fewer approvals").disabled).toBe(false)
    await act(async () => toggle().click())
    expect(toggle().getAttribute("aria-checked")).toBe("true")
    // Still on screen, so the row does not jump; just inert, and reading the one approval
    // creator-only always means.
    expect(stepper("Fewer approvals").disabled).toBe(true)
    expect(stepper("More approvals").disabled).toBe(true)
    expect(container.textContent).toContain("1 of 3")
    await act(async () => toggle().click())
    expect(stepper("Fewer approvals").disabled).toBe(false)
  })
})
