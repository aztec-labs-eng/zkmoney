import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { PaymentRequest } from "@obsidion/front-core"
const state = vi.hoisted(() => ({
  contactRequests: [] as PaymentRequest[],
  linkRequests: [] as PaymentRequest[],
  hydrated: true,
  unavailable: false,
  remind: vi.fn().mockResolvedValue(true),
}))
vi.mock("../src/features/requests/useOutgoingRequests", () => ({
  useOutgoingRequests: () => ({
    ...state,
    requests: [...state.contactRequests, ...state.linkRequests],
  }),
}))
vi.mock("@obsidion/front-core", async (original) => ({
  ...(await original<typeof import("@obsidion/front-core")>()),
  useContactsDirectory: () => ({ lookup: () => ({ name: "Ada" }) }),
  useAssetContext: () => ({ tokenService: { tokenAddress: "token" } }),
}))
vi.mock("../src/features/contacts/requestActions", () => ({
  remindRequestById: (...args: unknown[]) => state.remind(...args),
}))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "me" }),
}))
vi.mock("../src/features/contacts/RequestDetailModal", () => ({
  RequestDetailModal: ({ requestId, initialStep }: { requestId: string; initialStep: string }) => (
    <div role="dialog">
      Contact {requestId} {initialStep}
    </div>
  ),
}))
vi.mock("../src/features/requests/SharePaylinkModal", () => ({
  SharePaylinkModal: ({ request }: { request: PaymentRequest }) => (
    <div role="dialog">Share {request.id}</div>
  ),
}))
vi.mock("../src/features/requests/CancelRequestLinkModal", () => ({
  CancelRequestLinkModal: ({ requestId }: { requestId: string }) => (
    <div role="dialog">Remove {requestId}</div>
  ),
}))
vi.mock("@obsidion/web-ds", async (original) => ({
  ...(await original<typeof import("@obsidion/web-ds")>()),
  TopNavIconButton: ({ onClick, ariaLabel }: { onClick: () => void; ariaLabel: string }) => (
    <button onClick={onClick} aria-label={ariaLabel} />
  ),
}))
const { OutgoingRequestsScreen } = await import("../src/features/requests/OutgoingRequestsScreen")
let container: HTMLDivElement
let root: Root
function Where() {
  return <output>{useLocation().pathname}</output>
}
const mount = (element: React.ReactNode, path = "/payments/requests/outgoing") =>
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
const click = (button: HTMLButtonElement) => act(async () => button.click())
const rows = () => container.querySelectorAll<HTMLButtonElement>(".zkm-activity-row__top")
const menus = () => container.querySelectorAll<HTMLButtonElement>(".zkm-activity-row__more")
beforeEach(() => {
  state.remind.mockClear()
  const base: PaymentRequest = {
    id: "contact",
    contactTag: "ada",
    amount: 12,
    asset: "DAI",
    status: "pending",
    direction: "outgoing",
    kind: "contact",
    createdAt: Date.now(),
  }
  state.contactRequests = [base]
  state.linkRequests = [{ ...base, id: "link", kind: "link", contactTag: "", note: "Lunch" }]
  state.hydrated = true
  state.unavailable = false
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})
it("groups requests into Contacts and Links and reuses their existing detail sheets", async () => {
  await mount(<OutgoingRequestsScreen />)
  expect(
    [...container.querySelectorAll("section")].map((s) => s.getAttribute("aria-label")),
  ).toEqual(["Contacts", "Links"])
  expect(container.textContent).toContain("Ada")
  expect(container.textContent).toContain("Lunch")
  expect(container.textContent).not.toContain("View")
  await click(rows()[0])
  expect(container.querySelector('[role="dialog"]')?.textContent).toBe("Contact contact detail")
  await click(rows()[1])
  expect(container.querySelector('[role="dialog"]')?.textContent).toBe("Share link")
})
it.each([
  { index: 0, action: "Cancel", sheet: "Contact contact confirm" },
  { index: 1, action: "Remove", sheet: "Remove link" },
])(
  "opens $action from the row menu without opening its detail",
  async ({ index, action, sheet }) => {
    await mount(<OutgoingRequestsScreen />)
    expect(container.textContent).not.toContain(action)
    await click(menus()[index])
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    const item = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!
    expect(item.textContent).toBe(action)
    await click(item)
    expect(container.querySelector('[role="dialog"]')?.textContent).toBe(sheet)
    expect(document.querySelector('[role="menu"]')).toBeNull()
  },
)
it("reminds an outgoing contact from its row menu and disables a repeat", async () => {
  await mount(<OutgoingRequestsScreen />)
  await click(menus()[0])
  const item = (title: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent === title,
    )!
  await click(item("Remind"))
  expect(state.remind).toHaveBeenCalledWith("contact", "token")
  await click(menus()[0])
  expect(item("Reminder sent").disabled).toBe(true)
})
it("hides empty groups and closes a detail when its request stops being unpaid", async () => {
  await mount(<OutgoingRequestsScreen />)
  await click(rows()[1])
  state.linkRequests = []
  await mount(<OutgoingRequestsScreen />)
  expect(container.querySelector('[role="dialog"]')).toBeNull()
  expect(container.querySelectorAll("section")).toHaveLength(1)
  state.contactRequests = []
  await mount(<OutgoingRequestsScreen />)
  expect(container.querySelectorAll("section")).toHaveLength(0)
  expect(container.textContent).toContain("You have not requested any payments.")
})
