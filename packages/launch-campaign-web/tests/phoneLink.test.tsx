// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://launch.zk.money/"}
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { OPEN_IN_BROWSER_COPY, PHONE_HELP_COPY } from "@obsidion/passkey-web"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const qr = vi.hoisted(() => ({ fails: false }))
vi.mock("uqr", async (orig) => {
  const actual = (await orig()) as typeof import("uqr")
  return {
    ...actual,
    renderSVG: (...args: Parameters<typeof actual.renderSVG>) => {
      if (qr.fails) throw new Error("too long")
      return actual.renderSVG(...args)
    },
  }
})

const { PhoneLink } = await import("../src/components/PhoneLink")

const WITH_INVITE = "https://launch.zk.money/?invite=bcd2345&via=phone_link"
const WITHOUT_INVITE = "https://launch.zk.money/?via=phone_link"

let container: HTMLDivElement
let root: Root
const onCopy = vi.fn()
const onBack = vi.fn()

beforeEach(() => {
  qr.fails = false
  onCopy.mockReset()
  onBack.mockReset()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete (navigator as { clipboard?: unknown }).clipboard
})

const show = (url: string) =>
  act(async () => root.render(<PhoneLink url={url} onCopy={onCopy} onBack={onBack} />))
const button = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === text)!

describe("the phone link panel", () => {
  it("draws the link as a labelled QR code beside the address", async () => {
    await show(WITH_INVITE)
    const tile = container.querySelector('[role="img"]')!
    expect(tile.getAttribute("aria-label")).toBe(PHONE_HELP_COPY.link.qrLabel)
    expect(tile.querySelector("svg")).not.toBeNull()
    expect(container.querySelector(".lcw-escape__url")!.textContent).toBe(WITH_INVITE)
  })

  it("says the invite is kept only when the link carries one", async () => {
    await show(WITH_INVITE)
    expect(container.textContent).toContain(PHONE_HELP_COPY.link.inviteKept)
    await show(WITHOUT_INVITE)
    expect(container.textContent).not.toContain(PHONE_HELP_COPY.link.inviteKept)
  })

  it("copies the link and says so", async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    await show(WITH_INVITE)
    await act(async () => button(OPEN_IN_BROWSER_COPY.copyLink).click())
    expect(writeText).toHaveBeenCalledWith(WITH_INVITE)
    expect(onCopy).toHaveBeenCalledOnce()
    expect(button(OPEN_IN_BROWSER_COPY.copied)).toBeDefined()
    expect(container.textContent).toContain(OPEN_IN_BROWSER_COPY.copiedStatus)
  })

  it("says how to copy by hand when the clipboard refuses", async () => {
    const writeText = vi.fn(() => Promise.reject(new Error("denied")))
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    await show(WITH_INVITE)
    await act(async () => button(OPEN_IN_BROWSER_COPY.copyLink).click())
    expect(container.textContent).toContain(OPEN_IN_BROWSER_COPY.copyFailed)
  })

  it("keeps the address and Copy link when the code can't be drawn", async () => {
    qr.fails = true
    await show(WITH_INVITE)
    expect(container.querySelector('[role="img"]')).toBeNull()
    expect(container.querySelector(".lcw-escape__url")!.textContent).toBe(WITH_INVITE)
    expect(button(OPEN_IN_BROWSER_COPY.copyLink)).toBeDefined()
  })

  it("goes back", async () => {
    await show(WITH_INVITE)
    await act(async () => button("Back").click())
    expect(onBack).toHaveBeenCalledOnce()
  })
})
