/**
 * The shipped-configuration notice cannot reload over a running proof, and the relay notice shows
 * beside a profile notice. The view decides both, so they are pinned here.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { startTabBoundOperation } from "../support/operations"
import { BakedProfileNotice, ConfigNotices } from "../../src/ui/ConfigNotice"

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

it("cannot reload over a running proof", async () => {
  const reload = vi.fn()
  const end = await startTabBoundOperation()
  await act(async () => {
    root.render(<BakedProfileNotice publishedAt="2026-08-12T00:00:00.000Z" reload={reload} />)
  })
  const button = container.querySelector("button")!
  expect(button.disabled).toBe(true)
  await act(async () => end())
  expect(button.disabled).toBe(false)
})

const BAKED = { publishedAt: "2026-08-12T00:00:00.000Z" }
const CUSTOM = "https://config.example.org/profile.json"
const tones = () =>
  [...container.querySelectorAll("[role=status]")].map((strip) =>
    strip.classList.contains("ww-config-notice--danger") ? "danger" : "warning",
  )

it.each([
  ["a baked profile beside the relay", { bakedProfile: BAKED }, ["warning", "warning"]],
  ["a custom profile beside the relay", { customProfileUrl: CUSTOM }, ["danger", "warning"]],
  [
    "the baked profile over a custom one",
    { bakedProfile: BAKED, customProfileUrl: CUSTOM },
    ["warning", "warning"],
  ],
])("shows %s", async (_, profile, expected) => {
  await act(async () => {
    root.render(<ConfigNotices {...profile} relayDegraded />)
  })
  expect(tones()).toEqual(expected)
})
