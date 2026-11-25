/** Settings' Appearance control is a view over the page theme, the Store the phone menu's control writes. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { closeSession } from "../../../src/session/session"
import type { Session } from "@obsidion/front-core"
import { SettingsScreen } from "../../../src/ui/screens/SettingsScreen"
import copy from "../../../src/ui/screens/SettingsScreen.copy"
import { openTestSession } from "../../support/session"

let host: HTMLDivElement
let root: Root
let session: Session

const segment = (label: string) =>
  [
    ...host.querySelectorAll<HTMLButtonElement>(
      `[role="tablist"][aria-label="${copy.appearance}"] [role="tab"]`,
    ),
  ].find((tab) => tab.textContent === label)!
const selected = () =>
  [copy.light, copy.dark].find((label) => segment(label).getAttribute("aria-selected") === "true")

beforeEach(async () => {
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
  session = openTestSession()
  await session.registrations.ready
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SettingsScreen />
      </MemoryRouter>,
    ),
  )
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  closeSession()
})

describe("Appearance control", () => {
  it("turns the page theme light and back to dark", () => {
    expect(selected()).toBe(copy.dark)
    act(() => segment(copy.light).click())
    expect(session.page.theme.current.get()).toBe("light")
    expect(selected()).toBe(copy.light)
    act(() => segment(copy.dark).click())
    expect(session.page.theme.current.get()).toBe("dark")
    expect(selected()).toBe(copy.dark)
  })

  it("follows the theme set from elsewhere, such as the phone menu's control", () => {
    act(() => session.page.theme.set("light"))
    expect(selected()).toBe(copy.light)
    act(() => session.page.theme.set("dark"))
    expect(selected()).toBe(copy.dark)
  })
})
