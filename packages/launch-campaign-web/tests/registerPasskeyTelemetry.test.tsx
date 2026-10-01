// @vitest-environment jsdom
import { StrictMode, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { GPM_AAGUID } from "@obsidion/core/constants"
import {
  type FakeCeremonyOptions,
  FakePasskeyCeremony,
} from "../../passkey-web/test/support/fakePasskeyCeremony"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const PHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"
const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
/** Below the macOS Safari floor for reaching a phone. */
const MAC_SAFARI_17 =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15"

const join = vi.hoisted(() => vi.fn())
vi.mock("../src/state/app", () => ({ useApp: () => ({ join }) }))

type Ping = { event: string; props: Record<string, unknown>; raw: string }

/** The campaign API and the metrics door: every sign-in candidate is known. `available` is what
 *  the name field reads back, and a test may flip it between halves of a visit. */
function stubFetch(available = { value: "available" }): Ping[] {
  const pings: Ping[] = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost:3000")
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        })
      switch (url.pathname) {
        case "/svc/usage/events": {
          const raw = String(init?.body)
          pings.push({ ...JSON.parse(raw), raw })
          return new Response(null, { status: 204 })
        }
        case "/api/registration/available":
          return json({ status: available.value })
        case "/api/admission/verify":
          return json({ status: "queued", queuePosition: 1 })
        case "/api/auth/siwe/nonce":
          return json({ nonce: "n" })
        case "/api/auth/siwe/verify":
          return json({})
        case "/api/registration/account":
          return json({ account: "0x723d5b12Ed8E61334199BFa29d0CC2B0BCfcd921" })
        case "/api/registration/reserve":
          return json({ signature: `0x${"ab".repeat(65)}`, nonce: "1", deadline: "1790000000" })
        case "/api/auth/update-user":
          return json({
            user: {
              id: "u1",
              name: "n",
              image: null,
              handle: "alice",
              inviteCountGeneral: 0,
              inviteCountShareOnX: 0,
            },
          })
        default:
          return json({}, 404)
      }
    }),
  )
  return pings
}

/** The reservation funnel's pings, in order. */
const funnelPings = (pings: Ping[]) =>
  pings.filter((p) => p.event.startsWith("campaign_reserve")).map((p) => [p.event, p.props])

const passkeyProps = (pings: Ping[]) =>
  pings.filter((p) => p.event === "passkey_ceremony").map((p) => p.props)

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  join.mockReset()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/**
 * A fresh page load on `userAgent`: the tracker, the account module and the screen are imported
 * anew, and the ceremony is a fake that signals the page's tracker.
 */
async function load(
  userAgent: string,
  posture: "phone" | "laptop",
  options: FakeCeremonyOptions = {},
): Promise<FakePasskeyCeremony> {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent)
  vi.resetModules()
  const { passkeyTelemetry } = await import("../src/lib/passkeyTelemetry")
  const account = await import("../src/registration/campaignAccount")
  const fake = new FakePasskeyCeremony({ ...options, onRequest: passkeyTelemetry.requestHook })
  account.__setCeremonyForTests(fake)
  account.__setPostureForTests(posture)
  const { Register } = await import("../src/screens/Register")
  await act(async () =>
    root.render(
      <StrictMode>
        <Register onClose={() => {}} />
      </StrictMode>,
    ),
  )
  return fake
}

function type(value: string) {
  const input = container.querySelector<HTMLInputElement>("input")!
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

function clickText(text: string) {
  const el = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text))
  if (!el) throw new Error(`no button matching ${text}`)
  el.click()
}

const refusal = () => container.querySelector('[data-testid="passkey-refused"]')
const phoneSteps = () => container.querySelector('[data-testid="phone-steps"]')

/** Lets the fake's crypto and the stubbed requests finish. */
async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  }
  expect(done()).toBe(true)
}

/** The field with `name` typed, once its availability has settled. */
async function toName(name = "alice") {
  await act(async () => type(name))
  await until(() => container.querySelector(".lcw-field__ok, .lcw-field__info") !== null)
}
/** "Continue": the screen's one creation. */
const signUp = () => act(async () => clickText("Continue"))

