// Guard: the contacts surfaces say so once the inbox has stopped receiving requests.
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { memoryStore, type InboxState } from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/contacts/MessagingBanner.copy"
import { MessagingBanner } from "../../src/ui/contacts/MessagingBanner/MessagingBanner"
import { openTestSession } from "../support/session"
import { closeTestSession, pageRoot } from "../support/page"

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

/** Renders the banner over a session whose inbox reads `state`. */
async function shown(state: InboxState) {
  const session = openTestSession()
  Object.defineProperty(session, "xmtpCatchUp", {
    configurable: true,
    value: memoryStore(state).readonly,
  })
  await act(async () => root.render(<MessagingBanner />))
  return container.querySelector('[role="status"]')
}

describe("MessagingBanner", () => {
  it("says new requests can't arrive once the inbox has stopped", async () => {
    expect((await shown("stopped"))?.textContent).toBe(copy.inboxStopped)
  })

  it("shows nothing while the inbox runs", async () => {
    expect(await shown("ready")).toBeNull()
  })
})
