// @vitest-environment jsdom
//
// The email reminder opt-in is two requests: the contact save, then the reminders switch. The
// error names the one that failed, and a retry after a saved email only repeats the switch. An
// address the account already holds is shown and not saved again unless it is changed.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../src/state/app", () => ({ useApp: () => ({ closeFlow: vi.fn() }) }))
vi.mock("../src/state/useAdmission", () => ({ useInvalidateAdmission: () => vi.fn() }))
vi.mock("../src/push", () => ({
  isWebPushSupported: () => false,
  enableWebPush: vi.fn(),
  lastPushFailure: () => null,
}))
vi.mock("../src/components/ReportError", () => ({
  ReportErrorLink: ({ title }: { title: string }) => <span data-report={title} />,
}))

const { NotificationsFlow } = await import("../src/flows/NotificationsFlow")

const SAVE_FAILED = "We couldn’t save your email. Try again."
const REMINDERS_FAILED = "Your email is saved, but reminders didn’t switch on. Try again."

let container: HTMLDivElement
let root: Root
let statuses: Record<string, number[]>
/** The writes, in order; the saved-contact read is not one. */
let calls: string[]
let savedContact: string | null
let savedBodies: unknown[]

beforeEach(() => {
  calls = []
  savedContact = null
  savedBodies = []
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!init?.method) return Response.json({ contactEmail: savedContact })
    calls.push(url)
    if (url === "/api/auth/update-user") savedBodies.push(JSON.parse(String(init.body)))
    const status = statuses[url].shift() ?? 200
    return new Response(null, { status })
  })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!

const input = () => container.querySelector<HTMLInputElement>("input[type=email]")!

async function openEmailStep(typed: string | null = "me@example.com") {
  await act(async () => root.render(<NotificationsFlow />))
  await act(async () => button("Add").click())
  if (typed === null) return
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), typed)
    input().dispatchEvent(new Event("input", { bubbles: true }))
  })
}

const submit = () => act(async () => button("Remind me by email").click())

describe("the email reminder opt-in", () => {
  it("a failed switch after a saved email says the email is saved; the retry skips the save", async () => {
    statuses = { "/api/auth/update-user": [200], "/api/reminders": [503, 200] }
    await openEmailStep()

    await submit()
    expect(container.textContent).toContain(REMINDERS_FAILED)
    expect(container.textContent).not.toContain(SAVE_FAILED)
    expect(container.querySelector("[data-report]")?.getAttribute("data-report")).toBe(
      "Turning on reminder emails failed",
    )

    await submit()
    expect(calls).toEqual(["/api/auth/update-user", "/api/reminders", "/api/reminders"])
    expect(container.textContent).toContain("Thanks for adding your email!")
  })

  it("a failed save says so and never turns reminders on; the retry saves again", async () => {
    statuses = { "/api/auth/update-user": [500, 200], "/api/reminders": [200] }
    await openEmailStep()

    await submit()
    expect(container.textContent).toContain(SAVE_FAILED)
    expect(calls).toEqual(["/api/auth/update-user"])

    await submit()
    expect(calls).toEqual(["/api/auth/update-user", "/api/auth/update-user", "/api/reminders"])
    expect(container.textContent).toContain("Thanks for adding your email!")
  })
})

describe("re-enabling with a saved address", () => {
  it("shows the saved address, and submitting it only turns reminders on", async () => {
    savedContact = "saved@example.com"
    statuses = { "/api/reminders": [200] }
    await openEmailStep(null)
    expect(input().value).toBe("saved@example.com")

    await submit()
    expect(calls).toEqual(["/api/reminders"])
    expect(container.textContent).toContain("Thanks for adding your email!")
  })

  it("a failed switch retries only the switch", async () => {
    savedContact = "saved@example.com"
    statuses = { "/api/reminders": [503, 200] }
    await openEmailStep(null)

    await submit()
    expect(container.textContent).toContain(REMINDERS_FAILED)
    await submit()
    expect(calls).toEqual(["/api/reminders", "/api/reminders"])
    expect(container.textContent).toContain("Thanks for adding your email!")
  })

  it("a changed address is saved before the switch", async () => {
    savedContact = "saved@example.com"
    statuses = { "/api/auth/update-user": [200], "/api/reminders": [200] }
    await openEmailStep("new@example.com")

    await submit()
    expect(calls).toEqual(["/api/auth/update-user", "/api/reminders"])
    expect(savedBodies).toEqual([{ contactEmail: "new@example.com" }])
  })
})
