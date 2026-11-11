/** The Settings line for the private relay: its name, a visible degraded state, or nothing. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it } from "vitest"
import { RelayRow } from "../../../src/ui/RelayRow/RelayRow"
import copy from "../../../src/ui/relay.copy"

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
  ["a direct build", undefined, { shown: undefined, degraded: false }],
  [
    "an unlabeled relay",
    { relayName: "relay-a", degraded: false },
    { shown: "relay-a", degraded: false },
  ],
  [
    "a labeled stand-in",
    { relayName: "standin", degraded: true },
    { shown: copy.labels.standin, degraded: true },
  ],
])("on %s", async (_, ohttp, want) => {
  await act(async () => root.render(<RelayRow ohttp={ohttp} />))
  const row = container.querySelector(".zkm-settings-row__label")
  expect(row !== null).toBe(want.shown !== undefined)
  if (want.shown) expect(container.textContent).toContain(want.shown)
  expect(container.querySelector('[data-testid="relay-degraded"]') !== null).toBe(want.degraded)
})
