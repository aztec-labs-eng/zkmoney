/** Guards: the ticket intro hands the signup form back, and is saved as seen only after. */
import { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { GoldenTicketIntro } from "../../../src/ui/onboarding/steps/GoldenTicketHead"
import { testCore, pageRoot } from "../../support/page"
import { openTestSession } from "../../support/session"

const ONE = 10n ** 18n

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

/** A phone-width screen whose `(min-width: 960px)` query can be made to match later. */
function stubPhoneScreen() {
  let narrow = true
  const listeners = new Map<string, () => void>()
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      if (query.includes("max-width")) return narrow
      if (query.includes("min-width")) return !narrow
      return false
    },
    addEventListener: (_: string, fn: () => void) => listeners.set(query, fn),
    removeEventListener: () => listeners.delete(query),
  }))
  return {
    widen: () => {
      narrow = false
      listeners.get("(min-width: 960px)")?.()
    },
  }
}

async function renderIntro(onGone: () => void) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement("div")
  const root = pageRoot(container)
  await act(async () =>
    root.render(
      <GoldenTicketIntro amount={25n * ONE} tokenDecimals={18} tokenSymbol="DAI" onGone={onGone} />,
    ),
  )
  return { container, unmount: () => act(async () => root.unmount()) }
}

describe("GoldenTicketIntro", () => {
  beforeEach(() => void openTestSession())
  afterEach(() => {
    delete (HTMLElement.prototype as { getAnimations?: unknown }).getAnimations
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it("hands the form back when the screen widens past the art breakpoint", async () => {
    const screen = stubPhoneScreen()
    const onGone = vi.fn()
    const { container, unmount } = await renderIntro(onGone)
    expect(container.querySelector(".ww-ticket-intro")).not.toBeNull()
    await act(async () => screen.widen())
    expect(onGone).toHaveBeenCalledTimes(1)
    expect(container.querySelector(".ww-ticket-intro")).toBeNull()
    await unmount()
  })

  it("is seen once it hands the form back, not while it covers it", async () => {
    const screen = stubPhoneScreen()
    const { unmount } = await renderIntro(() => {})
    await testCore().database.write(async () => {})
    expect(testCore().device.get().ticketIntroSeen).toBe(false)
    await act(async () => screen.widen())
    await testCore().database.write(async () => {})
    expect(testCore().device.get().ticketIntroSeen).toBe(true)
    await unmount()
  })

  it("hands the form back at once when its stylesheet runs no leaving animation", async () => {
    stubPhoneScreen()
    const onGone = vi.fn()
    const { container, unmount } = await renderIntro(onGone)
    await act(async () => container.querySelector("button")!.click())
    expect(onGone).toHaveBeenCalledTimes(1)
    expect(container.querySelector(".ww-ticket-intro")).toBeNull()
    await unmount()
  })

  it.each([
    ["finishes", (settle: { finish: () => void; cancel: () => void }) => settle.finish()],
    ["is cancelled", (settle: { finish: () => void; cancel: () => void }) => settle.cancel()],
  ])("hands the form back once its leaving animation %s", async (_n, end) => {
    stubPhoneScreen()
    // The leaving animation runs, as the stylesheet's does on a phone.
    const settle = { finish: () => {}, cancel: () => {} }
    const finished = new Promise<void>((resolve, reject) => {
      settle.finish = resolve
      settle.cancel = () => reject(new DOMException("cancelled", "AbortError"))
    })
    Object.defineProperty(HTMLElement.prototype, "getAnimations", {
      configurable: true,
      value: () => [{ finished }],
    })
    const onGone = vi.fn()
    const { container, unmount } = await renderIntro(onGone)
    const intro = container.querySelector<HTMLButtonElement>(".ww-ticket-intro")!
    await act(async () => intro.click())
    expect(intro.dataset.leaving).toBe("true")
    expect(onGone).not.toHaveBeenCalled()
    await act(async () => end(settle))
    expect(onGone).toHaveBeenCalledTimes(1)
    await unmount()
  })

  it("hands nothing back when it goes before its leaving animation ends", async () => {
    stubPhoneScreen()
    let finish = () => {}
    const finished = new Promise<void>((resolve) => (finish = resolve))
    Object.defineProperty(HTMLElement.prototype, "getAnimations", {
      configurable: true,
      value: () => [{ finished }],
    })
    const onGone = vi.fn()
    const { container, unmount } = await renderIntro(onGone)
    await act(async () => container.querySelector<HTMLButtonElement>(".ww-ticket-intro")!.click())
    await unmount()
    await act(async () => finish())
    expect(onGone).not.toHaveBeenCalled()
  })
})
