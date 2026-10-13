// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://launch.zk.money/"}
//
// The in-app browser card's counts, with the metrics module running for real over a stubbed
// fetch: shown once per page load per moment, a tap per tap, in the order the visit produced them.
import { StrictMode, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const posture = vi.hoisted(() => ({ device: "phone" as "laptop" | "phone" }))
vi.mock("@obsidion/passkey-web", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>
  return {
    ...actual,
    currentDevicePosture: () => posture.device,
    currentPhoneReach: () => Promise.resolve("ok"),
    currentUserAgentInfo: async () => ({ osFamily: "ios", osVersionReported: "18.5" }),
    iosBelowFloor: () => false,
  }
})
const account = vi.hoisted(() => ({ select: vi.fn(), reserve: vi.fn(), complete: vi.fn() }))
vi.mock("../src/registration/campaignAccount", () => ({
  selectCampaignIdentity: account.select,
  reserveName: account.reserve,
  completeReservation: account.complete,
}))
vi.mock("../src/registration/accountServiceClient", () => ({
  checkNameAvailability: async () => "available",
}))
vi.mock("../src/registration/handoff", () => ({
  rememberReservation: vi.fn(),
  openWalletEnter: vi.fn(),
  ensDomain: () => "oxidestaging.eth",
}))
vi.mock("../src/state/app", () => ({ useApp: () => ({ join: vi.fn() }) }))
const visit = vi.hoisted(() => ({ source: "direct" as "direct" | "x-post" }))
vi.mock("../src/lib/trafficSource", async (orig) => ({
  ...(await orig<typeof import("../src/lib/trafficSource")>()),
  trafficSource: () => visit.source,
}))

const { Register } = await import("../src/screens/Register")
const { Landing } = await import("../src/screens/Landing")
const { resetPingDedupe } = await import("../src/lib/metrics")
const { resetReserveAttemptsForTests } = await import("../src/lib/reserveAttempts")
const { captureEscapeArrival, resetEscapeArrivalForTests } = await import("../src/lib/escapeMark")
const { rememberInviteArrival, resetInviteArrivalForTests } = await import(
  "../src/lib/inviteArrival"
)

/** Shapes of published user agents, not device captures. */
const UA = {
  iosX: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.80",
  androidWebView:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.71 Mobile Safari/537.36",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36",
  androidChromeStale:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36",
  iosSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
}

let container: HTMLDivElement
let root: Root
/** Every card ping the page sent, in order: the event and its props. */
const sent: [string, Record<string, unknown>][] = []
/** The landing views the page sent: their props. */
const landings: Record<string, unknown>[] = []

beforeEach(() => {
  sent.length = 0
  landings.length = 0
  resetPingDedupe()
  resetReserveAttemptsForTests()
  resetEscapeArrivalForTests()
  account.select.mockReset().mockResolvedValue({ address: "0xabc" })
  // A taken name ends the attempt on its own screen; the pings under test are all before it.
  account.reserve.mockReset().mockResolvedValue({ kind: "taken" })
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { event: string; props: Record<string, unknown> }
    if (body.event.startsWith("campaign_in_app_")) sent.push([body.event, body.props])
    if (body.event === "campaign_landing_view") landings.push(body.props)
    return Promise.resolve(new Response(null, { status: 204 }))
  })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (navigator as { clipboard?: unknown }).clipboard
  window.history.replaceState(null, "", "/")
})

const flush = () =>
  act(async () => {
    await Promise.resolve()
  })

async function open(userAgent: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent)
  await act(async () =>
    root.render(
      <StrictMode>
        <Register onClose={() => {}} />
      </StrictMode>,
    ),
  )
}

function clickText(text: string) {
  const el = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text))
  if (!el) throw new Error(`no button matching ${text}`)
  el.click()
}

