/** Guards: on a computer that reaches no phone, the phone option opens a link there, never a prompt. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const { PhoneSteps } = await import("../../../src/features/identity/PhoneSteps")
const { openTestSession } = await import("../../support/session")
const { closeSession } = await import("../../../src/session/session")

/** Firefox on Linux reports no hybrid transport, so it never reaches a phone. */
const LINUX_FIREFOX_UA = "Mozilla/5.0 (X11; Linux x86_64; rv:139.0) Gecko/20100101 Firefox/139.0"

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(LINUX_FIREFOX_UA)
  openTestSession()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  closeSession()
  vi.restoreAllMocks()
})

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const tap = (id: string) => act(async () => byTestId(id)!.click())

async function sheet(phoneLink?: { invite?: string }) {
  const onChoose = vi.fn()
  await act(async () =>
    root.render(<PhoneSteps reach="no-hybrid" phoneLink={phoneLink} onChoose={onChoose} />),
  )
  return onChoose
}

describe("PhoneSteps where this computer reaches no phone", () => {
  it("opens on the phone, whose Continue shows the link with the invite and starts no prompt", async () => {
    const onChoose = await sheet({ invite: "abcd1234" })
    expect(byTestId("phone-steps")?.dataset.choice).toBe("phone")
    await tap("phone-steps-continue")
    expect(onChoose).not.toHaveBeenCalled()
    const url = new URL(byTestId("phone-link-url")!.textContent!)
    expect(url.origin).toBe(window.location.origin)
    expect(url.searchParams.get("invite")).toBe("abcd1234")
    expect(document.activeElement).toBe(byTestId("phone-link-copy"))
  })

  it("goes back from the link to the options", async () => {
    const onChoose = await sheet({})
    await tap("phone-steps-continue")
    await tap("phone-link-back")
    expect(byTestId("phone-link")).toBeNull()
    expect(byTestId("phone-steps")?.dataset.choice).toBe("phone")
    expect(document.activeElement).toBe(byTestId("phone-steps-choice"))
    expect(onChoose).not.toHaveBeenCalled()
  })

  it("offers no phone where the sheet can't hand the sign-up over, and Continue starts the key", async () => {
    const onChoose = await sheet()
    expect(byTestId("phone-steps")?.dataset.choice).toBe("key")
    await tap("phone-steps-continue")
    expect(byTestId("phone-link")).toBeNull()
    expect(onChoose.mock.calls[0]?.[0]).toBe("key")
  })
})
