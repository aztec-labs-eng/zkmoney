/** An unanswered group invite: who sent it, who else is in, and joining it. */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const GROUP_ID = "1700000000-ab12cd"
const navigate = vi.fn()
const accept = vi.fn(async (_id: string) => true)
const requests: { rows: unknown[] } = { rows: [] }

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("../../../../src/config/env", () => ({
  getConfig: () => ({ splitLinksEnabled: true, network: "sandbox" }),
}))
vi.mock("../../../../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../../../../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "me" }),
}))
vi.mock("../../../../src/features/contacts/requestActions", () => ({
  acceptRequestById: (id: string) => accept(id),
}))
vi.mock("../../../../src/ui/hooks", () => ({ useBack: () => () => {} }))
vi.mock("../../../../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../../../../src/features/group/groupPot", () => ({
  useGroupPots: () => new Map(),
  potTitle: (n: string) => n,
  ProgressBar: () => null,
}))
vi.mock("../../../../src/platform/session", () => ({
  session: () => ({ requests: { all: async () => requests.rows, view: { subscribe: () => () => {} } } }),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  GroupLedgerStore: {
    get: () => ({ list: async () => ({ expenses: [{ id: "e1" }] }), subscribe: () => () => {} }),
  },
}))
vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  GradientInitialAvatar: ({ name }: { name: string }) => <i data-avatar={name} />,
  ScreenNavBar: ({ title }: { title: string }) => <header>{title}</header>,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
}))

const { PendingPotScreen } = await import("../../../../src/features/paylink/PendingPotScreen")
const { groupManifestUrl } = await import("../../../../src/features/group/groupManifest")

describe("PendingPotScreen", () => {
  let container: HTMLDivElement
  let root: Root
  const requestId = `pot-invite-${GROUP_ID}-me`

  const button = (text: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === text)!

  beforeEach(async () => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    navigate.mockClear()
    requests.rows = [
      {
        id: requestId,
        contactTag: "alice",
        direction: "incoming",
        status: "pending",
        createdAt: 5,
        invite: "split-pot",
        potKind: "group",
        potName: "Ski trip",
        link: groupManifestUrl("https://w", {
          groupId: GROUP_ID,
          name: "Ski trip",
          members: [{ tag: "alice" }, { tag: "me" }, { tag: "bob" }],
        }),
      },
    ]
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/pots/invite#${requestId}`]}>
          <PendingPotScreen />
        </MemoryRouter>,
      )
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("says who invited you, to what, and who else is in", async () => {
    expect(container.textContent).toContain("@alice invited you to")
    expect(container.textContent).toContain("Ski trip")
    expect(container.textContent).toContain("A shared tab for the trip · 1 cost so far")
    const avatars = [...container.querySelectorAll("[data-avatar]")].map((el) =>
      el.getAttribute("data-avatar"),
    )
    expect(avatars).toEqual(["Ski trip", "me", "alice", "bob"])
  })

  it("joins with the invite's own row", async () => {
    await act(async () => button("Join with zk.money").click())
    expect(accept).toHaveBeenCalledWith(requestId)
  })
})
