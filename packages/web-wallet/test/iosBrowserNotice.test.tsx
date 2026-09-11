/** The iOS browser notice shows on a phone in a non-Safari iOS browser and for nothing else. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock("@obsidion/web-ds", () => ({ Icon: () => <i /> }))

const { IosBrowserNotice } = await import("../src/features/identity/IosBrowserNotice")

const IOS_CHROME =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/137.0.0.0 Mobile/15E148 Safari/604.1"
const IOS_FIREFOX =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/140.0 Mobile/15E148 Safari/605.1.15"
const IOS_WEBVIEW =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"
const IOS_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1"
const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36"
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36"

const ua = Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent")!
const claim = (value: string) =>
  Object.defineProperty(navigator, "userAgent", { value, configurable: true })

let container: HTMLDivElement
let root: Root
// Every render is a fresh mount: the detection runs once per mount, so a changed user-agent only
// counts against a new tree.
const render = (onContinue?: () => void) =>
  act(async () => {
    root.render(<IosBrowserNotice onContinue={onContinue} />)
    await new Promise((r) => setTimeout(r, 0))
  })
const notice = () => container.querySelector('[data-testid="ios-browser-notice"]')
const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Object.defineProperty(navigator, "userAgent", ua)
})

describe("IosBrowserNotice", () => {
  it.each([
    ["Chrome", IOS_CHROME],
    ["Firefox", IOS_FIREFOX],
    ["an in-app web view", IOS_WEBVIEW],
  ])("warns a phone in %s on iOS and offers the link to copy", async (_name, agent) => {
    claim(agent)
    await render()
    expect(notice()).not.toBeNull()
    expect(byTestId("ios-browser-copy-link")).not.toBeNull()
    expect(byTestId("ios-browser-continue")).toBeNull()
  })

  it("offers to continue anyway only when the screen can open the prompt", async () => {
    claim(IOS_CHROME)
    const onContinue = vi.fn()
    await render(onContinue)
    await act(async () => byTestId("ios-browser-continue")!.click())
    expect(onContinue).toHaveBeenCalledTimes(1)
  })

  it("stays quiet in Safari on iOS", async () => {
    claim(IOS_SAFARI)
    await render()
    expect(notice()).toBeNull()
  })

  it.each([
    ["a laptop", MAC_CHROME],
    ["Android", ANDROID_CHROME],
  ])("stays quiet on %s, whatever the browser", async (_name, agent) => {
    claim(agent)
    await render()
    expect(notice()).toBeNull()
  })
})
