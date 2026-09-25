// @vitest-environment jsdom
//
// A reminder email's claim link is counted at arrival as an identifier-free, email-attributed ping,
// whichever screen the session leads to; a browser without the session also reports its sign-in
// view with the channel. zkmoney-api's eventsRoute test forwards these exact bodies.
import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { claimCtaUrl } from "../src/api/reminders"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock("../src/screens/Register", () => ({ Register: () => null }))
vi.mock("../src/registration/handoff", () => ({ openWalletEnter: vi.fn() }))

const { SignIn } = await import("../src/screens/SignIn")
const { captureTrafficSource } = await import("../src/lib/trafficSource")
const { resetPingDedupe } = await import("../src/lib/metrics")

let bodies: Record<string, unknown>[]

/** One page load at `url`: the pre-render capture main.tsx runs. */
function arrive(url: string) {
  const { pathname, search } = new URL(url)
  window.history.replaceState(null, "", pathname + search)
  resetPingDedupe()
  captureTrafficSource()
}

beforeEach(() => {
  bodies = []
  document.cookie = "lcw_src=; max-age=0; path=/"
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)))
    return new Response(null, { status: 204 })
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  window.history.replaceState(null, "", "/")
})

describe("reminder email clicks", () => {
  it("count once at arrival, email-attributed and without the tag", async () => {
    arrive(claimCtaUrl("https://launch.zk.money", "alice"))
    expect(bodies).toEqual([
      {
        event: "campaign_reminder_clicked",
        platform: "campaign-web",
        app_version: "1",
        props: { source: "email" },
      },
    ])
    expect(JSON.stringify(bodies)).not.toContain("alice")

    // A reload of the same page is not another click.
    arrive(window.location.href)
    expect(bodies).toHaveLength(1)
  })

  it("the sign-in view a sessionless browser lands on carries the channel", async () => {
    arrive(claimCtaUrl("https://launch.zk.money", "alice"))
    const div = document.createElement("div")
    document.body.appendChild(div)
    const root = createRoot(div)
    await act(async () => root.render(<SignIn claimTag="alice" />))
    expect(bodies.map((b) => b.event)).toEqual([
      "campaign_reminder_clicked",
      "campaign_signin_view",
    ])
    expect(bodies[1]).toEqual({
      event: "campaign_signin_view",
      platform: "campaign-web",
      app_version: "1",
      props: { source: "email" },
    })
    act(() => root.unmount())
    div.remove()
  })

  it("an email campaign link that is not a reminder is no reminder click", () => {
    arrive("https://launch.zk.money/?utm_source=email")
    expect(bodies).toEqual([])
  })
})
