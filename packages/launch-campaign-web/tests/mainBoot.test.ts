// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://launch.zk.money/?invite=bcd2345&via=in_app_card&in_app=ios_x"}
//
// The page's start-up reads the address before the shell mounts: a load from the in-app card's
// link is counted, and the address keeps none of what the captures read.
import { expect, it, vi } from "vitest"

vi.mock("../src/mountApp", () => ({ mountApp: vi.fn() }))
vi.mock("../src/App", () => ({ App: () => null }))
vi.mock("../src/wallet/config", () => ({ wagmiAdapter: { wagmiConfig: {} } }))
vi.mock("../src/preloadImages", () => ({ preloadImages: vi.fn() }))
vi.mock("react-dom/client", () => ({ createRoot: () => ({}) }))

it("counts a load from the in-app card's link before the shell mounts", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  )
  const { mountApp } = await import("../src/mountApp")
  await import("../src/main")
  const { arrivalMark } = await import("../src/lib/escapeMark")
  expect(arrivalMark()).toEqual({ via: "in_app_card", in_app: "ios_x" })
  expect(window.location.search).toBe("")
  expect(mountApp).toHaveBeenCalledOnce()
})
