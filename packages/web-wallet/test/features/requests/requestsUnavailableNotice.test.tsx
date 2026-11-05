/** A contact book that failed to load hides the requests sent to the user and offers a reload. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { memoryStore } from "@obsidion/front-core"
import { NonContactRequestsScreen } from "../../../src/features/requests/NonContactRequestsScreen"
import { RequestsUnavailableNotice } from "../../../src/features/requests/RequestsUnavailableNotice/RequestsUnavailableNotice"
import { closeSession } from "../../../src/session/session"
import { openTestSession } from "../../support/session"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  closeSession()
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
          <NonContactRequestsScreen />
        </MemoryRouter>,
      ),
    )
    expect(container.querySelector('[data-testid="requests-unavailable"]')).not.toBeNull()
    expect(tryAgain()).toBeDefined()
  })

  it("reloads the page on Try again", async () => {
    const reload = vi.fn()
    await act(async () => root.render(<RequestsUnavailableNotice reload={reload} />))
    await act(async () => tryAgain()!.click())
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
