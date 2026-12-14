/** A request from a saved contact, answered in its chat: a failed answer opens the error sheet. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import type { RegistryTagResolution, Session } from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/activity/ContactDetailScreen/ContactDetailScreen.copy"
import { errorMessage } from "../../../src/errors/catalog"
import type { ErrorModalPayload } from "../../../src/errors/errorModal"
import { onReported } from "../../support/errors"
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
  l2Address: `0x${"11".repeat(32)}`,
  rollupId: "r1",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: "0x00000000000000000000000000000000000000b0",
}

let root: Root
let container: HTMLDivElement
let session: Session
let sheets: ErrorModalPayload[]
let unsubscribe: () => void
beforeEach(async () => {
  const contacts = testContacts()
  await contacts.addEntry({ tag: "alice", name: "Alice", address: ALICE.l2Address })
  session = openTestSession({ contacts, wallet: { networkId: "0xnet" } })
  assignReads(session.page.chain, { resolveTag: async () => ALICE })
  await session.registrations.ready
  await setIdentity({ handle: "me" })
  await session.requests.add({
    id: "r1",
    contactTag: "alice",
    amountAtomic: "42000000000000000000",
    tokenDecimals: 18,
    asset: "DAI",
    direction: "incoming",
    status: "pending",
    createdAt: Date.now() - 60_000,
    kind: "contact",
  })
  sheets = []
  unsubscribe = onReported((sheet) => sheets.push(sheet))
  container = document.createElement("div")
  document.body.append(container)
  root = pageRoot(container)
})
afterEach(async () => {
  unsubscribe()
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
})

async function requestButton(label: RegExp) {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/contacts/alice"]}>
        <Routes>
          <Route path="/contacts/:idOrTag" element={<ContactDetailScreen />} />
        </Routes>
      </MemoryRouter>,
    ),
  )
  return vi.waitFor(() => {
    const button = Array.from(container.querySelectorAll("button")).find((b) =>
      label.test(b.textContent ?? ""),
    )
    expect(button).toBeDefined()
    return button!
  })
}

it("opens the error sheet with request.unread's words when Send can't read the request", async () => {
  const pay = await requestButton(new RegExp(`^${copy.actions.pay.replace("{amount}", ".+")}$`))
  vi.spyOn(session.requests, "all").mockRejectedValue(new Error("disk full"))
  await act(async () => pay.click())
  await vi.waitFor(() =>
    expect(sheets.map((s) => s.message)).toEqual([errorMessage(new WalletError("request.unread"))]),
  )
})

it("opens the error sheet with request.undeclined's words when a decline fails", async () => {
  vi.spyOn(session.requests, "decline").mockRejectedValue(new Error("disk full"))
  const decline = await requestButton(new RegExp(`^${copy.actions.decline}$`))
  await act(async () => decline.click())
  await vi.waitFor(() =>
    expect(sheets.map((s) => s.message)).toEqual([
      errorMessage(new WalletError("request.undeclined")),
    ]),
  )
})
