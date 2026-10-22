import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"

const startup = vi.hoisted(() => ({ root: null as Root | null }))

vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>()
  return {
    ...actual,
    default: {
      ...actual.default,
      lazy: () =>
        actual.lazy(async () => {
          throw new TypeError("Failed to fetch dynamically imported module: /src/walletBoot.tsx")
        }),
    },
  }
})
vi.mock("react-dom/client", async (original) => {
  const actual = await original<typeof import("react-dom/client")>()
  return {
    ...actual,
    createRoot: (...args: Parameters<typeof actual.createRoot>) => {
      startup.root = actual.createRoot(...args)
      return startup.root
    },
  }
})
vi.mock("../src/browserSupport", () => ({ missingBrowserFeatures: () => [] }))
vi.mock("../src/config/profilePrefetch", () => ({ prefetchProfile: vi.fn() }))
vi.mock("../src/lib/trafficSource", () => ({ captureLandingSource: vi.fn() }))
vi.mock("../src/platform/desktopBridge", () => ({ DESKTOP_SETTINGS_PATH: "/settings" }))
vi.mock("../src/ui/ResetScreen", () => ({ RESET_PATH: "/reset", ResetScreen: () => null }))
vi.mock("../src/ui/UnsupportedBrowser", () => ({ UnsupportedBrowser: () => null }))

afterEach(async () => {
  await act(async () => startup.root?.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it("offers an explicit page reload after the wallet startup import fails", async () => {
  const reload = vi.fn()
  vi.stubGlobal("location", { pathname: "/", reload })
  vi.spyOn(console, "error").mockImplementation(() => {})
  document.body.innerHTML = '<div id="root"></div>'

  await act(async () => {
    await import("../src/main")
  })

  expect(document.body.textContent).toContain("zk.money failed to start:")
  expect(document.querySelector("pre")?.textContent).toBe(
    "Failed to fetch dynamically imported module: /src/walletBoot.tsx",
  )
  expect(reload).not.toHaveBeenCalled()
  const button = document.querySelector<HTMLButtonElement>("button")!
  expect(button.textContent).toBe("Reload wallet")
  await act(async () => button.click())
  expect(reload).toHaveBeenCalledOnce()
})