describe("the register screen reports each passkey attempt once", () => {
  it("a phone creation sends one create result before the name is reserved", async () => {
    const pings = stubFetch()
    await load(PHONE_SAFARI, "phone", { manager: "gpm", route: "local", aaguid: GPM_AAGUID })
    await toName()
    await signUp()
    await until(() => join.mock.calls.length > 0)

    expect(passkeyProps(pings)).toEqual([
      {
        ceremony: "create",
        outcome: "succeeded",
        provider: "google_password_manager",
        credential_created: "yes",
        backup_eligible: "yes",
        route: "same_device",
        prompts: "1",
        attempt: "1",
        elapsed: "under_1s",
        device_class: "phone",
        os: "ios",
        os_major: 18,
        // Safari's own version, standing in for an OS token frozen at 18.
        os_version: "26.0",
        browser: "safari",
        browser_major: 26,
      },
    ])
    const events = pings.map((p) => p.event)
    expect(events.indexOf("passkey_ceremony")).toBeLessThan(events.indexOf("campaign_reserved"))
    const raw = pings.find((p) => p.event === "passkey_ceremony")!.raw
    expect(raw).not.toContain(PHONE_SAFARI)
    expect(raw).not.toContain("Mozilla")
  })

  it("a laptop below the browser floor sends one refusal and no request, however often it is tried", async () => {
    const pings = stubFetch()
    const fake = await load(MAC_SAFARI_17, "laptop")
    await toName()
    await signUp()
    await until(() => refusal() !== null)
    await act(async () => clickText("Back"))
    await signUp()
    await until(() => refusal() !== null)

    expect(fake.creates).toHaveLength(0)
    expect(fake.assertRequests).toHaveLength(0)
    const [props, ...rest] = passkeyProps(pings)
    expect(rest).toEqual([])
    expect(props).toEqual({
      ceremony: "create",
      outcome: "refused",
      reason: "phone_unreachable",
      provider: "unknown",
      backup_eligible: "unknown",
      route: "unknown",
      prompts: "0",
      device_class: "laptop",
      os: "macos",
      browser: "safari",
      browser_major: 17,
    })
    // The reservation funnel counts both attempts, each ending in the refusal before any prompt.
    expect(funnelPings(pings)).toEqual([
      ["campaign_reserve_attempted", { attempt: "1" }],
      ["campaign_reserve_failed", { code: "passkey_phone_unreachable", attempt: "1" }],
      ["campaign_reserve_attempted", { attempt: "2+" }],
      ["campaign_reserve_failed", { code: "passkey_phone_unreachable", attempt: "2+" }],
    ])
  })

  it("cancelling the phone check sends one in-app cancel, and the late probe sends nothing", async () => {
    const pings = stubFetch()
    let answer!: (capabilities: Record<string, boolean>) => void
    vi.stubGlobal("PublicKeyCredential", {
      getClientCapabilities: () => new Promise((resolve) => (answer = resolve)),
    })
    await load(MAC_CHROME, "laptop")
    await toName()
    await signUp()
    expect(container.textContent).toContain("Checking your phone")
    await act(async () => clickText("Cancel"))

    expect(passkeyProps(pings)).toEqual([
      expect.objectContaining({
        ceremony: "create",
        outcome: "cancelled",
        reason: "in_app_cancel",
        prompts: "0",
      }),
    ])
    await act(async () => answer({ hybridTransport: true }))
    expect(phoneSteps()).toBeNull()
    expect(passkeyProps(pings)).toHaveLength(1)
    expect(funnelPings(pings)).toEqual([
      ["campaign_reserve_attempted", { attempt: "1" }],
      ["campaign_reserve_failed", { code: "preflight_cancelled", attempt: "1" }],
    ])
  })

  it("backing out of the phone steps sends one in-app cancel", async () => {
    const pings = stubFetch()
    await load(MAC_CHROME, "laptop")
    await toName()
    await signUp()
    await until(() => phoneSteps() !== null)
    await act(async () =>
      container.querySelector<HTMLElement>('button[aria-label="Close"]')!.click(),
    )

    expect(passkeyProps(pings)).toEqual([
      expect.objectContaining({
        ceremony: "create",
        outcome: "cancelled",
        reason: "in_app_cancel",
        prompts: "0",
        // jsdom has no getClientCapabilities, so the check could not tell.
        phone_reach: "unknown",
      }),
    ])
  })

  it("closing the screen at the phone steps sends nothing; leaving the page there is abandoned", async () => {
    const pings = stubFetch()
    await load(MAC_CHROME, "laptop")
    await toName()
    await signUp()
    await until(() => phoneSteps() !== null)
    act(() => root.unmount())
    root = createRoot(container)
    globalThis.dispatchEvent(new Event("pagehide"))
    expect(passkeyProps(pings)).toEqual([])

    const next = stubFetch()
    await load(MAC_CHROME, "laptop")
    await toName()
    await signUp()
    await until(() => phoneSteps() !== null)
    globalThis.dispatchEvent(new Event("pagehide"))
    expect(passkeyProps(next)).toEqual([
      expect.objectContaining({ ceremony: "create", outcome: "abandoned", prompts: "0" }),
    ])
  })

  it("two refused creations in one visit are attempts 1 and 2", async () => {
    const pings = stubFetch()
    // One PRF slot: the provider cannot carry this wallet's key, so either name is refused.
    await load(PHONE_SAFARI, "phone", { manager: "gpm", route: "local", secondSlot: false })
    await toName()
    await signUp()
    await until(() => refusal() !== null)
    expect(refusal()?.getAttribute("data-reason")).toBe("SingleSaltProviderError")
    await act(async () => clickText("Back"))
    await toName("bobby")
    await signUp()
    await until(() => passkeyProps(pings).length > 1)

    expect(passkeyProps(pings)).toEqual([
      expect.objectContaining({
        ceremony: "create",
        outcome: "refused",
        reason: "single_salt_provider",
        credential_created: "yes",
        attempt: "1",
      }),
      expect.objectContaining({ ceremony: "create", outcome: "refused", attempt: "2" }),
    ])
  })
})
