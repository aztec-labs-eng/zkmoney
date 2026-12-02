/** Guards: the wallet's entry takes the page's uncaught failures before any host mounts. */
import { afterEach, expect, it, vi } from "vitest"
import { startWalletBoot } from "../../src/walletBoot"
import { captureLanding } from "../../src/lib/trafficSource"

afterEach(() => vi.unstubAllGlobals())

/** Whether a listener took the rejection: the page's handler prevents the console's default. */
function rejectionTaken(): boolean {
  const event = Object.assign(new Event("unhandledrejection", { cancelable: true }), {
    reason: new Error("boot"),
  })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

it("takes the page's unhandled rejections from the wallet's start, before a host mounts", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  )
  expect(rejectionTaken()).toBe(false)
  startWalletBoot(captureLanding(Date.now()))
  expect(rejectionTaken()).toBe(true)
})