/** Type a name and press Continue: on a phone the ceremony runs from the click. */
async function signUp() {
  await act(async () => {
    const input = container.querySelector<HTMLInputElement>("input")!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "alice")
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  await act(async () => clickText("Continue"))
  await flush()
  await flush()
}

describe("the in-app browser card's counts", () => {
  it("counts the card once when the sheet opens in X on iPhone, under StrictMode", async () => {
    await open(UA.iosX)
    expect(sent).toEqual([["campaign_in_app_shown", { when: "up_front", in_app: "ios_x" }]])
  })

  it("counts a reopened sheet no second time", async () => {
    await open(UA.iosX)
    act(() => root.unmount())
    root = createRoot(container)
    await open(UA.iosX)
    expect(container.querySelector('[data-testid="in-app-notice"]')).not.toBeNull()
    expect(sent).toHaveLength(1)
  })

  it("names X's Android app", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn(async () => {}) },
      configurable: true,
    })
    await open(`${UA.androidWebView} TwitterAndroid`)
    await act(async () => clickText("Copy link"))
    await flush()
    expect(sent).toEqual([
      ["campaign_in_app_shown", { when: "up_front", in_app: "android_x" }],
      ["campaign_in_app_exit", { when: "up_front", in_app: "android_x", control: "copy_link" }],
    ])
  })

  it("counts a phone's Chrome far behind stable up front, as a web view", async () => {
    await open(UA.androidChromeStale)
    expect(sent).toEqual([["campaign_in_app_shown", { when: "up_front", in_app: "android_other" }]])
  })

  it("counts a WebView brand in the Client Hints up front, on a current Chrome", async () => {
    Object.defineProperty(navigator, "userAgentData", {
      value: { mobile: true, brands: [{ brand: "Android WebView", version: "154" }] },
      configurable: true,
    })
    try {
      await open(UA.androidChrome)
      expect(sent).toEqual([
        ["campaign_in_app_shown", { when: "up_front", in_app: "android_other" }],
      ])
    } finally {
      delete (navigator as { userAgentData?: unknown }).userAgentData
    }
  })

  it("counts the update card once across a reopen, its taps, and marks nothing", async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    Object.defineProperty(navigator, "userAgentData", {
      value: { mobile: true, brands: [{ brand: "Google Chrome", version: "138" }] },
      configurable: true,
    })
    // A page that arrived from a card's link opened in another app, with an invite and a source:
    // startup strips the mark without counting an arrival, and the card carries the rest back.
    const carried = "https://launch.zk.money/?invite=bcd2345&utm_source=x-post"
    rememberInviteArrival("bcd2345")
    visit.source = "x-post"
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(UA.androidChromeStale)
    window.history.replaceState(null, "", "/?via=in_app_card&in_app=android_other")
    captureEscapeArrival()
    try {
      await open(UA.androidChromeStale)
      expect(window.location.search).toBe("?invite=bcd2345&utm_source=x-post")
      expect(container.textContent).toContain(carried)
      await act(async () => clickText("Copy link"))
      await flush()
      expect(writeText).toHaveBeenCalledWith(carried)
      // jsdom cannot follow the link; the tap is counted before the browser would.
      container.addEventListener("click", (e) => e.preventDefault(), { once: true })
      await act(async () =>
        container.querySelector<HTMLElement>('[data-testid="update-chrome-link"]')?.click(),
      )
      // Closing the sheet takes the carried params off the address; reopening puts them back.
      act(() => root.unmount())
      expect(window.location.search).toBe("")
      root = createRoot(container)
      await open(UA.androidChromeStale)
      expect(window.location.search).toBe("?invite=bcd2345&utm_source=x-post")
      await act(async () => clickText("Copy link"))
      await flush()
      expect(writeText).toHaveBeenLastCalledWith(carried)
      expect(sent).toEqual([
        ["campaign_in_app_shown", { when: "up_front", in_app: "android_other" }],
        [
          "campaign_in_app_exit",
          { when: "up_front", in_app: "android_other", control: "copy_link" },
        ],
        [
          "campaign_in_app_exit",
          { when: "up_front", in_app: "android_other", control: "update_link" },
        ],
        [
          "campaign_in_app_exit",
          { when: "up_front", in_app: "android_other", control: "copy_link" },
        ],
      ])
    } finally {
      delete (navigator as { userAgentData?: unknown }).userAgentData
      resetInviteArrivalForTests()
      visit.source = "direct"
    }
  })

  it("sends nothing from a current Chrome that names itself", async () => {
    Object.defineProperty(navigator, "userAgentData", {
      value: { mobile: true, brands: [{ brand: "Google Chrome", version: "154" }] },
      configurable: true,
    })
    try {
      await open(UA.androidChrome)
      expect(container.querySelector('[data-testid="in-app-notice"]')).toBeNull()
      expect(container.querySelector("input")).not.toBeNull()
      expect(sent).toEqual([])
    } finally {
      delete (navigator as { userAgentData?: unknown }).userAgentData
    }
  })

  it("counts the Play Store tap on the card with the update line, whose address stays marked", async () => {
    await open(UA.androidChromeStale)
    expect(window.location.search).toBe("?via=in_app_card&in_app=android_other")
    container.addEventListener("click", (e) => e.preventDefault(), { once: true })
    await act(async () =>
      container.querySelector<HTMLElement>('[data-testid="update-chrome-maybe"]')?.click(),
    )
    expect(sent).toEqual([
      ["campaign_in_app_shown", { when: "up_front", in_app: "android_other" }],
      [
        "campaign_in_app_exit",
        { when: "up_front", in_app: "android_other", control: "update_link" },
      ],
    ])
  })

  it("counts a browser the rule missed only after its failure, as after_miss", async () => {
    account.select.mockRejectedValueOnce(
      new DOMException("Error connecting to Web Authentication service.", "NotSupportedError"),
    )
    await open(UA.androidChrome)
    expect(sent).toEqual([])
    await signUp()
    expect(sent).toEqual([
      ["campaign_in_app_shown", { when: "after_miss", in_app: "android_other" }],
    ])
  })

  it("counts every Copy link tap", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn(async () => {}) },
      configurable: true,
    })
    await open(UA.iosX)
    await act(async () => clickText("Copy link"))
    await flush()
    // The button reads "Copied" for a moment after the first tap.
    await act(async () => clickText("Cop"))
    await flush()
    expect(sent.slice(1)).toEqual([
      ["campaign_in_app_exit", { when: "up_front", in_app: "ios_x", control: "copy_link" }],
      ["campaign_in_app_exit", { when: "up_front", in_app: "ios_x", control: "copy_link" }],
    ])
  })

  it("sends nothing from a browser that shows no card", async () => {
    await open(UA.iosSafari)
    await signUp()
    expect(sent).toEqual([])
  })
})

