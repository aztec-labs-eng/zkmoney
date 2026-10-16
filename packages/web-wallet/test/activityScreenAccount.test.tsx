/** /activity shows the account Home's "View all" came from: Savings' feed with `?account=savings`. */
import { act, createContext } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ActivityEntry } from "../src/ui/screens/useActivityEntries"

const state = vi.hoisted(() => ({ entries: undefined as ActivityEntry[] | undefined }))

vi.mock("@obsidion/web-ds", async (importOriginal) => ({
  ActionMenu: (await importOriginal<typeof import("@obsidion/web-ds")>()).ActionMenu,
  ActivityRowVariantContext: createContext("card"),
  GradientText: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  Icon: ({ name }: { name: string }) => <i data-icon={name} />,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  activityCsv: vi.fn(() => "main"),
  savingsCsv: vi.fn(() => "savings"),
}))
vi.mock("../src/features/requests/RequestsUnavailableNotice", () => ({
  RequestsUnavailableNotice: () => <p>Requests unavailable</p>,
}))
vi.mock("../src/features/requests/IncomingRequestsScreen", () => ({
  NonContactRequestsEntry: () => <p>Requests from people not in your contacts</p>,
}))
vi.mock("../src/ui/screens/useActivityEntries", () => ({
  useActivityEntries: () => ({
    entries: state.entries ?? [
      {
        id: "main",
        ts: 1,
        category: "payment",
        direction: "in",
        pending: false,
        render: () => <div key="m">Main row</div>,
      },
    ],
    savingsEntries: [
      {
        id: "move",
        ts: 1,
        category: "deposit",
        direction: "in",
        pending: false,
        render: () => <div key="s">Savings row</div>,
      },
    ],
    hydrated: true,
    savingsHydrated: true,
    requestsUnavailable: true,
    detailModals: null,
    csvSources: { transactions: [], items: [], requests: [] },
    savingsCsvSources: { moves: [], burns: new Map() },
  }),
}))
const { ActivityScreen } = await import("../src/ui/screens/ActivityScreen")
const { activityCsv, savingsCsv } = await import("@obsidion/front-core")

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  state.entries = undefined
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const open = (path: string) =>
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <ActivityScreen />
      </MemoryRouter>,
    ),
  )
const click = (label: string) =>
  act(() =>
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent === label)!
      .click(),
  )
const choose = (label: string) => {
  click("Options")
  click(label)
}
const rowIds = () => [...host.querySelectorAll("[data-row]")].map((row) => row.textContent)
const entry = (
  id: string,
  category: ActivityEntry["category"],
  direction: ActivityEntry["direction"],
  pending = false,
  unpaidRequest = false,
): ActivityEntry => ({
  id,
  category,
  direction,
  pending,
  unpaidRequest,
  ts: Date.now(),
  render: () => (
    <p key={id} data-row>
      {id}
    </p>
  ),
})

describe("ActivityScreen account", () => {
  it("lists the Savings account's moves for ?account=savings, and Main's feed otherwise", () => {
    open("/activity?account=savings")
    expect(host.textContent).toContain("Savings activity")
    expect(host.textContent).toContain("Savings row")
    expect(host.textContent).not.toContain("Main row")
    expect(host.textContent).not.toContain("Requests unavailable")
    // A router keeps its first location: a fresh mount for the plain path.
    act(() => root.unmount())
    root = createRoot(host)
    open("/activity")
    expect(host.textContent).toContain("Main row")
    expect(host.textContent).not.toContain("Savings row")
  })

  it("exports the Savings moves on ?account=savings, under their own file name", () => {
    const downloads: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloads.push(this.download)
    })
    URL.createObjectURL = vi.fn(() => "blob:csv")
    URL.revokeObjectURL = vi.fn()
    open("/activity?account=savings")
    choose("Export CSV")
    expect(savingsCsv).toHaveBeenCalledWith({ moves: [], burns: expect.any(Map) })
    expect(activityCsv).not.toHaveBeenCalled()
    expect(downloads).toEqual([
      expect.stringMatching(/^zkmoney-savings-activity-\d{4}-\d{2}-\d{2}\.csv$/),
    ])
  })

  it("lists the outside-contacts inbox only in All with pending-only enabled", () => {
    open("/activity")
    expect(host.textContent).not.toContain("See all contacts")
    choose("Show pending only")
    expect(host.textContent).toContain("Requests from people not in your contacts")
    expect(host.textContent).not.toContain("See all contacts")
    click("Deposits")
    expect(host.textContent).not.toContain("Requests from people not in your contacts")
    expect(host.textContent).not.toContain("See all contacts")
  })
})

