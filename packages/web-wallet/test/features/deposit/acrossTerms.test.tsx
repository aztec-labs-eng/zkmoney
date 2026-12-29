/**
 * Across's terms on the real cross-chain reviews, a deposit from Base and a withdrawal to Base: the
 * send waits for the box, and an account that accepted these terms is not asked again. Each test
 * seeds the dev mock of its review, as the screenshots do, in a module graph of its own.
 */
import { act, createElement } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Page } from "../../../src/app/sessionDeps"
import copy from "../../../src/ui/parts/AcrossTerms/AcrossTerms.copy"

// Each test seeds a demo page in a fresh module graph; the first pays the cold transform.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const originalFetch = globalThis.fetch

let page: Page | null
let host: HTMLDivElement
let root: Root | undefined

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  sessionStorage.clear()
  vi.spyOn(console, "info").mockImplementation(() => {})
  page = null
  root = undefined
  host = document.createElement("div")
  document.body.append(host)
})

afterEach(async () => {
  if (root) act(() => root!.unmount())
  host.remove()
  const { closeTestSession } = await import("../../support/page")
  const { closeSession } = await import("../../../src/session/currentSession")
  closeTestSession()
  if (page) closeSession(page.current)
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

const settle = async () => {
  for (let i = 0; i < 20; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
}

/**
 * Seeds the dev mock at `path` and renders its screen. The session's services are ready, as a
 * signed-in account's are; `accepted` saves Across's terms first.
 */
async function openMock(path: string, { accepted = false } = {}) {
  window.history.replaceState({}, "", `${path}?demo=activity`)
  const { resolveBootConfig } = await import("../../../src/config/env")
  const { demoBootInput } = await import("../../../src/dev/demoProfile")
  const { createDemoMode } = await import("../../../src/dev/demoFlag")
  const { seedDemo } = await import("../../../src/dev/seedDemo")
  const { testErrors } = await import("../../support/errors")
  const boot = await resolveBootConfig(demoBootInput({}))
  page = await seedDemo("activity", boot, createDemoMode(), testErrors())
  const session = page!.current.open.get()!
  const { fixed } = await import("@obsidion/front-core")
  for (const name of ["wallet", "account", "token", "contractService"])
    Object.defineProperty(session, name, { configurable: true, value: fixed(name, {}) })
  if (accepted) {
    const { ACROSS_TERMS } = await import("@obsidion/wallet-features/flows/useAcrossTerms")
    await session.termsAcceptances.accept(ACROSS_TERMS)
  }

  const { CurrentSessionContext } = await import("../../../src/session/currentSession")
  const { DevMock } = await import("../../../src/app/devRoutes")
  const { uiRoot } = await import("../../support/uiRoot")
  const { MemoryRouter, Route, Routes } = await import("react-router-dom")
  const { ScreeningProvider } = await import("@obsidion/front-core/react")
  const area = path.split("/")[3] as "deposit" | "withdraw"
  root = uiRoot(host, (children) =>
    createElement(CurrentSessionContext.Provider, { value: page!.current }, children),
  )
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[path]}>
        <ScreeningProvider screenings={page!.screening}>
          <Routes>
            <Route
              path={`/dev/mock/${area}/:name`}
              element={<DevMock area={area} node={{} as never} />}
            />
          </Routes>
        </ScreeningProvider>
      </MemoryRouter>,
    ),
  )
  await settle()
}

const byTestId = <T extends HTMLElement>(id: string) =>
  document.querySelector<T>(`[data-testid="${id}"]`)
const termsBox = () => byTestId<HTMLInputElement>("across-terms-accept")

describe.each([
  { review: "a deposit from Base", path: "/dev/mock/deposit/bridge-review", send: "bridge-in-send" },
  {
    review: "a withdrawal to Base",
    path: "/dev/mock/withdraw/review-bridge",
    send: "withdraw-confirm",
  },
])("Across's terms on $review", ({ path, send }) => {
  const action = () => byTestId<HTMLButtonElement>(send)!

  it("holds the send until the box is ticked", async () => {
    await openMock(path)
    expect(byTestId("across-terms")?.textContent).toContain(copy.powered)
    expect(termsBox()!.checked).toBe(false)
    expect(action().disabled).toBe(true)

    await act(async () => termsBox()!.click())
    await expect.poll(() => action().disabled).toBe(false)
    // Unticked again, the box alone holds a send that is otherwise ready.
    await act(async () => termsBox()!.click())
    expect(action().disabled).toBe(true)
  })

  it("asks nothing of an account that accepted these terms", async () => {
    await openMock(path, { accepted: true })
    expect(byTestId("across-terms")?.textContent).toContain(copy.powered)
    expect(termsBox()).toBeNull()
    await expect.poll(() => action().disabled).toBe(false)
  })
})

it("keeps the acceptance once a deposit from Base is sent", async () => {
  await openMock("/dev/mock/deposit/bridge-review")
  await act(async () => termsBox()!.click())
  await act(async () => byTestId<HTMLButtonElement>("bridge-in-send")!.click())
  const { termsAccepted } = await import("@obsidion/front-core")
  const { ACROSS_TERMS } = await import("@obsidion/wallet-features/flows/useAcrossTerms")
  const { termsAcceptances } = page!.current.open.get()!
  await expect
    .poll(() => termsAccepted(termsAcceptances.view.get().records, ACROSS_TERMS))
    .toBe(true)
})
