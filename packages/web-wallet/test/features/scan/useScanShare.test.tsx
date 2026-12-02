// Guard: one handoff, no late Close, and an identity, route or scan change drops a pending scan.
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { pageRoot } from "../../support/page"
import { useScanShare } from "../../../src/ui/scan/useScanShare"
import type { ScanResult } from "@obsidion/wallet-features/scan/scanHandoff"

let root: Root
let host: HTMLDivElement
let opener: HTMLButtonElement
let fallback: HTMLButtonElement
let flow: ReturnType<typeof useScanShare>
let options: Parameters<typeof useScanShare>[0]
function Harness() {
  flow = useScanShare(options)
  return null
}
const render = () => act(() => root.render(<Harness />))
const run = (fn: () => void) => act(fn)
const id = () => flow.session!.id
beforeEach(() => {
  host = document.createElement("div")
  opener = document.createElement("button")
  fallback = document.createElement("button")
  document.body.append(host, opener, fallback)
  root = pageRoot(host)
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList)
  options = {
    routeKey: "home",
    identityKey: "alice",
    scanAvailable: true,
    fallback: () => fallback,
    resolve: vi.fn(
      async () =>
        ({
          kind: "destination",
          destination: { to: "/contacts", state: { searchTag: "bob" } },
        } as ScanResult),
    ),
    onDestination: vi.fn(),
  }
  render()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  opener.remove()
  fallback.remove()
  vi.restoreAllMocks()
})
describe("scanner opening", () => {
  it("hands off once and ignores delayed Close without taking destination focus", () => {
    run(() => flow.open(opener))
    const departed = id()
    options.onDestination = vi.fn(() => fallback.focus())
    render()
    run(() => flow.destination(departed, { to: "/contacts" }))
    run(() => {
      flow.close(departed)
      flow.destination(departed, { to: "/connect#stale" })
    })
    expect(flow.session).toBeNull()
    expect(options.onDestination).toHaveBeenCalledOnce()
    expect(options.onDestination).toHaveBeenCalledWith({ to: "/contacts" })
    expect(document.activeElement).toBe(fallback)
  })
  it.each(["scanAvailable", "identityKey", "routeKey"] as const)(
    "invalidates capture and pending resolution after %s changes",
    async (key) => {
      let complete!: (value: ScanResult) => void
      options.resolve = vi.fn(
        () =>
          new Promise<ScanResult>((resolve) => {
            complete = resolve
          }),
      )
      render()
      run(() => flow.open(opener))
      const old = id()
      const pending = flow.resolve(old, "@bob")
      options = { ...options, [key]: key === "scanAvailable" ? false : "changed" }
      render()
      expect(flow.session).toBeNull()
      complete({ kind: "destination", destination: { to: "/contacts" } })
      expect((await pending).kind).toBe("error")
      run(() => flow.destination(old, { to: "/contacts" }))
      expect(options.onDestination).not.toHaveBeenCalled()
    },
  )
  it("returns focus to the opener when its opening lapses", () => {
    run(() => flow.open(opener))
    options = { ...options, identityKey: "changed" }
    render()
    expect(flow.session).toBeNull()
    expect(document.activeElement).toBe(opener)
  })
  it.each(["scanAvailable", "identityKey", "routeKey"] as const)(
    "keeps a lapsed opening closed when its %s returns",
    (key) => {
      run(() => flow.open(opener))
      const held = options
      options = { ...options, [key]: key === "scanAvailable" ? false : "changed" }
      render()
      options = held
      render()
      expect(flow.session).toBeNull()
    },
  )
})
