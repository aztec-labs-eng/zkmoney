/** The bell follows what it reads: a new scope lists it again, and a new Session builds it again. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  memoryStore,
  type Namespace,
  type NotificationEntry,
  type Session,
} from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { switchSession, type PageSessionDeps } from "../../../src/session/session"
import { NotificationsBell } from "../../../src/ui/shell/NotificationsBell/NotificationsBell"
import { leaveTestPage, pageRoot, testPage } from "../../support/page"

const VISITOR: Namespace = { id: null, prefix: "" }
const ACCOUNT: Namespace = { id: "acct-a", prefix: "a." }

/** A scope that admits one contact's entry, keyed by that contact. */
const only = (address: string) => ({
  key: address,
  entry: (entry: NotificationEntry) => entry.id === `contact:added:${address}`,
  operation: () => false,
})

let host: HTMLDivElement
let root: Root
let deps: PageSessionDeps

beforeEach(() => {
  deps = pageSessionDeps(testPage())
  host = document.createElement("div")
  document.body.append(host)
  root = pageRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  leaveTestPage()
})

/**
 * Makes the namespace's Session current, booted so that its bell's list is complete. A hand-off
 * replaces an open Session whose account record failed to open.
 */
async function current(namespace: Namespace, handoff?: ObsidionAccount): Promise<Session> {
  let session!: Session
  await act(async () => {
    session = switchSession(namespace, deps, handoff)
    session.milestones.mark("firstBalance")
    session.milestones.mark("depositsReplayed")
    session.milestones.mark("historyAtHead")
    await Promise.all([session.notifications.ready, session.operations.ready])
    await vi.waitFor(() => expect(session.bell.get().sources.loaded).toBe(true))
  })
  return session
}

const show = (scope?: ReturnType<typeof only>) =>
  act(async () =>
    root.render(
      <MemoryRouter>
        <NotificationsBell place="page" scope={scope} />
      </MemoryRouter>,
    ),
  )

/** A contact added now in the Session's own Stores, first seen as the bell's writer stamps it. */
const add = (session: Session, address: string) =>
  act(async () => {
    const id = `contact:added:${address}`
    const at = session.page.now()
    await session.notifications.record({
      id,
      at,
      kind: "contactAdded",
      data: { address, contactId: address },
    })
    await session.notifications.observe([{ id }], [], at, true)
  })

const toast = () => host.querySelector(".ww-notifications__toast")

describe("NotificationsBell", () => {
  it("drops the old scope's toast on the render that brings a new scope", async () => {
    const session = await current(VISITOR)
    await show(only("0xa"))
    await add(session, "0xa")
    expect(toast()).not.toBeNull()
    await show(only("0xb"))
    expect(toast()).toBeNull()
  })

  it("builds its flow again over the account's Session when that replaces the visitor's", async () => {
    await current(VISITOR)
    await show()
    const account = await current(ACCOUNT)
    await add(account, "0xa")
    expect(toast()).not.toBeNull()
  })

  it("builds its flow again over a Session that replaces the account's in its namespace", async () => {
    const account = await current(ACCOUNT)
    await show()
    Object.defineProperty(account, "accountRecord", {
      configurable: true,
      value: { view: memoryStore({ value: undefined, loaded: true, failed: true }).readonly },
    })
    const reopened = await current(ACCOUNT, {} as ObsidionAccount)
    expect(reopened).not.toBe(account)
    await add(reopened, "0xa")
    expect(toast()).not.toBeNull()
  })
})