describe("ActivityScreen filters", () => {
  beforeEach(() => {
    state.entries = [
      entry("deposit", "deposit", "in"),
      entry("deposit-pending", "deposit", "in", true),
      entry("withdrawal", "withdrawal", "out"),
      entry("withdrawal-pending", "withdrawal", "out", true),
      entry("contact-sent", "payment", "out"),
      entry("paylink-sent", "payment", "out", true),
      entry("contact-received", "payment", "in"),
      entry("request-link-paid", "payment", "in"),
      entry("request-link-detected", "payment", "in", true),
      entry("unpaid-request", "payment", "in", true, true),
      entry("incoming-request", "payment", "out", true, true),
      entry("tag-purchase", "other", "out"),
    ]
  })

  it.each([
    ["Deposits", ["deposit", "deposit-pending"], ["deposit-pending"]],
    ["Withdrawals", ["withdrawal", "withdrawal-pending"], ["withdrawal-pending"]],
    ["Sent", ["contact-sent", "paylink-sent"], ["paylink-sent"]],
    [
      "Received",
      ["contact-received", "request-link-paid", "request-link-detected"],
      ["request-link-detected"],
    ],
  ])("combines %s with pending-only, then restores that tab's full feed", (tab, all, pending) => {
    open("/activity")
    expect(rowIds()).toHaveLength(12)
    expect(
      [...host.querySelectorAll(".ww-activity__filters button")].map(
        (button) => button.textContent,
      ),
    ).toEqual(["All", "Deposits", "Withdrawals", "Sent", "Received"])
    click(tab as string)
    expect(rowIds()).toEqual(all)
    choose("Show pending only")
    expect(rowIds()).toEqual(pending)
    expect(host.textContent).not.toContain("See all contacts")
    expect(document.querySelector('[role="menu"]')).toBeNull()
    choose("Show all")
    expect(rowIds()).toEqual(all)
  })

  it("keeps pending-only selected across tabs and includes unpaid requests in All", () => {
    open("/activity")
    choose("Show pending only")
    expect(rowIds()).toEqual([
      "deposit-pending",
      "withdrawal-pending",
      "paylink-sent",
      "request-link-detected",
      "unpaid-request",
      "incoming-request",
    ])
    click("Sent")
    expect(rowIds()).toEqual(["paylink-sent"])
    click("Received")
    expect(rowIds()).toEqual(["request-link-detected"])
    click("All")
    choose("Show all")
    expect(rowIds()).toHaveLength(12)
  })

  it("retains the toggle when pending-only has no results", () => {
    state.entries = [entry("contact-received", "payment", "in")]
    open("/activity")
    click("Received")
    choose("Show pending only")
    expect(rowIds()).toEqual([])
    expect(host.textContent).toContain("No pending received payments.")
    expect(host.textContent).not.toContain("See all contacts")
    choose("Show all")
    expect(rowIds()).toEqual(["contact-received"])
    click("Deposits")
    expect(host.textContent).toContain("No deposits yet.")
    choose("Show pending only")
    expect(host.textContent).toContain("No pending deposits.")
    click("All")
    choose("Show all")
    expect(rowIds()).toEqual(["contact-received"])
  })

  it("places one Options menu opposite the first date heading", () => {
    state.entries![1].ts -= 86_400_000
    open("/activity")
    const options = host.querySelector(".ww-activity__options")!
    expect(host.querySelectorAll(".ww-activity__options")).toHaveLength(1)
    expect(options.parentElement?.querySelector(".ww-contacts__label")?.textContent).toBe("Today")
  })

  it("returns focus to the same Options button when filtering removes every row", () => {
    state.entries = [entry("contact-received", "payment", "in")]
    open("/activity")
    const trigger = host.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
    choose("Show pending only")
    expect(rowIds()).toEqual([])
    expect(document.activeElement).toBe(trigger)
    expect(host.querySelector('[aria-haspopup="menu"]')).toBe(trigger)
    choose("Show all")
    expect(rowIds()).toEqual(["contact-received"])
    expect(document.activeElement).toBe(trigger)
  })
})
