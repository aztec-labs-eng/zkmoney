// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://launch.zk.money/?invite=bcd2345&utm_source=x-post&via=phone_link"}
//
// A phone opening the laptop help card's link: the start-up keeps the source and the invite, counts
// the arrival, and leaves none of the params in the address.
import { expect, it, vi } from "vitest"

vi.mock("../src/mountApp", () => ({ mountApp: vi.fn() }))
vi.mock("../src/App", () => ({ App: () => null }))
vi.mock("../src/wallet/config", () => ({ wagmiAdapter: { wagmiConfig: {} } }))
vi.mock("../src/preloadImages", () => ({ preloadImages: vi.fn() }))
vi.mock("react-dom/client", () => ({ createRoot: () => ({}) }))

it("keeps the source and the invite, and counts the phone's arrival", async () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  )
  await import("../src/main")
  const { arrivalMark } = await import("../src/lib/escapeMark")
  const { trafficSource } = await import("../src/lib/trafficSource")
  const { inviteArrivalCode } = await import("../src/lib/inviteArrival")
  expect(arrivalMark()).toEqual({ via: "phone_link" })
  expect(trafficSource()).toBe("x-post")
  expect(inviteArrivalCode()).toBe("bcd2345")
  expect(window.location.search).toBe("")
})
