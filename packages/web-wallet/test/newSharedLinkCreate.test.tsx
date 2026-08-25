/** The shared-balance create surface: one screen, two flavors. The route seeds the choice and the
 *  segmented control can still switch it; the tick box is the whole payout policy, and the
 *  signature stepper it takes over stays put rather than vanishing under the pointer. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const requestRows: { rows: unknown[] } = { rows: [] }
const created = {
  url: "https://w/link#frag",
  fragment: "frag",
  amount: "0",
  status: "unclaimed",
  flavor: "split",
}
const createSplitLink = vi.fn(async (..._args: unknown[]) => created)
const createGroupLink = vi.fn(async (..._args: unknown[]) => created)

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}))
vi.mock("@aztec/stdlib/aztec-address", () => ({ AztecAddress: { fromStringUnsafe: () => ({}) } }))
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
vi.mock("../src/features/paylink/groupLink", () => ({ createGroupLink }))
vi.mock("../src/features/paylink/splitLink", () => ({ createSplitLink }))
vi.mock("../src/features/paylink/splitShare", () => ({
  sendPotInvites: vi.fn(),
  sharePotWithMembers: vi.fn(),
}))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({
  usePaylinkDeps: () => ({ account: { getAddress: () => ({ toString: () => "0xa" }) } }),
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
vi.mock("../src/ui/format", () => ({ usd: (n: number) => `$${n}` }))

const { NewSplitLinkScreen } = await import("../src/features/paylink/NewSplitLinkScreen")

describe("NewSplitLinkScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const render = async (props: { potKind?: "pot" | "group" } = {}) => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <NewSplitLinkScreen {...props} />
        </MemoryRouter>,
      )
    })
  }

  const pick = async (label: string) => {
    const choice = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === label,
    )!
    await act(async () => choice.click())
  }

  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!
  const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]')!
  const stepper = (label: string) =>
    container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    localStorage.clear()
    requestRows.rows = []
    createSplitLink.mockClear()
    createGroupLink.mockClear()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  const DRAFT_ID = "1700000000-ab12cd"

  const seedDraft = (over: Record<string, unknown> = {}) =>
    localStorage.setItem(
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
        potKind: "pot",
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

  it("opens on a pot by default and explains only the selected type", async () => {
    await render()
    expect(container.querySelector("h1")?.textContent).toBe("New pot")
    expect(container.textContent).toContain("One payout, then it closes")
    expect(container.textContent).not.toContain("A running balance you pay out any time")
  })

  it("opens on a group when the route says so", async () => {
    await render({ potKind: "group" })
    expect(container.querySelector("h1")?.textContent).toBe("New group")
    expect(container.textContent).toContain("A shared balance that keeps running")
  })

  it("follows the segmented control both ways, helper line included", async () => {
    await render()
    await pick("Group")
    expect(container.querySelector("h1")?.textContent).toBe("New group")
    expect(container.textContent).toContain("A running balance you pay out any time")
    await pick("Pot")
    expect(container.querySelector("h1")?.textContent).toBe("New pot")
    expect(container.textContent).toContain("One payout, then it closes")
  })

  it("offers one tick box for the payout policy, unticked on a fresh draft", async () => {
    await render()
    expect(container.textContent).toContain("Only I can pay out")
    expect(toggle().getAttribute("aria-checked")).toBe("false")
    expect(container.textContent).toContain("Members who must sign the same amounts")
    // The old card pair is gone: nothing offers the two modes as tappable options.
    expect(container.textContent).not.toContain("You decide the payout")
    expect(container.textContent).not.toContain("Members sign the payout")
  })

  describe("starting without everyone", () => {
    it("blocks while nobody has joined", async () => {
      seedDraft()
      requestRows.rows = [joinRow("bob", false), joinRow("carol", false)]
      await render()
      const cta = [...container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Waiting for someone to join"),
      )!
      expect(cta.disabled).toBe(true)
    })

    it("seats exactly the members who joined and names the ones left out", async () => {
      seedDraft()
      requestRows.rows = [joinRow("bob", true), joinRow("carol", false)]
      await render()
      // Two seatable members is the contract's minimum, so this can start.
      expect(container.textContent).toContain("You can start with the 2 who joined")
      await act(async () => button("Create the pot").click())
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

    it("carries no warning when everyone joined", async () => {
      seedDraft()
      requestRows.rows = [joinRow("bob", true), joinRow("carol", true)]
      await render()
      await act(async () => button("Create the pot").click())
      expect(container.textContent).not.toContain("has not joined")
      expect(container.textContent).not.toContain("have not joined")
      expect(container.textContent).toContain("You + Bob, Carol")
    })
  })

  it("greys the signature stepper out when only the creator can pay out", async () => {
    await render()
    expect(stepper("Fewer signatures").disabled).toBe(false)
    await act(async () => toggle().click())
    expect(toggle().getAttribute("aria-checked")).toBe("true")
    // Still on screen, so the row does not jump; just inert, and reading the one signature
    // creator-only always means.
    expect(stepper("Fewer signatures").disabled).toBe(true)
    expect(stepper("More signatures").disabled).toBe(true)
    expect(container.textContent).toContain("1 of 1")
    expect(container.textContent).toContain("You alone pick the amounts")
    await act(async () => toggle().click())
    expect(stepper("Fewer signatures").disabled).toBe(false)
  })
})
