/** The shared-balance create surface: one screen, two flavors. The route seeds the choice and the
 *  chooser can still switch it, and every copy that names the thing follows. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}))
vi.mock("@aztec/stdlib/aztec-address", () => ({ AztecAddress: { fromStringUnsafe: () => ({}) } }))
vi.mock("@obsidion/front-core", () => ({
  getActiveNetworkId: () => "net",
  resolveAssetConstants: () => ({ DAI: { symbol: "zkUSD", decimals: 6 } }),
  RequestStorage: { get: () => ({ list: async () => [], subscribe: () => () => {} }) },
  useBalance: () => ({ walletAsset: { balance: 100 }, walletBalance: "100", assetsLoaded: true }),
  useContactsDirectory: () => ({ contacts: [], refresh: async () => {} }),
}))
vi.mock("@obsidion/sdk", () => ({ decodePotPubkey: () => ({}) }))
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: () => null,
  CopyableLinkRow: () => null,
  DoubleCheckIcon: () => null,
  Icon: () => null,
  PrimaryGradientButton: ({ title }: { title: string }) => <button>{title}</button>,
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
vi.mock("../src/features/paylink/groupLink", () => ({ createGroupLink: vi.fn() }))
vi.mock("../src/features/paylink/splitLink", () => ({ createSplitLink: vi.fn() }))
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
    const choice = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.trim().startsWith(label),
    )!
    await act(async () => choice.click())
  }

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    localStorage.clear()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("opens on a pot by default and offers the group as a choice", async () => {
    await render()
    expect(container.querySelector("h1")?.textContent).toBe("New pot")
    expect(container.textContent).toContain("One payout, then it closes")
    expect(container.textContent).toContain("A running balance, pay out any time")
  })

  it("opens on a group when the route says so", async () => {
    await render({ potKind: "group" })
    expect(container.querySelector("h1")?.textContent).toBe("New group")
    expect(container.textContent).toContain("A shared balance that keeps running")
  })

  it("follows the chooser both ways", async () => {
    await render()
    await pick("Group")
    expect(container.querySelector("h1")?.textContent).toBe("New group")
    await pick("Pot")
    expect(container.querySelector("h1")?.textContent).toBe("New pot")
  })
})
