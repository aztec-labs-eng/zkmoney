import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PaymentRequest } from "@obsidion/front-core"

const inbox = vi.hoisted(() => ({
  contactRequests: [] as PaymentRequest[],
  otherRequests: [] as PaymentRequest[],
  allowed: true,
  hydrated: true,
  unavailable: false,
}))
vi.mock("../src/features/requests/useIncomingRequests", () => ({
  useIncomingRequests: () => ({
    ...inbox,
    requests: [...inbox.contactRequests, ...inbox.otherRequests],
  }),
}))
vi.mock("../src/features/requests/useNonContactRequests", () => ({
  useNonContactRequests: () => ({ requests: inbox.otherRequests }),
}))
vi.mock("@obsidion/front-core", async (original) => ({
  ...(await original<typeof import("@obsidion/front-core")>()),
  useContactsDirectory: () => ({
    lookup: (tag: string) => (tag === "mina" ? { name: "Mina" } : undefined),
  }),
}))
const declineRequestById = vi.hoisted(() => vi.fn(async (_id: string) => true))
vi.mock("../src/features/contacts/requestActions", () => ({ declineRequestById }))
vi.mock("@obsidion/web-ds", async (original) => ({
  ...(await original<typeof import("@obsidion/web-ds")>()),
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  TopNavIconButton: ({ onClick, ariaLabel }: { onClick: () => void; ariaLabel: string }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
}))
const { IncomingRequestsScreen, NonContactRequestsEntry } = await import(
  "../src/features/requests/IncomingRequestsScreen"
)
const request = (id: string, contactTag: string, note?: string): PaymentRequest => ({
  id,
  contactTag,
  amount: 42,
  asset: "DAI",
  direction: "incoming",
  status: "pending",
  createdAt: Date.now() - 2 * 60 * 60_000,
  kind: "contact",
  note,
})
function Where() {
  const location = useLocation()
  return <output>{`${location.pathname} ${JSON.stringify(location.state)}`}</output>
}
let container: HTMLDivElement
let root: Root
const mount = (element: React.ReactNode, path = "/payments/requests") =>
  act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={path} element={element} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    ),
  )
const buttons = (name: string) =>
  [...document.querySelectorAll("button")].filter((b) => b.textContent === name)
const rows = () => container.querySelectorAll<HTMLButtonElement>(".zkm-activity-row__top")
const menus = () => container.querySelectorAll<HTMLButtonElement>(".zkm-activity-row__more")
const click = (button: HTMLButtonElement) => act(async () => button.click())
beforeEach(() => {
  inbox.contactRequests = [request("r1", "mina", "Dinner split")]
  inbox.otherRequests = [request("r2", "paul_c")]
  inbox.allowed = true
  inbox.hydrated = true
  inbox.unavailable = false
  declineRequestById.mockClear()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("IncomingRequestsScreen", () => {
  it("groups contacts before others with counts, names, notes, and amounts", async () => {
    await mount(<IncomingRequestsScreen />)
    const sections = [...container.querySelectorAll("section")]
    expect(sections.map((section) => section.getAttribute("aria-label"))).toEqual([
      "Contacts",
      "Others",
    ])
    expect(
      sections.map((section) => section.querySelector(".ww-request-count")?.textContent),
    ).toEqual(["1", "1"])
    expect(sections[0].textContent).toContain("Mina")
    expect(sections[0].textContent).toContain("Dinner split · 2h ago")
    expect(sections[1].textContent).toContain("@paul_c.zk.money")
    expect(sections[1].textContent).toContain("No note · 2h ago")
    expect(sections[1].textContent).toContain("$42.00")
  })

  it.each(["contactRequests", "otherRequests"] as const)(
    "omits the empty %s group",
    async (group) => {
      inbox[group] = []
      await mount(<IncomingRequestsScreen />)
      expect(container.querySelectorAll("section")).toHaveLength(1)
      expect(container.textContent).not.toContain("No one has requested")
    },
  )

  it("keeps actions in the menu and declines only the selected request", async () => {
    await mount(<IncomingRequestsScreen />)
    expect(buttons("View")).toHaveLength(0)
    expect(buttons("Decline")).toHaveLength(0)
    await click(menus()[1])
    expect(document.querySelector("dialog")).toBeNull()
    const decline = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!
    expect(decline.textContent).toBe("Decline")
    await click(decline)
    expect(declineRequestById).toHaveBeenCalledWith("r2")
    expect(document.querySelector('[role="menu"]')).toBeNull()
  })

  it.each([false, true])(
    "opens the shared detail and preserves the other-person warning=%s",
    async (other) => {
      await mount(<IncomingRequestsScreen />)
      await click(rows()[other ? 1 : 0])
      const sheet = document.querySelector("dialog")!
      expect(sheet.textContent?.includes("is not in your contacts")).toBe(other)
      await click(buttons("Send")[0])
      expect(container.querySelector("output")?.textContent).toBe(
        other
          ? `/contacts/paul_c/send ${JSON.stringify({
              request: { id: "r2", tag: "paul_c", amount: 42 },
            })}`
          : `/contacts/mina/send ${JSON.stringify({
              request: { id: "r1", tag: "mina", amount: 42, note: "Dinner split" },
            })}`,
      )
    },
  )

  it("closes the detail when the request leaves and keeps it closed if it returns", async () => {
    await mount(<IncomingRequestsScreen />)
    await click(rows()[0])
    expect(document.querySelector("dialog")).not.toBeNull()
    inbox.contactRequests = []
    await mount(<IncomingRequestsScreen />)
    expect(document.querySelector("dialog")).toBeNull()
    inbox.contactRequests = [request("r1", "mina")]
    await mount(<IncomingRequestsScreen />)
    expect(document.querySelector("dialog")).toBeNull()
  })
})

it("keeps the activity shortcut conditional on requests from others", async () => {
  inbox.otherRequests = []
  await mount(<NonContactRequestsEntry />)
  expect(container.querySelector("button")).toBeNull()
})
