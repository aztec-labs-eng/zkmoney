/** What the activity host does for the rows it serves when an action fails. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import type { Session } from "@obsidion/front-core"
import { errorMessage } from "../../../src/errors/catalog"
import { subscribeErrorModal, type ErrorModalPayload } from "../../../src/errors/errorModal"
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
const { ActivityDetailHost, useActivityHost } = await import(
  "../../../src/ui/activity/ActivityDetailHost/ActivityDetailHost"
)
type ActivityHost = ReturnType<typeof useActivityHost>

let root: Root
let container: HTMLDivElement
let session: Session
let host: ActivityHost
let sheets: ErrorModalPayload[]
let unsubscribe: () => void

function Row() {
  host = useActivityHost()
  return null
}

beforeEach(async () => {
  session = openTestSession({ wallet: { networkId: "0xnet" } })
  await session.registrations.ready
  sheets = []
  unsubscribe = subscribeErrorModal((sheet) => sheets.push(sheet))
  container = document.createElement("div")
  document.body.append(container)
  root = pageRoot(container)
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ActivityDetailHost>
          <Row />
        </ActivityDetailHost>
      </MemoryRouter>,
    ),
  )
})
afterEach(async () => {
  unsubscribe()
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
})

it("opens the error sheet with request.undeclined's words when a decline fails", async () => {
  await session.requests.add({
    id: "r1",
    contactTag: "mina",
    amount: 42,
    asset: "DAI",
    direction: "incoming",
    status: "pending",
    createdAt: Date.now() - 60_000,
    kind: "contact",
  })
  vi.spyOn(session.requests, "decline").mockRejectedValue(new Error("disk full"))
  await act(async () => host.decline("r1"))
  await vi.waitFor(() =>
    expect(sheets.map((s) => s.message)).toEqual([
      errorMessage(new WalletError("request.undeclined")),
    ]),
  )
})
