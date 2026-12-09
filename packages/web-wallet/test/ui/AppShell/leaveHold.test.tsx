/**
 * Guards: the shell shows no route from a sign-out's commit until the page reloads, and a stuck
 * sign-out keeps its retry on the page.
 */
import { act } from "react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, expect, it } from "vitest"
import { AppShell } from "../../../src/ui/shell/AppShell/AppShell"
import { closeTestSession, pageRoot } from "../../support/page"
import { openTestSession } from "../../support/session"

const host = document.createElement("div")
let root: ReturnType<typeof pageRoot>
const shown = () => host.querySelector('[data-testid="route"]') !== null

/** The shell over one route, which shows while the page is not leaving. */
const mountShell = () =>
  act(async () =>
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

beforeEach(() => {
  root = pageRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  closeTestSession()
})

it("shows no route while the page is leaving or stuck leaving", async () => {
  const open = openTestSession()
  await mountShell()
  expect(shown()).toBe(true)
  act(() => open.leaving.set("leaving"))
  expect(shown()).toBe(false)
  act(() => open.leaving.set("stuck"))
  expect(shown()).toBe(false)
  act(() => open.leaving.set("no"))
  expect(shown()).toBe(true)
})

it("keeps a stuck sign-out's retry on the page, which stops the wallet again", async () => {
  const open = openTestSession()
  await mountShell()
  act(() => open.leaving.set("stuck"))
  const retry = host.querySelector<HTMLButtonElement>('[data-testid="leave-retry"]')
  expect(retry).not.toBeNull()
  act(() => retry!.click())
  expect(open.leaving.get()).toBe("stopping")
  expect(host.querySelector('[data-testid="leave-retry"]')).toBeNull()
})
