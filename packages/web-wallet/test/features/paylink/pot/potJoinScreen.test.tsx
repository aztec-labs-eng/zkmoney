/** The join screen reads an invite link. A named pot leads with its name; an unnamed one still
 *  says plainly what it is and who sent it. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => vi.fn(),
}))
vi.mock("../../../../src/config/env", () => ({ getConfig: () => ({ splitLinksEnabled: true }) }))
vi.mock("../../../../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../../../../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "me" }),
}))
vi.mock("../../../../src/features/contacts/requestActions", () => ({ joinPotByInviteLink: vi.fn() }))
vi.mock("../../../../src/ui/screens/PotsScreen", () => ({ PotsScreen: () => null }))
vi.mock("../../../../src/ui/hooks", () => ({ useBack: () => () => {} }))
vi.mock("../../../../src/ui/PayModalChrome", () => ({
  PayModalChrome: ({ title, subtitle }: { title: string; subtitle: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      <p>{subtitle}</p>
    </header>
  ),
}))
vi.mock("@obsidion/web-ds", () => ({
  DoubleCheckIcon: () => null,
  Icon: () => null,
  PrimaryGradientButton: ({ title }: { title: string }) => <button>{title}</button>,
}))

const { PotJoinScreen } = await import("../../../../src/features/paylink/PotJoinScreen")
const { potInviteLink } = await import("../../../../src/features/paylink/potDraft")

describe("PotJoinScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const open = async (fragment: string) => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/join#${fragment}`]}>
          <PotJoinScreen />
        </MemoryRouter>,
      )
    })
  }

  const fragmentFor = (over: { name?: string } = {}) =>
    potInviteLink("https://w", {
      draftId: "1700000000-ab12cd",
      creatorTag: "alice",
      mode: "multisig",
      name: over.name,
    }).split("#")[1]!

  beforeEach(() => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("leads with the name the creator gave it", async () => {
    await open(fragmentFor({ name: "Ski trip" }))
    expect(container.querySelector("h1")?.textContent).toBe("Ski trip")
    expect(container.textContent).toContain("@alice invited you to their pot")
  })

  it("falls back to what it is when there is no name", async () => {
    await open(fragmentFor())
    expect(container.querySelector("h1")?.textContent).toBe("Join a pot")
    expect(container.textContent).toContain("@alice invited you")
    expect(container.textContent).not.toContain("undefined")
  })

  it("says the invite is unreadable rather than guessing", async () => {
    await open("nonsense")
    expect(container.textContent).toContain("This invite couldn't be read")
  })

  // A group has no escrow to join, so an invite-link fragment claiming one is refused outright.
  it("refuses a fragment that names a group", async () => {
    await open("1700000000-ab12cd.alice.multisig.group")
    expect(container.textContent).toContain("This invite couldn't be read")
  })
})
