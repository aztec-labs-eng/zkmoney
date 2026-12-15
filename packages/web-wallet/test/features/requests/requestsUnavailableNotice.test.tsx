// Guard: a failed contacts read shows unavailable, not empty, and a failed decline opens the error
// sheet once.
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type StoredRequest } from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/requests/NonContactRequestsScreen/NonContactRequestsScreen.copy"
import { NonContactRequestsScreen } from "../../../src/ui/requests/NonContactRequestsScreen"
import { errorMessage } from "../../../src/errors/catalog"
import type { ErrorModalPayload } from "../../../src/errors/errorModal"
import { onReported } from "../../support/errors"
import { openTestSession } from "../../support/session"
import { closeTestSession, pageRoot } from "../../support/page"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
})

const tryAgain = () =>
  container.querySelector<HTMLButtonElement>('[data-testid="requests-unavailable"] button') ??
  undefined

describe("RequestsUnavailableNotice", () => {
  it("shows on a failed contact book with a Try again", async () => {
    const view = memoryStore({ records: [], loaded: false, failed: true }).readonly
    await openTestSession({ contacts: { view } }).registrations.ready
    await act(async () =>
      root.render(
        <MemoryRouter>
          <NonContactRequestsScreen Payer={() => null} />
        </MemoryRouter>,
      ),
    )
    expect(container.querySelector('[data-testid="requests-unavailable"]')).not.toBeNull()
    expect(tryAgain()).toBeDefined()
  })
})

describe("declining a request from someone outside the contact book", () => {
  const pending = (id: string, contactTag: string): StoredRequest => ({
    id,
    contactTag,
    amountAtomic: "42000000000000000000",
    tokenDecimals: 18,
    asset: "DAI",
    direction: "incoming",
    status: "pending",
    createdAt: Date.now() - 60_000,
    kind: "contact",
  })
  let sheets: ErrorModalPayload[]
  let unsubscribe: () => void
  beforeEach(() => {
    sheets = []
    unsubscribe = onReported((sheet) => sheets.push(sheet))
  })
  afterEach(() => unsubscribe())

  /** Three pending requests; a decline of one `failing` names rejects. */
  async function open(failing: readonly string[]) {
    const session = openTestSession({ wallet: { networkId: "0xnet" } })
    await session.registrations.ready
    await session.requests.add(pending("r1", "mina"))
    await session.requests.add(pending("r2", "nora"))
    await session.requests.add(pending("r3", "olga"))
    const declined = session.requests.decline.bind(session.requests)
    vi.spyOn(session.requests, "decline").mockImplementation((id) =>
      failing.includes(id) ? Promise.reject(new Error("disk full")) : declined(id),
    )
    await act(async () =>
      root.render(
        <MemoryRouter>
          <NonContactRequestsScreen Payer={() => null} />
        </MemoryRouter>,
      ),
    )
    return session
  }
  const button = (label: string) =>
    vi.waitFor(() => {
      const found = Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent === label,
      )
      expect(found).toBeDefined()
      return found!
    })
  const undeclined = () => errorMessage(new WalletError("request.undeclined"))

  it("opens the error sheet when a decline fails", async () => {
    await open(["r1", "r2", "r3"])
    const decline = await button(copy.decline)
    await act(async () => decline.click())
    await vi.waitFor(() => expect(sheets.map((s) => s.message)).toEqual([undeclined()]))
  })

  it("declines the rest, then opens one sheet, when Decline all's declines fail", async () => {
    const session = await open(["r1", "r2"])
    const declineAll = await button(copy.declineAll)
    await act(async () => declineAll.click())
    // The button comes back once the loop has run past every request.
    await vi.waitFor(() => expect(declineAll.disabled).toBe(false))
    expect(sheets.map((s) => s.message)).toEqual([undeclined()])
    expect((await session.requests.get("r3"))?.status).toBe("declined")
    expect((await session.requests.get("r1"))?.status).toBe("pending")
    expect((await session.requests.get("r2"))?.status).toBe("pending")
  })
})
