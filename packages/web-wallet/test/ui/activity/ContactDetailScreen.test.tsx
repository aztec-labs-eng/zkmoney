/** The contact detail screen's Add: a contact book that refuses the save shows contact.unsaved. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import type { RegistryTagResolution } from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/activity/ContactDetailScreen/ContactDetailScreen.copy"
import { errorMessage } from "../../../src/errors/catalog"
import { assignReads } from "../../support/fakeReads"
import { setIdentity } from "../../support/identity"
import { closeTestSession, pageRoot } from "../../support/page"

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const { openTestSession } = await import("../../support/session")
const { testContacts } = await import("../../support/contacts")
const { ContactDetailScreen } = await import(
  "../../../src/ui/activity/ContactDetailScreen/ContactDetailScreen"
)

const ALICE: RegistryTagResolution = {
  status: "resolved",
  account: "0x00000000000000000000000000000000000000aa",
  l2Address: "0xalice",
  rollupId: "r1",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  bootstrapOwner: "0x00000000000000000000000000000000000000b0",
}

let root: Root
let container: HTMLDivElement
beforeEach(async () => {
  const contacts = testContacts()
  vi.spyOn(contacts, "addEntry").mockRejectedValue(new Error("full"))
  const session = openTestSession({ contacts })
  assignReads(session.page.chain, { resolveTag: async () => ALICE })
  await session.registrations.ready
  await setIdentity({ handle: "me" })
  container = document.createElement("div")
  document.body.append(container)
  root = pageRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
})

it("shows contact.unsaved's words when the contact book refuses an unsaved tag's add", async () => {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/contacts/alice"]}>
        <Routes>
          <Route path="/contacts/:idOrTag" element={<ContactDetailScreen />} />
        </Routes>
      </MemoryRouter>,
    ),
  )
  const add = await vi.waitFor(() => {
    const button = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent === copy.unsaved.add,
    )
    expect(button).toBeDefined()
    return button!
  })
  await act(async () => add.click())
  await vi.waitFor(() =>
    expect(container.textContent).toContain(errorMessage(new WalletError("contact.unsaved"))),
  )
})
