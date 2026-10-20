/** The pot create surface: the form's choices ride the draft into the pot; while invites are out
 *  the same name field and approval rows edit the draft. A pot cannot start until at least two members have delivered a signing key, so who
 *  is seated and who is left out is checked. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { walletStorage } from "../src/platform/storage/walletStorage"

const requestRows: { rows: unknown[] } = { rows: [] }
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
vi.mock("@aztec/stdlib/aztec-address", () => ({ AztecAddress: { fromStringUnsafe: () => ({}) } }))
// Stated rather than re-exported: the real module reaches @obsidion/sdk, which this suite mocks
// down to a single export.
vi.mock("@obsidion/front-core", () => ({
  getActiveNetworkId: () => "net",
  POT_NAME_MAX_BYTES: 48,
  sanitizePotName: (v: unknown) =>
    typeof v === "string" && v.trim() !== "" ? v.trim() : undefined,

  resolveAssetConstants: () => ({ DAI: { symbol: "zkUSD", decimals: 6 } }),
  RequestStorage: {
    get: () => ({
      list: async () => requestRows.rows,
      subscribe: () => () => {},
      applyStatus: async () => ({ applied: true }),
      remove: async () => {},
      addIfAbsent: async () => ({ inserted: true }),
    }),
  },
  useBalance: () => ({ walletAsset: { balance: 100 }, walletBalance: "100", assetsLoaded: true }),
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
vi.mock("@obsidion/sdk", () => ({ decodePotPubkey: () => ({}) }))
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: string }) => (
    <div>
      {label}: {value}
    </div>
  ),
  CopyableLinkRow: () => null,
  DoubleCheckIcon: () => null,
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
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/lib/analytics", () => ({ failureCode: () => "x", fireEvent: vi.fn() }))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("../src/platform/xmtp/xmtpLifecycle", () => ({
  getRequestBroadcaster: () => null,
  getXmtpSenderAddress: () => null,
}))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "creator" }),
}))
vi.mock("../src/features/contacts/ContactPicker", () => ({ ContactPicker: () => null }))
vi.mock("../src/features/contacts/registryResolution", () => ({ verifyTag: vi.fn() }))
vi.mock("../src/features/contacts/requestActions", () => ({
  ownPotSigningPubkey: vi.fn(),
  resolveXmtpAddress: vi.fn(),
}))
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({ hasPendingDeposits: () => false }))
vi.mock("../src/features/paylink/linkRecords", () => ({ rememberLink: vi.fn() }))
vi.mock("../src/features/paylink/splitLink", () => ({ createSplitLink }))
vi.mock("../src/features/paylink/NewPotForm", () => ({
  potDateLabel: () => "1 Dec",
  PotNameField: () => <input aria-label="What it's for" />,
  PotApprovalRows: ({
    creatorOnly,
    threshold,
    memberCount,
    onChange,
  }: {
    creatorOnly: boolean
    threshold: number
    memberCount: number
    onChange: (next: { creatorOnly: boolean; threshold: number }) => void
  }) => (
    <div>
      <span>{creatorOnly ? "Just me" : `${threshold} of ${memberCount}`}</span>
      <button onClick={() => onChange({ creatorOnly: !creatorOnly, threshold })}>
        Who decides
      </button>
      <button onClick={() => onChange({ creatorOnly, threshold: threshold - 1 })}>Fewer</button>
    </div>
  ),
  NewPotForm: ({
    children,
    onSubmit,
  }: {
    children?: React.ReactNode
    onSubmit: (name: string | undefined, settings: Record<string, unknown>) => void
  }) => (
    <div>
      {children}
      <button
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
vi.mock("../src/features/paylink/splitShare", () => ({
  sendPotInvites,
  sharePotWithMembers: vi.fn(),
}))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => ({
    account: { getAddress: () => ({ toString: () => "0xa" }) },
    tokenService: { tokenAddress: { toString: () => "0xtoken" } },
  }),
}))
vi.mock("../src/ui/screens/PotsScreen", () => ({ PotsScreen: () => null }))
vi.mock("../src/ui/PayModalChrome", () => ({
  PayModalChrome: ({ title, subtitle }: { title: string; subtitle: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      <p>{subtitle}</p>
    </header>
  ),
}))
vi.mock("../src/ui/StageProgress", () => ({ StageProgress: () => null }))
vi.mock("../src/ui/hooks", () => ({
  useBack: () => () => {},
  useCopy: () => ({ copied: false, copy: vi.fn() }),
}))
vi.mock("../src/ui/format", () => ({
  usd: (n: number) => `$${n}`,
  usdAtomic: (v: bigint) => `$${Number(v) / 1e6}`,
}))

const { NewSplitLinkScreen } = await import("../src/features/paylink/NewSplitLinkScreen")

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

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    for (const key of walletStorage.keys()) walletStorage.removeItem(key)
    requestRows.rows = []
    createSplitLink.mockClear()
    sendPotInvites.mockClear()
    inviteResults.byTag = {}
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
    expect(container.textContent).toContain("Collect money up front to save as you spend.")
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

  it("edits who approves with the form's rows, and keeps it on the draft", async () => {
    seedDraft()
    requestRows.rows = [joinRow("bob", false), joinRow("carol", false)]
    await render()
    expect(container.querySelector('[aria-label="What it\'s for"]')).not.toBeNull()
    expect(container.textContent).toContain("2 of 3")
    await act(async () => button("Fewer").click())
    expect(container.textContent).toContain("1 of 3")
    await act(async () => button("Who decides").click())
    expect(container.textContent).toContain("Just me")
    const draft = JSON.parse(walletStorage.getItem("obsidion.pot-draft")!) as {
      mode: string
      threshold: number
    }
    expect(draft).toMatchObject({ mode: "creator-only", threshold: 1 })
  })
})