describe("an arrival from the card's link", () => {
  async function land(address: string, userAgent = UA.iosSafari) {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent)
    window.history.replaceState(null, "", address)
    captureEscapeArrival()
    await act(async () => root.render(<Landing />))
  }

  it("sends its landing view with the mark and the app it came from", async () => {
    await land("/?via=in_app_card&in_app=ios_x")
    expect(landings).toEqual([
      { source: "direct", page: "landing", via: "in_app_card", in_app: "ios_x" },
    ])
  })

  it("leaves an unmarked landing view as it was", async () => {
    await land("/")
    expect(landings).toEqual([{ source: "direct", page: "landing" }])
  })

  it("leaves the landing view unmarked when the link opens in an app's browser again", async () => {
    await land("/?via=in_app_card&in_app=ios_x", UA.iosX)
    expect(landings).toEqual([{ source: "direct", page: "landing" }])
  })
})

describe("a phone that opened the laptop help card's link", () => {
  it("sends its landing view and its reservation with the mark", async () => {
    const reserved: Record<string, unknown>[] = []
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as {
        event: string
        props: Record<string, unknown>
      }
      if (body.event === "campaign_landing_view") landings.push(body.props)
      if (body.event === "campaign_reserved") reserved.push(body.props)
      return Promise.resolve(new Response(null, { status: 204 }))
    })
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(UA.iosSafari)
    window.history.replaceState(null, "", "/?via=phone_link")
    captureEscapeArrival()
    await act(async () => root.render(<Landing />))
    const { beginReserveAttempt } = await import("../src/lib/reserveAttempts")
    beginReserveAttempt().reserved(true)
    expect(landings).toEqual([{ source: "direct", page: "landing", via: "phone_link" }])
    expect(reserved).toEqual([{ fee_waived: true, attempt: "1", via: "phone_link" }])
  })
})
