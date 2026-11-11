/** The Settings line for the private relay: its name, a visible degraded state, or nothing. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it } from "vitest"
import { RelayRow } from "../../../src/ui/RelayRow/RelayRow"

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
})

it.each([
  ["a direct build", undefined, { shown: false, degraded: false }],
  ["the pinned relay", { relayName: "relay-a", degraded: false }, { shown: true, degraded: false }],
  ["a stand-in relay", { relayName: "stand-in", degraded: true }, { shown: true, degraded: true }],
])("on %s", async (_, ohttp, want) => {
  await act(async () => root.render(<RelayRow ohttp={ohttp} />))
  expect(container.childElementCount > 0).toBe(want.shown)
  if (ohttp) expect(container.textContent).toContain(ohttp.relayName)
  expect(container.querySelector('[data-testid="relay-degraded"]') !== null).toBe(want.degraded)
})
