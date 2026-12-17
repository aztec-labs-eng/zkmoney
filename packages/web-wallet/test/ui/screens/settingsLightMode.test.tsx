/** Settings' Appearance control is a view over the page theme, the Store the phone menu's control writes. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { Session } from "@obsidion/front-core"
import { SettingsScreen } from "../../../src/ui/settings/SettingsScreen"
import { ShellActionsContext } from "../../../src/ui/shell/AppShell/AppShell"
import copy from "@obsidion/wallet-features/settings/SettingsScreen/SettingsScreen.copy"
import { openTestSession } from "../../support/session"
import { closeTestSession, pageRoot } from "../../support/page"

const shellActions = {
  openReceive: () => {},
  openScanner: () => {},
  scannerAvailable: false,
  logOut: () => {},
}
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
  root = pageRoot(host)
  session = openTestSession()
  await session.registrations.ready
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ShellActionsContext.Provider value={shellActions}>
          <SettingsScreen />
        </ShellActionsContext.Provider>
      </MemoryRouter>,
    ),
  )
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  closeTestSession()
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
