import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ContactRow } from "@obsidion/front-core"
import type { InlinePanelState } from "../src/features/contacts/contactsView"

const navigate = vi.fn()
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))

let contacts: ContactRow[] = []
vi.mock("@obsidion/front-core", () => ({
  useContactsDirectory: () => ({ contacts, refresh: vi.fn() }),
  // contactsView's imports — behavior-relevant one is normalizeTag.
  normalizeTag: (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/^@/, "")
      .replace(/\.zk\.money$/, ""),
  contactRowFromEntry: (e: unknown) => e,
  isPaymentContactEntry: () => true,
  isUserLabel: (n: string) => !!n,
  shortenAddressSm: (a: string) => a.slice(0, 8),
}))

const inline = {
  panel: { kind: "none" } as InlinePanelState,
  isSaving: false,
  saveError: "",
  save: vi.fn(async (tag: string) => ({ tag, address: `0x${"ab".repeat(32)}` })),
}
vi.mock("../src/features/contacts/useInlineContactSearch", () => ({
  useInlineContactSearch: () => inline,
}))

import { HeaderSearch } from "../src/features/search/HeaderSearch"

const row = (tag: string): ContactRow => ({
  id: tag,
  name: tag,
  tag,
  address: `0x${"11".repeat(32)}`,
  addressKind: "aztec-l2",
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  contacts = []
  inline.panel = { kind: "none" }
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = () => act(() => root.render(<HeaderSearch />))

const type = (value: string) => {
  const input = container.querySelector<HTMLInputElement>("[data-testid=header-search-input]")!
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!
  act(() => {
    set.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("HeaderSearch", () => {
  it("renders the field with the exact placeholder and closed dropdown", () => {
    render()
    const input = container.querySelector<HTMLInputElement>("[data-testid=header-search-input]")!
    expect(input.placeholder).toBe("Search tag")
    expect(container.querySelector("[data-testid=search-dropdown]")).toBeNull()
  })

  it("one character surfaces loosely-matched contacts with @tag and .zk.money", () => {
    contacts = [row("liam"), row("liana"), row("bob")]
    render()
    type("l")
    const rows = container.querySelectorAll("[data-testid=search-contact-row]")
    expect(rows.length).toBe(2)
    expect(rows[0].textContent).toContain("@liam")
    expect(rows[0].textContent).toContain(".zk.money")
    expect(rows[1].textContent).toContain("@liana")
  })

  it("shows the loading state while the lookup runs", () => {
    inline.panel = { kind: "looking-up", tag: "lia" }
    render()
    type("lia")
    expect(container.textContent).toContain("Looking up...")
  })

  it("shows the not-found empty state with exact copy", () => {
    inline.panel = { kind: "no-user-found", tag: "zz" }
    render()
    type("zz")
    expect(container.textContent).toContain("User not found")
    expect(container.textContent).toContain("To find a user type full @tag")
  })

  it("a resolved tag renders the Not a contact row; selecting saves then opens the conversation", async () => {
    inline.panel = { kind: "add-offer", tag: "lia" }
    render()
    type("lia")
    const nonContact = container.querySelector<HTMLButtonElement>(
      "[data-testid=search-non-contact-row]",
    )!
    expect(nonContact.textContent).toContain("@lia")
    expect(nonContact.textContent).toContain("Not a contact")
    await act(async () => nonContact.click())
    expect(inline.save).toHaveBeenCalledWith("lia")
    expect(navigate).toHaveBeenCalledWith("/contacts/lia")
  })

  it("selecting a contact row opens its conversation view", () => {
    contacts = [row("liam")]
    render()
    type("li")
    const contactRow = container.querySelector<HTMLButtonElement>(
      "[data-testid=search-contact-row]",
    )!
    act(() => contactRow.click())
    expect(navigate).toHaveBeenCalledWith("/contacts/liam")
  })
})
