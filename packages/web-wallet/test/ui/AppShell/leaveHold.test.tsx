/** Guards: the shell shows no route from a sign-out's commit until the page reloads. */
import { act } from "react"
import { createRoot } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, expect, it } from "vitest"
import { closeSession } from "../../../src/session/session"
import { AppShell } from "../../../src/ui/AppShell/AppShell"
import { openTestSession } from "../../support/session"

const host = document.createElement("div")
const root = createRoot(host)
const shown = () => host.querySelector('[data-testid="route"]') !== null

afterEach(() => {
  act(() => root.unmount())
  closeSession()
})

it("shows no route while the page is leaving or stuck leaving", async () => {
  const open = openTestSession()
  await act(async () =>
    root.render(
      <MemoryRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route index element={<i data-testid="route" />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    ),
  )
  expect(shown()).toBe(true)
  act(() => open.leaving.set("leaving"))
  expect(shown()).toBe(false)
  act(() => open.leaving.set("stuck"))
  expect(shown()).toBe(false)
  act(() => open.leaving.set("no"))
  expect(shown()).toBe(true)
})
