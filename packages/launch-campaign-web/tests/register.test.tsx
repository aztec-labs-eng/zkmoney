// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://launch.zk.money/"}
import { StrictMode, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  AmbiguousPasskeyError,
  NoPrfError,
  DeviceBoundPasskeyError,
  NoWalletForPasskeyError,
  PHONE_HELP_COPY,
  PHONE_STEPS_COPY,
  PhoneRequiredError,
  RelatedOriginPasskeyError,
  UnsupportedProviderError,
  markPasskeyWritten,
} from "@obsidion/passkey-web"
import { claimResponse, HOLD_END_MS, reducedTerms, TEST_USER } from "./fixtures/claim"

const LEFTOVER_HREF = "https://docs.zk.money/docs/passkeys#leftover-passkey"
const leftoverLink = (pane: Element | null | undefined) =>
  pane?.querySelector<HTMLAnchorElement>('[data-testid="passkey-leftover"] a') ?? null

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

type Deferred = { promise: Promise<string>; resolve: (v: string) => void }
function defer(): Deferred {
  let resolve!: (v: string) => void
  const promise = new Promise<string>((r) => (resolve = r))
  return { promise, resolve }
}

const posture = vi.hoisted(() => ({
  device: "laptop" as "laptop" | "phone",
  iosBelow: false,
  reach: "ok" as string,
  deferred: undefined as { promise: Promise<string> } | undefined,
}))

/** How long the browser held the request each test error stands for. */
const held = vi.hoisted(() => new WeakMap<object, number>())

vi.mock("@obsidion/passkey-web", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>
  return {
    ...actual,
    currentDevicePosture: () => posture.device,
    currentPhoneReach: () => posture.deferred?.promise ?? Promise.resolve(posture.reach),
    currentUserAgentInfo: async () => ({ osFamily: "ios", osVersionReported: "18.3" }),
    iosBelowFloor: () => posture.iosBelow,
    requestHeldMs: (err: object) => held.get(err),
  }
})

const account = vi.hoisted(() => ({
  select: vi.fn(),
  reserve: vi.fn(),
  complete: vi.fn(),
}))
vi.mock("../src/registration/campaignAccount", () => ({
  selectCampaignIdentity: account.select,
  reserveName: account.reserve,
  completeReservation: account.complete,
}))
const availability = vi.hoisted(() => ({ check: vi.fn(async () => "available") }))
vi.mock("../src/registration/accountServiceClient", () => ({
  checkNameAvailability: availability.check,
}))
const handoff = vi.hoisted(() => ({
  rememberReservation: vi.fn(),
  openWalletEnter: vi.fn(),
  ensDomain: () => "oxidestaging.eth",
}))
vi.mock("../src/registration/handoff", () => handoff)
const metrics = vi.hoisted(() => ({ ping: vi.fn(), pingOncePerVisit: vi.fn() }))
vi.mock("../src/lib/metrics", () => ({
  ping: metrics.ping,
  pingOncePerVisit: metrics.pingOncePerVisit,
}))
const join = vi.hoisted(() => vi.fn())
const report = vi.hoisted(() => vi.fn())
vi.mock("../src/lib/errorReport", () => ({ sendCampaignErrorReport: report }))
vi.mock("../src/state/app", () => ({ useApp: () => ({ join }) }))

const { Register } = await import("../src/screens/Register")
const { resetReserveAttemptsForTests } = await import("../src/lib/reserveAttempts")
const { resetInviteArrivalForTests } = await import("../src/lib/inviteArrival")
const { arrivedSignedOut } = await import("../src/signedOut")
const { captureTrafficSource } = await import("../src/lib/trafficSource")
const { captureInviteParam } = await import("../src/invites")
const { captureEscapeArrival, resetEscapeArrivalForTests } = await import("../src/lib/escapeMark")
const { passkeyTelemetry } = await import("../src/lib/passkeyTelemetry")
const { resetPhoneHelpForTests } = await import("../src/lib/phoneHelpPings")

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  posture.device = "laptop"
  posture.iosBelow = false
  posture.reach = "ok"
  posture.deferred = undefined
  availability.check.mockReset().mockResolvedValue("available")
  account.select.mockReset().mockResolvedValue({ address: "0xabc" })
  account.reserve.mockReset().mockResolvedValue({
    kind: "reserved",
    claim: claimResponse({ terms: reducedTerms }),
  })
  account.complete.mockReset().mockResolvedValue(TEST_USER)
  handoff.rememberReservation.mockReset()
  metrics.ping.mockReset()
  resetReserveAttemptsForTests()
  join.mockReset()
  handoff.openWalletEnter.mockReset()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  delete (navigator as { clipboard?: unknown }).clipboard
  window.history.replaceState(null, "", "/")
  document.cookie = "lcw_invite=; path=/; max-age=0"
  document.cookie = "lcw_src=; path=/; max-age=0"
  resetInviteArrivalForTests()
  resetEscapeArrivalForTests()
  // Back to a direct visit: the source is module state set by the capture.
  captureTrafficSource()
})

const flush = () =>
  act(async () => {
    await Promise.resolve()
  })

async function render(onClose: () => void = () => {}) {
  // StrictMode double-invokes effects in dev: it would wedge a mounted-ref that never resets.
  await act(async () =>
    root.render(
      <StrictMode>
        <Register onClose={onClose} />
      </StrictMode>,
    ),
  )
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

function clickTestId(id: string) {
  container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click()
}

const SIGN_IN = {
  trigger: "click",
  account: "existing",
  screen: "name_sheet",
  transport: "plain",
  plain_reason: "sign_in",
}

/** The funnel pings sent so far, passkey_ceremony aside (its own tests cover it). */
const campaignPings = () =>
  metrics.ping.mock.calls.filter(([event]) => event !== "passkey_ceremony")

/** Type a name and click the CTA. On a phone the ceremony runs from this click; a laptop is probed. */
async function signUp() {
  await act(async () => type("alice"))
  await act(async () => clickText("Continue"))
  await flush()
  await flush()
}

describe("laptop preflight", () => {
  it("shows the passkey sheet before any ceremony, and runs it only on its button", async () => {
    await render()
    await signUp()
    const steps = container.querySelector('[data-testid="phone-steps"]')
    expect(steps).not.toBeNull()
    expect(steps?.textContent).toContain("Scan QR code to save the key on your phone")
    expect(steps?.textContent).toContain(
      "This creates your account. One-time setup, about 20 seconds.",
    )
    // The pictures are decoration; the button over the blurred one is what names the step.
    expect([...steps!.querySelectorAll("img")].map((img) => img.alt)).toEqual(["", "", "", ""])
    // The loss row sits under the supported row in the card, its reasons in its tooltip; this
    // variant has no warn box. The sheet took no focus of its own when it mounted.
    expect(steps?.textContent).toContain("Lose your passkey, lose the wallet.")
    expect(steps?.textContent).not.toContain("There is no account recovery. Lose")
    const tips = [...steps!.querySelectorAll('[role="tooltip"]')].map((t) => t.textContent ?? "")
    expect(tips.some((t) => t.includes("1Password"))).toBe(true)
    expect(tips.some((t) => t.includes("second key"))).toBe(true)
    expect(steps!.querySelectorAll(".lcw-passkey-warn")).toHaveLength(0)
    expect(steps!.contains(document.activeElement)).toBe(false)
    const show = [...steps!.querySelectorAll("button")].find(
      (b) => b.textContent === "Show QR Code",
    )
    expect(show).toBeDefined()
    expect(account.select).not.toHaveBeenCalled()

    await act(async () => clickText("Show QR Code"))
    await flush()
    await flush()
    // The button is the phone route, so the browser's sheet opens on the QR code.
    expect(account.select).toHaveBeenCalledWith(
      "create",
      "alice",
      ["hybrid"],
      expect.any(Function),
      expect.any(AbortSignal),
    )
    expect(account.reserve).toHaveBeenCalled()
    expect(join).toHaveBeenCalled()
  })

  // The sheet explains the phone and keeps a security key one click away. That click swaps the
  // sheet to its key variant, which says what a key means; only its button opens the prompt.
  it("offers a security key under the phone button, behind the key warnings", async () => {
    await render()
    await signUp()
    const steps = () => container.querySelector('[data-testid="phone-steps"]')!.textContent ?? ""
    expect(steps()).toContain("Why use the phone?")
    expect(steps()).toContain("Have a security key? Use it instead")

    await act(async () => clickText("Have a security key? Use it instead"))
    await flush()
    expect(account.select).not.toHaveBeenCalled()
    expect(steps()).toContain("Create account with your security key")
    expect(steps()).toContain("Your security key keeps the only copy of your passkey.")
    expect(steps()).toContain("lose the key, lose the wallet")
    expect(steps()).toContain("YubiKey 5 series keys are supported today")
    expect(steps()).toContain("Use my phone instead")
    expect(steps()).not.toContain("Show QR Code")
    expect(container.querySelectorAll(".lcw-passkey-warn")).toHaveLength(1)
    expect(container.querySelector(".lcw-passkey-warn")!.getAttribute("role")).toBe("alert")
    expect(document.activeElement?.textContent).toBe("Create account with my security key")

    await act(async () => clickText("Create account with my security key"))
    await flush()
    expect(account.select).toHaveBeenCalledTimes(1)
    expect(account.select).toHaveBeenCalledWith(
      "create",
      "alice",
      ["security-key"],
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  it("names the passkeys that work from the sheet, without starting a ceremony", async () => {
    await render()
    await signUp()
    const steps = container.querySelector('[data-testid="phone-steps"]')!
    const tip = steps.querySelector('[role="tooltip"]')!
    expect(tip.textContent).toContain("1Password")
    expect(tip.textContent).toContain("YubiKey 5")
    const trigger = steps.querySelector<HTMLElement>(`[aria-describedby="${tip.id}"]`)!
    expect(trigger.textContent).toBe("Supported passkeys")
    await act(async () => trigger.click())
    // The loss row beside it: the same shape, with the reasons a one-liner cannot carry.
    const lossTip = [...steps.querySelectorAll('[role="tooltip"]')].find((t) =>
      t.textContent?.includes("second key"),
    )!
    expect(lossTip.textContent).toContain("no account recovery")
    const lossTrigger = steps.querySelector<HTMLElement>(`[aria-describedby="${lossTip.id}"]`)!
    expect(lossTrigger.textContent).toBe("Lose your passkey, lose the wallet.")
    await act(async () => lossTrigger.click())
    expect(account.select).not.toHaveBeenCalled()
  })

  it("the key variant's way back restores the phone variant without a ceremony", async () => {
    await render()
    await signUp()
    await act(async () => clickText("Have a security key? Use it instead"))
    await act(async () => clickText("Use my phone instead"))
    const steps = container.querySelector('[data-testid="phone-steps"]')!.textContent ?? ""
    expect(steps).toContain("Show QR Code")
    expect(steps).toContain("Why use the phone?")
    expect(steps).toContain("Lose your passkey, lose the wallet.")
    expect(steps).not.toContain("Use my phone instead")
    expect(document.activeElement?.textContent).toBe("Show QR Code")
    expect(account.select).not.toHaveBeenCalled()
  })

  it("closing the sheet after a key pick returns to the name entry, and the next sheet opens on the phone", async () => {
    await render()
    await signUp()
    await act(async () => clickText("Have a security key? Use it instead"))
    await act(async () =>
      container.querySelector<HTMLElement>('button[aria-label="Close"]')!.click(),
    )
    await flush()
    expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
    expect(container.textContent).toContain("Choose your zk.money")
    expect(account.select).not.toHaveBeenCalled()
    await act(async () => clickText("Continue"))
    await flush()
    await flush()
    const steps = container.querySelector('[data-testid="phone-steps"]')!.textContent ?? ""
    expect(steps).toContain("Show QR Code")
    expect(steps).not.toContain("Use my phone instead")
  })

  it("a key route refusal's Try again reopens the sheet on the phone variant", async () => {
    account.select.mockRejectedValueOnce(new PhoneRequiredError())
    await render()
    await signUp()
    await act(async () => clickText("Have a security key? Use it instead"))
    await act(async () => clickText("Create account with my security key"))
    await flush()
    await flush()
    expect(container.querySelector('[data-testid="passkey-refused"]')).not.toBeNull()
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    const steps = container.querySelector('[data-testid="phone-steps"]')!.textContent ?? ""
    expect(steps).toContain("Show QR Code")
    expect(steps).not.toContain("Use my phone instead")
    expect(account.select).toHaveBeenCalledTimes(1)
  })

  it("links the passkeys docs from the sheet without starting a ceremony", async () => {
    await render()
    await signUp()
    const steps = container.querySelector('[data-testid="phone-steps"]')!
    const link = [...steps.querySelectorAll("a")].find(
      (a) => a.textContent === "How passkeys work on zk.money",
    )!
    expect(link.getAttribute("href")).toBe("https://docs.zk.money/docs/passkeys")
    expect(link.target).toBe("_blank")
    // Outside the button, so reading the docs is not a sign-up.
    expect(link.closest("button")).toBeNull()
    // jsdom cannot open a tab: stop the navigation, keep the click.
    container.addEventListener("click", (e) => e.preventDefault(), { once: true })
    await act(async () => link.click())
    await flush()
    expect(account.select).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="phone-steps"]')).not.toBeNull()
  })

  it("refuses a browser below the floor, without a ceremony or a retry", async () => {
    posture.reach = "below-floor"
    await render()
    await signUp()
    const pane = container.querySelector('[data-testid="passkey-refused"]')!
    expect(pane.textContent).toContain("Signing up on a Mac needs Safari")
    const buttons = [...pane.querySelectorAll("button")].map((b) => b.textContent)
    expect(buttons).not.toContain("Try again")
    expect(buttons).toContain("Back")
    expect(account.select).not.toHaveBeenCalled()
  })

  it("offers a security key when the browser cannot reach a phone", async () => {
    posture.reach = "no-hybrid"
    await render()
    await signUp()
    expect(container.querySelector('[data-testid="passkey-refused"]')).toBeNull()
    const steps = container.querySelector('[data-testid="phone-steps"]')!.textContent ?? ""
    expect(steps).toMatch(/security key/i)
    expect(steps).toContain("lose the key, lose the wallet")
    // Which keys work is said here too, since the phone sheet's list is not shown.
    expect(steps).toContain("YubiKey 5 series keys are supported today")
    // The route this browser lacks may be explained, never given as the instruction; and a key
    // keeps the only copy, so nothing here promises a backup. With no phone route there is no way
    // back to one either.
    expect(steps).not.toMatch(/scan|QR|phone|backed up/i)
    expect(steps).not.toContain("Use my phone instead")

    await act(async () => clickText("Create account with my security key"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenCalledWith(
      "create",
      "alice",
      ["security-key"],
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  it("closing the passkey sheet returns to the name entry", async () => {
    await render()
    await signUp()
    await act(async () =>
      container.querySelector<HTMLElement>('button[aria-label="Close"]')!.click(),
    )
    await flush()
    expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
    expect(container.textContent).toContain("Choose your zk.money")
    expect(account.select).not.toHaveBeenCalled()
  })

  it("a probe that resolves after a cancel does not reopen the flow", async () => {
    const d = defer()
    posture.deferred = d
    await render()
    await signUp()
    // Still probing: the cancel is available and the steps are not shown yet.
    expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
    expect(container.textContent).toContain("Checking your phone")
    await act(async () => clickText("Cancel"))
    await flush()
    expect(container.textContent).toContain("Choose your zk.money")
    // The stale probe settles now; it must not advance the cancelled attempt to the steps.
    await act(async () => {
      d.resolve("ok")
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
    expect(container.textContent).toContain("Choose your zk.money")
    expect(account.select).not.toHaveBeenCalled()
  })
})

describe("phone posture", () => {
  it("runs the ceremony straight from the CTA click, then reserves and joins", async () => {
    posture.device = "phone"
    await render()
    await signUp()
    expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
    // No steps, so no route: a phone's own passkey is the only one it can use, and its sheet is
    // never steered.
    expect(account.select).toHaveBeenCalledTimes(1)
    expect(account.select).toHaveBeenCalledWith(
      "create",
      "alice",
      undefined,
      expect.any(Function),
      expect.any(AbortSignal),
    )
    expect(account.reserve).toHaveBeenCalled()
    expect(join).toHaveBeenCalled()
  })

  it("shows no interstitial of any kind before the ceremony", async () => {
    // The ceremony must ride the CTA click's user activation: nothing may render between them.
    posture.device = "phone"
    account.select.mockImplementation(async () => {
      expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
      expect(container.textContent).not.toContain("Welcome")
      return { address: "0xabc" }
    })
    await render()
    await signUp()
    expect(account.select).toHaveBeenCalled()
  })

  it("a reserved tag's sign-in hands over too, rather than minting a campaign session", async () => {
    availability.check.mockResolvedValue("reserved")
    await render()
    await act(async () => type("alice"))
    // Past the availability debounce, so the reserved-tag line is on screen.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500))
    })
    expect(container.textContent).toContain("Tag found.")
    await act(async () => clickText("Sign in"))
    // No tag is known on the name sheet: the wallet's plain sign-in.
    expect(handoff.openWalletEnter.mock.calls).toEqual([[undefined]])
    expect(metrics.ping).toHaveBeenCalledWith("campaign_wallet_handoff", SIGN_IN)
    expect(account.select).not.toHaveBeenCalled()
  })

  it("the sign-in link hands over to the wallet", async () => {
    await render()
    await act(async () => clickText("Sign in"))
    // No tag is known on the name sheet: the wallet's plain sign-in.
    expect(handoff.openWalletEnter.mock.calls).toEqual([[undefined]])
    // A sign-in is its own departure, never a reservation attempt.
    expect(campaignPings()).toEqual([["campaign_wallet_handoff", SIGN_IN]])
    expect(account.select).not.toHaveBeenCalled()
  })
})

describe("refusals and cancels", () => {
  it("a dismissed sheet returns to the name entry and fires passkey_cancelled", async () => {
    posture.device = "phone"
    account.select.mockRejectedValue(dismissedAfter(1_500))
    await render()
    await signUp()
    expect(container.querySelector('[data-testid="passkey-refused"]')).toBeNull()
    expect(container.textContent).toContain("Choose your zk.money")
    expect(metrics.ping).toHaveBeenCalledWith("campaign_reserve_failed", {
      code: "passkey_cancelled",
      attempt: "1",
    })
  })

  it("a follow-up prompt that failed after the passkey was written links the cleanup on any card", async () => {
    posture.device = "phone"
    const notSupported = markPasskeyWritten(
      new DOMException("Error connecting to Web Authentication service.", "NotSupportedError"),
    )
    account.select.mockRejectedValueOnce(notSupported)
    await render()
    await signUp()
    let pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("NotSupportedError")
    expect(leftoverLink(pane)?.getAttribute("href")).toBe(LEFTOVER_HREF)

    // A closed follow-up prompt is its own card, however fast it closed: the first prompt saved.
    account.select.mockRejectedValueOnce(markPasskeyWritten(dismissedAfter(40)))
    await act(async () => clickText("Try again"))
    await flush()
    pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("FollowUpClosed")
    expect(pane?.querySelector("h2")?.textContent).toBe("The passkey prompt was closed")
    expect(leftoverLink(pane)?.getAttribute("href")).toBe(LEFTOVER_HREF)
    expect(pane?.textContent).toContain("Try again")
  })

  it("a phone sheet refused at once says why, and Try again re-runs the entry", async () => {
    posture.device = "phone"
    account.select.mockRejectedValueOnce(dismissedAfter(40))
    await render()
    await signUp()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("InstantClose")
    expect(pane?.querySelector("h2")?.textContent).toBe("This browser couldn't open a passkey")
    expect(pane?.textContent).toContain("open it in Safari or Chrome")
    expect(pane?.querySelector('[data-testid="passkey-leftover"]')).toBeNull()
    expect(metrics.ping).toHaveBeenCalledWith("campaign_reserve_failed", {
      code: "passkey_cancelled",
      attempt: "1",
    })

    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenCalledTimes(2)
    expect(join).toHaveBeenCalled()
  })

  it("a policy refusal shows the wallet's words and Try again re-runs the entry", async () => {
    posture.device = "phone"
    account.select.mockRejectedValueOnce(new PhoneRequiredError())
    await render()
    await signUp()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("PhoneRequiredError")
    expect(pane?.textContent).toContain("Use your phone")

    // Try again re-runs the entry: on a phone it goes straight to the (now succeeding) ceremony.
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenCalledTimes(2)
    expect(join).toHaveBeenCalled()
  })

  it("a refusal on a computer with no phone route retries back into the key steps", async () => {
    posture.reach = "no-hybrid"
    account.select.mockRejectedValueOnce(new PhoneRequiredError())
    await render()
    await signUp()
    await act(async () => clickText("Create account with my security key"))
    await flush()
    await flush()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    // The refusal is raised after the ceremony, where the probe's answer is gone, so its words
    // name both routes and stay true here.
    expect(pane?.getAttribute("data-reason")).toBe("PhoneRequiredError")
    expect(pane?.textContent).toMatch(/security key/i)

    await act(async () => clickText("Try again"))
    await flush()
    expect(container.querySelector('[data-testid="phone-steps"]')?.textContent).toMatch(
      /security key/i,
    )
  })

  it("a laptop sign-up refused for its route says where to create the passkey", async () => {
    const refusal = new PhoneRequiredError({ ceremony: "create" })
    account.select.mockRejectedValueOnce(refusal)
    await render()
    await signUp()
    await act(async () => clickText("Show QR Code"))
    await flush()
    await flush()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.querySelector("h2")?.textContent).toBe("Use your phone or a security key")
    // The shared sign-up words, with no campaign copy of its own over them.
    expect(pane?.querySelector('[role="alert"]')?.textContent).toBe(refusal.message)

    await act(async () => clickText("Try again"))
    await flush()
    expect(container.querySelector('[data-testid="phone-steps"]')).not.toBeNull()
  })

  it("a laptop sign-up refusal that names what answered shows that provider's advice", async () => {
    const refusal = new PhoneRequiredError({ providerName: "Proton Pass" })
    account.select.mockRejectedValueOnce(refusal)
    await render()
    await signUp()
    await act(async () => clickText("Show QR Code"))
    await flush()
    await flush()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("PhoneRequiredError")
    expect(pane?.querySelector("h2")?.textContent).toBe("Use your phone or a security key")
    expect(pane?.querySelector('[role="alert"]')?.textContent).toBe(refusal.message)

    await act(async () => clickText("Try again"))
    await flush()
    expect(container.querySelector('[data-testid="phone-steps"]')).not.toBeNull()
  })

  it("shows a route refusal's own words, named or not", async () => {
    const { refusalFor } = await import("../src/components/PasskeyRefusal")
    for (const refusal of [
      new PhoneRequiredError({ ceremony: "create" }),
      new PhoneRequiredError({ providerName: "Bitwarden" }),
      new PhoneRequiredError(),
    ]) {
      expect(refusalFor(refusal).message).toBeUndefined()
    }
  })

  it.each(["laptop", "phone"] as const)(
    "a %s sign-up refused for no key material names a route that can give it, and links the cleanup",
    async (device) => {
      posture.device = device
      // The driver marks a refusal it raises after the passkey was written; the mock stands in.
      account.select.mockRejectedValueOnce(markPasskeyWritten(new NoPrfError()))
      await render()
      await signUp()
      if (device === "laptop") {
        await act(async () => clickText("Show QR Code"))
        await flush()
        await flush()
      }
      const pane = container.querySelector('[data-testid="passkey-refused"]')
      expect(pane?.querySelector("h2")?.textContent).toBe("Try a different passkey manager")
      expect(pane?.querySelector('[role="alert"]')?.textContent).toBe(
        "This passkey didn't return the key the wallet needs. Select Try again, then use a " +
          "security key or choose a different passkey manager in your browser's prompt. On a " +
          "computer, you can also open this page in your phone's browser and sign up there.",
      )
      expect(pane?.querySelector('[data-testid="passkey-leftover"]')?.textContent).toBe(
        "A passkey may have been saved. How to delete it.",
      )
      expect(leftoverLink(pane)?.getAttribute("href")).toBe(LEFTOVER_HREF)
      expect(leftoverLink(pane)?.target).toBe("_blank")
      expect(pane?.textContent).toContain("Try again")
    },
  )

  it("a refusal raised before any passkey was written has no cleanup line", async () => {
    posture.device = "phone"
    account.select.mockRejectedValueOnce(new NoPrfError())
    await render()
    await signUp()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("NoPrfError")
    expect(pane?.querySelector('[data-testid="passkey-leftover"]')).toBeNull()
  })

  it("a laptop sign-up refused for backup names the phone and security key routes", async () => {
    account.select.mockRejectedValueOnce(new DeviceBoundPasskeyError())
    await render()
    await signUp()
    await act(async () => clickText("Show QR Code"))
    await flush()
    await flush()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("DeviceBoundPasskeyError")
    const body = pane?.querySelector('[role="alert"]')?.textContent
    expect(body).toContain("scan the QR code")
    expect(body).toContain("passkey manager that syncs on that phone")
    expect(body).toContain("use your security key")
    expect(body).toContain("decline it")
  })

  it("a phone sign-up refused for backup keeps the shared words", async () => {
    posture.device = "phone"
    account.select.mockRejectedValueOnce(new DeviceBoundPasskeyError())
    await render()
    await signUp()
    const body = container.querySelector('[data-testid="passkey-refused"] [role="alert"]')
    expect(body?.textContent).toBe(new DeviceBoundPasskeyError().message)
  })

  it("the no-account refusal uses the campaign's body and Back returns to name entry", async () => {
    posture.device = "phone"
    account.select.mockRejectedValue(new NoWalletForPasskeyError())
    await render()
    await signUp()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("NoWalletForPasskeyError")
    expect(pane?.textContent).toContain("No campaign account for this passkey")
    await act(async () => clickText("Back"))
    await flush()
    expect(container.textContent).toContain("Choose your zk.money")
  })

  it("a browser that cannot reach its passkey service says where to open the page", async () => {
    posture.device = "phone"
    const err = new DOMException(
      "Error connecting to Web Authentication service.",
      "NotSupportedError",
    )
    account.select.mockRejectedValueOnce(err)
    await render()
    await signUp()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("NotSupportedError")
    expect(pane?.textContent).toContain("inside another app")
    expect(pane?.textContent).not.toContain("Web Authentication service")
    expect(pane?.querySelector('[data-testid="passkey-leftover"]')).toBeNull()
    expect(metrics.ping).toHaveBeenCalledWith("campaign_reserve_failed", {
      code: "retry",
      attempt: "1",
    })

    await act(async () => clickText("Report this issue"))
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ error: err }))

    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenCalledTimes(2)
    expect(join).toHaveBeenCalled()
  })

  it("an extension's own passkey error says to turn it off, not that the reserve failed", async () => {
    posture.device = "phone"
    const err = new Error("Something went wrong.")
    err.stack =
      "Error: Something went wrong.\n    at get (chrome-extension://abc/content/fido2-page-script.js:1:1)"
    account.select.mockRejectedValueOnce(err)
    await render()
    await signUp()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("ExtensionError")
    expect(pane?.textContent).toContain("another passkey manager")
    expect(container.textContent).not.toContain("Something went wrong")
    expect(pane?.querySelector('[data-testid="passkey-leftover"]')).toBeNull()

    await act(async () => clickText("Report this issue"))
    expect(report).toHaveBeenCalledWith({
      context: "campaign:reserve",
      title: "Passkey refused: ExtensionError",
      error: err,
    })
  })

  it("an extension's error from the follow-up prompt links the cleanup entry", async () => {
    posture.device = "phone"
    const err = new Error("Something went wrong.")
    err.stack =
      "Error: Something went wrong.\n    at get (chrome-extension://abc/content/fido2-page-script.js:1:1)"
    account.select.mockRejectedValueOnce(markPasskeyWritten(err))
    await render()
    await signUp()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("ExtensionError")
    expect(leftoverLink(pane)?.getAttribute("href")).toBe(LEFTOVER_HREF)
  })

  it("another browser error keeps the generic sheet", async () => {
    posture.device = "phone"
    account.select.mockRejectedValueOnce(
      new DOMException("already registered", "InvalidStateError"),
    )
    await render()
    await signUp()
    expect(container.querySelector('[data-testid="passkey-refused"]')).toBeNull()
    expect(container.textContent).toContain("Something went wrong")
    expect(container.querySelector('[data-testid="passkey-leftover"]')).toBeNull()
  })

  it("a generic failure after the passkey was written keeps the generic sheet, with the cleanup link", async () => {
    posture.device = "phone"
    account.select.mockRejectedValueOnce(markPasskeyWritten(new Error("challenge fetch failed")))
    await render()
    await signUp()
    expect(container.querySelector('[data-testid="passkey-refused"]')).toBeNull()
    expect(container.textContent).toContain("Something went wrong")
    expect(leftoverLink(container)?.getAttribute("href")).toBe(LEFTOVER_HREF)
  })

  it("an unsupported-algorithm ceremony error names the passkey managers that work", async () => {
    posture.device = "phone"
    // The ceremony wrapper marks this error: the authenticator saved the key before the check.
    const err = markPasskeyWritten(
      new Error(
        "Passkey was created with algorithm 0 by unknown provider, not ES256; the account contract requires P-256",
      ),
    )
    account.select.mockRejectedValueOnce(err)
    await render()
    await signUp()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("UnsupportedAlgorithmError")
    for (const words of [
      "Update your browser",
      "Google Password Manager",
      "iCloud Keychain",
      "1Password",
      "A passkey may have been saved.",
    ]) {
      expect(pane?.textContent).toContain(words)
    }
    expect(pane?.textContent).not.toContain("delete the passkey")
    expect(leftoverLink(pane)?.getAttribute("href")).toBe(LEFTOVER_HREF)
    expect(container.textContent).not.toContain("Something went wrong")
    expect(report).not.toHaveBeenCalled()
    expect(campaignPings()).toContainEqual([
      "campaign_reserve_failed",
      { code: "passkey_refused", attempt: "1" },
    ])

    await act(async () => clickText("Report this issue"))
    expect(report).toHaveBeenCalledWith({
      context: "campaign:reserve",
      title: "Passkey refused: UnsupportedAlgorithmError",
      error: err,
    })

    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenCalledTimes(2)
    expect(join).toHaveBeenCalled()
  })

  it("a refusal's report carries the words the person saw", async () => {
    posture.device = "phone"
    const refusal = new NoWalletForPasskeyError()
    account.select.mockRejectedValue(refusal)
    await render()
    await signUp()
    const shown = container.querySelector(
      '[data-testid="passkey-refused"] [role="alert"]',
    )?.textContent
    expect(shown).toContain("No campaign account was found")
    expect(shown).not.toBe(refusal.message)
    await act(async () => clickText("Report this issue"))
    expect(report).toHaveBeenCalledWith({
      context: "campaign:reserve",
      title: "Passkey refused: NoWalletForPasskeyError",
      error: shown,
    })
  })

  it.each([
    ["unnamed", new PhoneRequiredError()],
    ["named", new PhoneRequiredError({ providerName: "Bitwarden" })],
  ])("a %s route refusal's report carries the words the person saw", async (_, refusal) => {
    posture.device = "phone"
    account.select.mockRejectedValue(refusal)
    await render()
    await signUp()
    const shown = container.querySelector(
      '[data-testid="passkey-refused"] [role="alert"]',
    )?.textContent
    expect(shown).toBeTruthy()
    await act(async () => clickText("Report this issue"))
    expect(report).toHaveBeenCalledWith({
      context: "campaign:reserve",
      title: "Passkey refused: PhoneRequiredError",
      error: shown,
    })
  })

  it("an ambiguity refusal offers no retry", async () => {
    posture.device = "phone"
    account.select.mockRejectedValue(new AmbiguousPasskeyError())
    await render()
    await signUp()
    const pane = container.querySelector('[data-testid="passkey-refused"]')!
    expect(pane.getAttribute("data-reason")).toBe("AmbiguousPasskeyError")
    const buttons = [...pane.querySelectorAll("button")].map((b) => b.textContent)
    expect(buttons).not.toContain("Try again")
    expect(buttons).toContain("Back")
  })
})

describe("reservation attempt pings", () => {
  const attempted = (attempt: string) => ["campaign_reserve_attempted", { attempt }]
  const started = (attempt: string) => ["campaign_reserve_started", { attempt }]
  const failed = (code: string, attempt = "1") => ["campaign_reserve_failed", { code, attempt }]
  const reserved = (attempt: string) => ["campaign_reserved", { fee_waived: true, attempt }]

  it("counts a phone attempt from click to reservation, once each under StrictMode", async () => {
    posture.device = "phone"
    await render()
    await signUp()
    expect(join).toHaveBeenCalled()
    expect(campaignPings()).toEqual([attempted("1"), started("1"), reserved("1")])
    expect(handoff.rememberReservation).toHaveBeenCalledWith(
      expect.objectContaining({ handle: "alice", holdEndsAt: HOLD_END_MS }),
    )
  })

  it("counts a laptop attempt refused below the browser floor, before any ceremony", async () => {
    posture.reach = "below-floor"
    await render()
    await signUp()
    expect(container.querySelector('[data-testid="passkey-refused"]')).not.toBeNull()
    expect(campaignPings()).toEqual([attempted("1"), failed("passkey_phone_unreachable")])
  })

  it("ends a cancelled probe once, and a probe settling afterwards adds nothing", async () => {
    const d = defer()
    posture.deferred = d
    await render()
    await signUp()
    await act(async () => clickText("Cancel"))
    await act(async () => {
      d.resolve("ok")
      await Promise.resolve()
    })
    expect(campaignPings()).toEqual([attempted("1"), failed("preflight_cancelled")])
  })

  it("ends an attempt closed on the phone steps as preflight_cancelled", async () => {
    await render()
    await signUp()
    await act(async () =>
      container.querySelector<HTMLElement>('button[aria-label="Close"]')!.click(),
    )
    await flush()
    expect(campaignPings()).toEqual([attempted("1"), failed("preflight_cancelled")])
  })

  it("starts the ceremony only on the route click, then counts its outcome", async () => {
    await render()
    await signUp()
    expect(campaignPings()).toEqual([attempted("1")])
    await act(async () => clickText("Show QR Code"))
    await flush()
    await flush()
    expect(campaignPings()).toEqual([attempted("1"), started("1"), reserved("1")])
  })

  it("counts a policy refusal as passkey_refused and its Try again as a second attempt", async () => {
    posture.device = "phone"
    account.select.mockRejectedValueOnce(new PhoneRequiredError())
    await render()
    await signUp()
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(campaignPings()).toEqual([
      attempted("1"),
      started("1"),
      failed("passkey_refused"),
      attempted("2+"),
      started("2+"),
      reserved("2+"),
    ])
  })

  it("counts a reserve Try again as a new attempt that skips the ceremony", async () => {
    posture.device = "phone"
    account.reserve.mockResolvedValueOnce({ kind: "retry" })
    await render()
    await signUp()
    expect(container.textContent).toContain("Give it a moment")
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenCalledTimes(1)
    expect(campaignPings()).toEqual([
      attempted("1"),
      started("1"),
      failed("retry"),
      attempted("2+"),
      reserved("2+"),
    ])
  })

  it("reports a failed completion once after the reservation, and its retry is no new attempt", async () => {
    posture.device = "phone"
    account.complete.mockRejectedValueOnce(new Error("session write failed"))
    await render()
    await signUp()
    expect(container.textContent).toContain("Something went wrong")
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(join).toHaveBeenCalled()
    expect(campaignPings()).toEqual([
      attempted("1"),
      started("1"),
      reserved("1"),
      failed("completion_failed"),
    ])
  })

  it("counts a taken name as the attempt's one outcome", async () => {
    posture.device = "phone"
    account.reserve.mockResolvedValueOnce({ kind: "taken" })
    await render()
    await signUp()
    expect(campaignPings()).toEqual([attempted("1"), started("1"), failed("taken")])
  })
})

/** Shapes of published user agents, not device captures. */
const UA = {
  iosX: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.80",
  iosInstagram:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 370.0.0.0.0 (iPhone15,2; iOS 18_5; en_US; en; scale=3.00; 1179x2556; 000000000)",
  ipadWebView:
    "Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  iosSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  iosTelegram:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/22F76 Safari/604.1",
  iosInAppClaimingSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1 SomeApp/1.0",
  androidWebView:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.71 Mobile Safari/537.36",
  androidChrome:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36",
  // An app's web view on the System WebView, with `wv` stripped: only its Chrome major tells.
  androidChromeStale:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36",
  macSafari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  windowsChrome:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  linuxChrome:
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
}

function useUserAgent(userAgent: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent)
}

function useClipboard(clipboard: unknown) {
  Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true })
}

const refused = () => container.querySelector('[data-testid="passkey-refused"]')
const escapeBlock = () => container.querySelector('[data-testid="open-in-browser"]')
const openLink = () => escapeBlock()?.querySelector("a")?.getAttribute("href")
const buttonNamed = (text: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text))
const attempts = () =>
  campaignPings().filter(([event]) => event === "campaign_reserve_attempted").length
const notSupported = () =>
  new DOMException("Error connecting to Web Authentication service.", "NotSupportedError")
const dismissed = () =>
  new DOMException("The operation either timed out or was not allowed.", "NotAllowedError")

/** A closed sheet whose request the browser held for `ms`. */
function dismissedAfter(ms: number) {
  const err = dismissed()
  held.set(err, ms)
  return err
}

const notice = () => container.querySelector<HTMLElement>('[data-testid="in-app-notice"]')

/** A phone sign-up whose ceremony fails with `err`. */
async function failOnPhone(userAgent: string, err: unknown) {
  posture.device = "phone"
  useUserAgent(userAgent)
  account.select.mockRejectedValueOnce(err)
  await render()
  await signUp()
}

/** A laptop sign-up through the steps sheet whose ceremony fails with `err`. */
async function failOnLaptop(userAgent: string, err: unknown) {
  useUserAgent(userAgent)
  account.select.mockRejectedValueOnce(err)
  await render()
  await signUp()
  await act(async () => clickText("Show QR Code"))
  await flush()
  await flush()
}

describe("the way out of an app's built-in browser", () => {
  it("an Android failure in a browser the rule missed offers Chrome, the manual route and a copyable link", async () => {
    document.cookie = "lcw_invite=bcd2345; path=/"
    await failOnPhone(UA.androidChrome, notSupported())
    expect(refused()?.getAttribute("data-reason")).toBe("NotSupportedError")
    expect(openLink()).toBe(
      "intent://launch.zk.money/?invite=bcd2345#Intent;scheme=https;package=com.android.chrome;end",
    )
    const block = escapeBlock()?.textContent ?? ""
    expect(block).toContain("https://launch.zk.money/?invite=bcd2345")
    expect(block).toContain("choose Open in browser")
    expect(buttonNamed("Copy link")).toBeDefined()
    expect(buttonNamed("Back")).toBeDefined()
  })

  it("Chrome itself keeps Try again beside the way out", async () => {
    await failOnPhone(UA.androidChrome, notSupported())
    expect(openLink()).toBe(
      "intent://launch.zk.money/#Intent;scheme=https;package=com.android.chrome;end",
    )
    expect(buttonNamed("Try again")?.className).toContain("lcw-btn-glass")
  })

  it("carries the invite in the page's address while shown, and takes it back on Back", async () => {
    document.cookie = "lcw_invite=bcd2345; path=/"
    await failOnPhone(UA.androidChrome, notSupported())
    expect(new URL(window.location.href).searchParams.get("invite")).toBe("bcd2345")
    await act(async () => clickText("Back"))
    await flush()
    expect(window.location.search).toBe("")
  })

  it("carries the source and invite captured on arrival through the link, the copy and the address", async () => {
    const writeText = vi.fn(async () => {})
    useClipboard({ writeText })
    window.history.replaceState(null, "", "/?invite=bcd2345&utm_source=x-post")
    captureTrafficSource()
    captureInviteParam()
    // The server's HttpOnly invite cookie is invisible to script.
    document.cookie = "lcw_invite=; path=/; max-age=0"
    expect(window.location.search).toBe("")
    await failOnPhone(UA.androidChrome, notSupported())
    const query = "invite=bcd2345&utm_source=x-post"
    expect(openLink()).toBe(
      `intent://launch.zk.money/?${query}#Intent;scheme=https;package=com.android.chrome;end`,
    )
    await act(async () => clickText("Copy link"))
    await flush()
    expect(writeText).toHaveBeenCalledWith(`https://launch.zk.money/?${query}`)
    expect(window.location.search).toBe(`?${query}`)
    await act(async () => clickText("Back"))
    await flush()
    expect(window.location.search).toBe("")
  })

  it("keeps a pending sign-out marker in the address", async () => {
    window.history.replaceState(null, "", "/?signedout=1")
    document.cookie = "lcw_invite=bcd2345; path=/"
    await failOnPhone(UA.androidChrome, notSupported())
    expect(arrivedSignedOut()).toBe(true)
    expect(new URL(window.location.href).searchParams.get("invite")).toBe("bcd2345")
    await act(async () => clickText("Back"))
    await flush()
    expect(window.location.search).toBe("?signedout=1")
  })

  it("on Back removes only what it added, keeping other changes made meanwhile", async () => {
    window.history.replaceState(null, "", "/?signedout=1")
    document.cookie = "lcw_invite=bcd2345; path=/"
    await failOnPhone(UA.androidChrome, notSupported())
    const cleared = new URL(window.location.href)
    cleared.searchParams.delete("signedout")
    window.history.replaceState(null, "", cleared)
    await act(async () => clickText("Back"))
    await flush()
    expect(window.location.search).toBe("")
  })

  it("Copy link writes the page's link and says so", async () => {
    const writeText = vi.fn(async () => {})
    useClipboard({ writeText })
    document.cookie = "lcw_invite=bcd2345; path=/"
    await failOnPhone(UA.androidChrome, notSupported())
    await act(async () => clickText("Copy link"))
    await flush()
    expect(writeText).toHaveBeenCalledWith("https://launch.zk.money/?invite=bcd2345")
    expect(escapeBlock()?.textContent).toContain("Link copied.")
  })

  it.each([
    ["no", undefined],
    [
      "a throwing",
      {
        writeText: () => {
          throw new Error("denied")
        },
      },
    ],
    [
      "a rejecting",
      { writeText: async () => Promise.reject(new DOMException("denied", "NotAllowedError")) },
    ],
  ])("with %s clipboard, Copy link says to select the address", async (_name, clipboard) => {
    useClipboard(clipboard)
    await failOnPhone(UA.androidChrome, notSupported())
    await act(async () => clickText("Copy link"))
    await flush()
    const block = escapeBlock()?.textContent ?? ""
    expect(block).toContain("Press and hold the address above to select and copy it.")
    expect(block).toContain("https://launch.zk.money/")
    expect(refused()).not.toBeNull()
  })

  it("Copy link and the report link start no attempt; Try again and Back, Continue start one each", async () => {
    useClipboard({ writeText: vi.fn(async () => {}) })
    posture.device = "phone"
    useUserAgent(UA.androidChrome)
    account.select.mockRejectedValue(notSupported())
    await render()
    await signUp()
    expect(attempts()).toBe(1)
    await act(async () => clickText("Copy link"))
    await act(async () => clickText("Report this issue"))
    await flush()
    expect(attempts()).toBe(1)
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(attempts()).toBe(2)
    await act(async () => clickText("Back"))
    await flush()
    await act(async () => clickText("Continue"))
    await flush()
    await flush()
    expect(attempts()).toBe(3)
  })

  it("a laptop gets the message with Try again, no way out and an untouched address", async () => {
    await failOnLaptop(UA.macSafari, notSupported())
    expect(refused()?.getAttribute("data-reason")).toBe("NotSupportedError")
    expect(escapeBlock()).toBeNull()
    expect(buttonNamed("Try again")?.className).toContain("lcw-btn-gradient")
    expect(window.location.search).toBe("")
  })

  it("a phone's Chrome far behind stable gets the card up front, and no request runs", async () => {
    posture.device = "phone"
    useUserAgent(UA.androidChromeStale)
    await render()
    expect(notice()).not.toBeNull()
    expect(openLink()).toBe(
      "intent://launch.zk.money/?via=in_app_card&in_app=android_other#Intent;scheme=https;package=com.android.chrome;end",
    )
    expect(account.select).not.toHaveBeenCalled()
  })

  it("a WebView brand in the Client Hints gets the card up front on a current Chrome", async () => {
    posture.device = "phone"
    useUserAgent(UA.androidChrome)
    Object.defineProperty(navigator, "userAgentData", {
      value: { mobile: true, brands: [{ brand: "Android WebView", version: "154" }] },
      configurable: true,
    })
    try {
      await render()
      expect(notice()).not.toBeNull()
      expect(openLink()).toBe(
        "intent://launch.zk.money/?via=in_app_card&in_app=android_other#Intent;scheme=https;package=com.android.chrome;end",
      )
      expect(account.select).not.toHaveBeenCalled()
    } finally {
      delete (navigator as { userAgentData?: unknown }).userAgentData
    }
  })

  const PLAY = "https://play.google.com/store/apps/details?id=com.android.chrome"
  const updateLink = () =>
    container.querySelector('[data-testid="update-chrome-link"]')?.getAttribute("href")
  const maybeLink = () =>
    container.querySelector('[data-testid="update-chrome-maybe"]')?.getAttribute("href")
  const intentLink = () => container.querySelector('a[href^="intent://"]')
  const asChrome = () =>
    Object.defineProperty(navigator, "userAgentData", {
      value: { mobile: true, brands: [{ brand: "Google Chrome", version: "138" }] },
      configurable: true,
    })
  const androidXStale = `${UA.androidChromeStale} TwitterAndroid`

  it("a stale Chrome that names itself gets the update card, with an unmarked address", async () => {
    posture.device = "phone"
    useUserAgent(UA.androidChromeStale)
    asChrome()
    try {
      await render()
      const card = notice()
      expect(card?.querySelector("h2")?.textContent).toBe("Update Chrome to continue")
      expect(card?.textContent).toContain("doesn't support this version of Chrome.")
      expect(updateLink()).toBe(PLAY)
      expect(intentLink()).toBeNull()
      expect(maybeLink()).toBeUndefined()
      expect(escapeBlock()?.textContent).toContain("Then open this page again.")
      expect(escapeBlock()?.textContent).toContain("https://launch.zk.money/")
      expect(escapeBlock()?.textContent).not.toContain("via=")
      expect(escapeBlock()?.textContent).not.toContain("Or tap")
      expect(escapeBlock()?.textContent).toContain("another browser")
      expect(window.location.search).toBe("")
      expect(container.querySelector("input")).toBeNull()
      expect(account.select).not.toHaveBeenCalled()
    } finally {
      delete (navigator as { userAgentData?: unknown }).userAgentData
    }
  })

  it("a current Chrome that names itself gets the name form, with no card", async () => {
    posture.device = "phone"
    useUserAgent(UA.androidChrome)
    Object.defineProperty(navigator, "userAgentData", {
      value: { mobile: true, brands: [{ brand: "Google Chrome", version: "154" }] },
      configurable: true,
    })
    try {
      await render()
      expect(notice()).toBeNull()
      expect(container.querySelector("input")).not.toBeNull()
      expect(updateLink()).toBeUndefined()
    } finally {
      delete (navigator as { userAgentData?: unknown }).userAgentData
    }
  })

  it("a stale Chrome with no brands shows the in-app card with a marked address, plus the update line", async () => {
    posture.device = "phone"
    useUserAgent(UA.androidChromeStale)
    await render()
    expect(notice()?.querySelector("h2")?.textContent).toBe(
      "Passkeys don't work in this app's browser",
    )
    expect(openLink()).toContain("via=in_app_card&in_app=android_other")
    expect(maybeLink()).toBe(PLAY)
    expect(escapeBlock()?.textContent).toContain(
      "If you're already in Chrome, update it from the Play Store and open this page again, or use another browser.",
    )
    expect(updateLink()).toBeUndefined()
  })

  it("in X's app a stale Chrome without brands leads with Copy link and still gets the update line", async () => {
    posture.device = "phone"
    useUserAgent(androidXStale)
    await render()
    expect(intentLink()).toBeNull()
    expect(buttonNamed("Copy link")?.className).toContain("lcw-btn-gradient")
    expect(escapeBlock()?.textContent).toContain("Or tap ⋮ next to the web address at the bottom")
    expect(maybeLink()).toBe(PLAY)
  })

  it("in X's app a stale Chrome that names itself gets the update first, and Copy link as a pill", async () => {
    posture.device = "phone"
    useUserAgent(androidXStale)
    asChrome()
    try {
      await render()
      expect(updateLink()).toBe(PLAY)
      expect(intentLink()).toBeNull()
      expect(buttonNamed("Copy link")?.className).not.toContain("lcw-btn-gradient")
      expect(escapeBlock()?.textContent).not.toMatch(/⋮|⋯|Open in browser/)
      expect(escapeBlock()?.textContent).not.toContain("via=")
    } finally {
      delete (navigator as { userAgentData?: unknown }).userAgentData
    }
  })

  it("in X's Android app, which drops the Chrome link too, the up-front card leads with Copy link", async () => {
    posture.device = "phone"
    useUserAgent(`${UA.androidWebView} TwitterAndroid`)
    await render()
    expect(notice()).not.toBeNull()
    expect(openLink()).toBeUndefined()
    expect(buttonNamed("Copy link")?.className).toContain("lcw-btn-gradient")
    expect(escapeBlock()?.textContent).toContain(
      "Or tap ⋮ next to the web address at the bottom, then Open in browser.",
    )
    expect(container.querySelector("input")).toBeNull()
  })

  it("a recognized iPhone browser gets no Safari link", async () => {
    await failOnPhone(UA.iosSafari, notSupported())
    expect(refused()?.getAttribute("data-reason")).toBe("NotSupportedError")
    expect(escapeBlock()).toBeNull()
  })

  it("a refusal that is not about the browser never offers the way out", async () => {
    await failOnPhone(UA.androidChrome, new PhoneRequiredError())
    expect(refused()?.getAttribute("data-reason")).toBe("PhoneRequiredError")
    expect(escapeBlock()).toBeNull()
  })
})

describe("an app's built-in browser, before any request", () => {
  // The metrics module is mocked here, so its once-per-load dedupe is not: StrictMode's second
  // mount repeats the shown call, and the distinct calls are what the screen is judged on. The
  // real dedupe is covered in tests/inAppPings.test.tsx.
  const shown = () => {
    const calls = metrics.pingOncePerVisit.mock.calls
      .filter(([event]) => event === "campaign_in_app_shown")
      .map((call) => JSON.stringify(call))
    return [...new Set(calls)].map((call) => JSON.parse(call) as unknown[])
  }
  const taps = () => metrics.ping.mock.calls.filter(([event]) => event === "campaign_in_app_exit")

  beforeEach(() => {
    metrics.pingOncePerVisit.mockReset()
  })

  it("on iPhone in X, opens on the card: Copy link leads, X's menu follows, no form and no way to try", async () => {
    posture.device = "phone"
    useUserAgent(UA.iosX)
    await render()
    const card = notice()
    expect(card).not.toBeNull()
    expect(card?.querySelector("h2")?.textContent).toBe("Passkeys don't work in this app's browser")
    expect(card?.textContent).toContain("zk.money uses a passkey to create and open your account.")
    expect(container.querySelector("input")).toBeNull()
    expect(buttonNamed("Continue")).toBeUndefined()
    expect(openLink()).toBeUndefined()
    expect(buttonNamed("Copy link")?.className).toContain("lcw-btn-gradient")
    expect(escapeBlock()?.textContent).toContain(
      "Or tap ⋮ next to the web address at the bottom, then Open in browser.",
    )
    expect(account.select).not.toHaveBeenCalled()
    expect(attempts()).toBe(0)
    expect(shown()).toEqual([
      ["campaign_in_app_shown", { when: "up_front", in_app: "ios_x" }, "up_front"],
    ])
  })

  it("on iPhone in Instagram, offers Safari with the invite carried, and Back closes the sheet", async () => {
    posture.device = "phone"
    document.cookie = "lcw_invite=bcd2345; path=/"
    useUserAgent(UA.iosInstagram)
    const onClose = vi.fn()
    await render(onClose)
    expect(openLink()).toBe(
      "x-safari-https://launch.zk.money/?invite=bcd2345&via=in_app_card&in_app=ios_other",
    )
    expect(escapeBlock()?.textContent).toContain("Or tap ⋯ in this app")
    expect(window.location.search).toBe("?invite=bcd2345&via=in_app_card&in_app=ios_other")
    expect(shown()).toEqual([
      ["campaign_in_app_shown", { when: "up_front", in_app: "ios_other" }, "up_front"],
    ])
    await act(async () => clickText("Back"))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("on Android in a web view, opens on the card with Open in browser and Copy link only, and no form", async () => {
    posture.device = "phone"
    useUserAgent(UA.androidWebView)
    await render()
    const card = notice()
    expect(card?.querySelector("h2")?.textContent).toBe("Passkeys don't work in this app's browser")
    expect(openLink()).toContain("intent://launch.zk.money/")
    expect([...card!.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Copy link",
      "Back",
      "Report this issue",
    ])
    expect(container.querySelector("input")).toBeNull()
    expect(buttonNamed("Continue")).toBeUndefined()
    expect(account.select).not.toHaveBeenCalled()
    expect(attempts()).toBe(0)
    expect(shown()).toEqual([
      ["campaign_in_app_shown", { when: "up_front", in_app: "android_other" }, "up_front"],
    ])
  })

  it("a browser the rule misses gets no card up front, and its failure counts as after_miss", async () => {
    await failOnPhone(UA.androidChrome, notSupported())
    expect(refused()?.getAttribute("data-reason")).toBe("NotSupportedError")
    expect(shown().map(([, props]) => props)).toEqual([
      { when: "after_miss", in_app: "android_other" },
    ])
  })

  it("counts Copy link and Open in browser taps on the up-front card", async () => {
    posture.device = "phone"
    useClipboard({ writeText: vi.fn(async () => {}) })
    useUserAgent(UA.androidWebView)
    await render()
    await act(async () => clickText("Copy link"))
    await flush()
    // jsdom cannot follow the intent: link; the tap is counted before the browser would.
    container.addEventListener("click", (e) => e.preventDefault(), { once: true })
    await act(async () => escapeBlock()?.querySelector("a")?.click())
    expect(taps().map(([, props]) => props)).toEqual([
      { when: "up_front", in_app: "android_other", control: "copy_link" },
      { when: "up_front", in_app: "android_other", control: "open_link" },
    ])
  })

  it("the report link sends the user agent, the one thing that can show a wrong match", async () => {
    posture.device = "phone"
    useUserAgent(UA.iosX)
    await render()
    await act(async () => clickText("Report this issue"))
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({ title: "In-app browser notice", error: UA.iosX }),
    )
  })

  it("with a throwing clipboard, Copy link on the card says to select the address", async () => {
    posture.device = "phone"
    useClipboard({
      writeText: () => {
        throw new Error("denied")
      },
    })
    useUserAgent(UA.iosX)
    await render()
    await act(async () => clickText("Copy link"))
    await flush()
    expect(escapeBlock()?.textContent).toContain(
      "Press and hold the address above to select and copy it.",
    )
  })

  it("covers an iPad app's browser, with no phone check and no phone steps", async () => {
    useUserAgent(UA.ipadWebView)
    await render()
    expect(notice()).not.toBeNull()
    expect(openLink()).toBe("x-safari-https://launch.zk.money/?via=in_app_card&in_app=ios_other")
    expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
  })

  it.each([
    ["iPhone Safari", UA.iosSafari],
    ["Android Chrome", UA.androidChrome],
    ["macOS Safari", UA.macSafari],
    // A known miss: an in-app browser that claims to be Safari opens on the form.
    ["an in-app browser claiming Safari", UA.iosInAppClaimingSafari],
  ])("%s opens on the form and sends no card ping", async (_name, userAgent) => {
    posture.device = "phone"
    useUserAgent(userAgent)
    await render()
    expect(notice()).toBeNull()
    expect(container.querySelector("input")).not.toBeNull()
    expect(shown()).toEqual([])
    expect(taps()).toEqual([])
  })

  it("on iPhone in Telegram, which sends Safari's user agent, opens on the card with Safari's link", async () => {
    posture.device = "phone"
    useUserAgent(UA.iosTelegram)
    Object.assign(window, { TelegramWebviewProxy: {} })
    try {
      await render()
      expect(notice()).not.toBeNull()
      expect(container.querySelector("input")).toBeNull()
      expect(openLink()).toBe("x-safari-https://launch.zk.money/?via=in_app_card&in_app=ios_other")
      expect(shown()).toEqual([
        ["campaign_in_app_shown", { when: "up_front", in_app: "ios_other" }, "up_front"],
      ])
    } finally {
      delete (window as { TelegramWebviewProxy?: unknown }).TelegramWebviewProxy
    }
  })

  it("a Home Screen web app opens on the form", async () => {
    posture.device = "phone"
    useUserAgent(UA.iosX)
    Object.defineProperty(navigator, "standalone", { value: true, configurable: true })
    try {
      await render()
      expect(notice()).toBeNull()
      expect(container.querySelector("input")).not.toBeNull()
    } finally {
      delete (navigator as { standalone?: unknown }).standalone
    }
  })

  it.each([
    ["iPhone Safari", UA.iosSafari],
    ["Android Chrome", UA.androidChrome],
    ["an in-app browser claiming Safari", UA.iosInAppClaimingSafari],
  ])("%s still returns quietly on a sheet closed by hand", async (_name, userAgent) => {
    await failOnPhone(userAgent, dismissedAfter(1_500))
    expect(refused()).toBeNull()
    expect(container.textContent).toContain("Choose your zk.money")
  })

  it.each([
    ["iPhone Safari", UA.iosSafari],
    ["Android Chrome", UA.androidChrome],
    ["an in-app browser claiming Safari", UA.iosInAppClaimingSafari],
  ])("%s gets the card on a sheet refused at once", async (_name, userAgent) => {
    await failOnPhone(userAgent, dismissedAfter(40))
    expect(refused()?.getAttribute("data-reason")).toBe("InstantClose")
    expect(escapeBlock()).toBeNull()
    expect(buttonNamed("Try again")).toBeDefined()
    expect(buttonNamed("Back")).toBeDefined()
  })

  it("a laptop still returns quietly on a dismissed sheet, however fast", async () => {
    await failOnLaptop(UA.macSafari, dismissedAfter(40))
    expect(refused()).toBeNull()
    expect(container.textContent).toContain("Choose your zk.money")
  })
})

describe("the in-app card's mark on a reservation", () => {
  const reservedPings = () => campaignPings().filter(([event]) => event === "campaign_reserved")

  it("leaves a failed reservation unmarked on a load from the card's link", async () => {
    posture.device = "phone"
    useUserAgent(UA.iosSafari)
    account.reserve.mockResolvedValueOnce({ kind: "taken" })
    window.history.replaceState(null, "", "/?via=in_app_card&in_app=ios_x")
    captureEscapeArrival()
    await render()
    await signUp()
    expect(campaignPings()).toEqual([
      ["campaign_reserve_attempted", { attempt: "1" }],
      ["campaign_reserve_started", { attempt: "1" }],
      ["campaign_reserve_failed", { code: "taken", attempt: "1" }],
    ])
  })

  it("marks a reserve-only retry on a load from the card's link too", async () => {
    posture.device = "phone"
    useUserAgent(UA.iosSafari)
    account.reserve.mockResolvedValueOnce({ kind: "retry" })
    window.history.replaceState(null, "", "/?via=in_app_card&in_app=ios_x")
    captureEscapeArrival()
    await render()
    await signUp()
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(reservedPings()).toEqual([
      [
        "campaign_reserved",
        { fee_waived: true, attempt: "2+", via: "in_app_card", in_app: "ios_x" },
      ],
    ])
  })

  it("marks a reservation on a load from the card's link, and none after a reload", async () => {
    posture.device = "phone"
    useUserAgent(UA.iosSafari)
    window.history.replaceState(null, "", "/?via=in_app_card&in_app=ios_x")
    captureEscapeArrival()
    await render()
    await signUp()
    expect(reservedPings()).toEqual([
      [
        "campaign_reserved",
        { fee_waived: true, attempt: "1", via: "in_app_card", in_app: "ios_x" },
      ],
    ])

    // A reload: a new page load whose address carries no mark.
    metrics.ping.mockReset()
    resetEscapeArrivalForTests()
    resetReserveAttemptsForTests()
    act(() => root.unmount())
    root = createRoot(container)
    await render()
    await signUp()
    expect(reservedPings()).toEqual([["campaign_reserved", { fee_waived: true, attempt: "1" }]])
  })

  it("takes the mark off an in-app reload and puts it back on the card", async () => {
    posture.device = "phone"
    useUserAgent(UA.androidWebView)
    window.history.replaceState(null, "", "/?via=in_app_card&in_app=android_other")
    captureEscapeArrival()
    expect(window.location.search).toBe("")
    await render()
    expect(notice()).not.toBeNull()
    expect(window.location.search).toBe("?via=in_app_card&in_app=android_other")
  })
})

describe("the laptop help card after a closed sheet", () => {
  const WINDOWS = UA.windowsChrome
  const clock = { now: 0 }

  type Sheet = {
    /** Waits before the browser issues the request (focus, tab slot). */
    issueAfter?: number
    /** The browser issues the same request again this long after the first issue. */
    reissueAfter?: number
    /** How long the request stays open after its first issue. */
    openFor: number
    /** A passkey came back before the close: the follow-up prompt was closed. */
    created?: boolean
    hold?: Promise<unknown>
  }

  /** The browser's sheet for one ceremony, reporting through the page's own tracker. */
  const sheet =
    (s: Sheet) =>
    async (_entry: string, _handle: string, _hints: unknown, own: (c: unknown) => unknown) => {
      const inner = {
        create: async (request: object) => {
          clock.now += s.issueAfter ?? 0
          passkeyTelemetry.requestHook({ phase: "issued", kind: "create", request } as never)
          if (s.reissueAfter !== undefined) {
            clock.now += s.reissueAfter
            passkeyTelemetry.requestHook({ phase: "issued", kind: "create", request } as never)
            clock.now += s.openFor - s.reissueAfter
          } else {
            clock.now += s.openFor
          }
          await s.hold
          if (s.created) {
            passkeyTelemetry.requestHook({
              phase: "answered",
              kind: "create",
              request,
              evidence: {},
            } as never)
          }
          throw dismissed()
        },
        assert: async () => {
          throw new Error("no assertion in these tests")
        },
      }
      return (own(inner) as typeof inner).create({ rpId: "localhost" })
    }

  const help = () => container.querySelector<HTMLElement>('[data-testid="phone-help"]')
  const answerSelect = () => help()?.querySelector<HTMLSelectElement>("select") ?? null
  const answerValues = () =>
    Array.from(answerSelect()?.options ?? [])
      .map((option) => option.value)
      .filter(Boolean)
  function pickAnswer(value: string) {
    const select = answerSelect()!
    select.value = value
    select.dispatchEvent(new Event("change", { bubbles: true }))
  }
  const helpPings = () =>
    campaignPings().filter(([event]) => String(event).startsWith("campaign_phone_help_"))
  const passkeyRows = () =>
    metrics.ping.mock.calls
      .filter(([event]) => event === "passkey_ceremony")
      .map(([, props]) => props as Record<string, unknown>)

  /** A laptop sign-up through the steps sheet's `route`, its sheet scripted by `s`. */
  async function closeOnLaptop(s: Sheet, route = "Show QR Code") {
    account.select.mockImplementationOnce(sheet(s))
    await render()
    await signUp()
    await act(async () => clickText(route))
    // The key link only swaps the sheet to its key variant; that variant's button opens the prompt.
    if (route === "Have a security key? Use it instead") {
      await act(async () => clickText("Create account with my security key"))
    }
    await flush()
    await flush()
    await flush()
  }

  beforeEach(() => {
    clock.now = 0
    vi.spyOn(performance, "now").mockImplementation(() => clock.now)
    resetPhoneHelpForTests()
    useUserAgent(UA.macSafari)
  })

  it("a closed follow-up prompt on a laptop gets its own card, not the help card", async () => {
    account.select.mockRejectedValueOnce(markPasskeyWritten(dismissedAfter(25_000)))
    await render()
    await signUp()
    await act(async () => clickText("Show QR Code"))
    await flush()
    await flush()
    expect(help()).toBeNull()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("FollowUpClosed")
    expect(leftoverLink(pane)?.getAttribute("href")).toBe(LEFTOVER_HREF)
    expect(helpPings()).toEqual([])
  })

  it("says what the next prompt shows after a quick close, and counts the card", async () => {
    await closeOnLaptop({ openFor: 3_000 })
    expect(help()?.dataset.card).toBe("under_10s")
    expect(help()?.textContent).toContain("Create your passkey with your phone")
    expect(help()?.textContent).not.toContain("Bluetooth is on")
    expect(help()?.querySelector('[data-testid="passkey-leftover"]')).toBeNull()
    expect(helpPings()).toEqual([
      [
        "campaign_phone_help_shown",
        { sheet_open: "under_10s", sheet_route: "phone_qr", os: "macos" },
      ],
    ])
    expect(campaignPings()).toContainEqual([
      "campaign_reserve_failed",
      { code: "passkey_cancelled", attempt: "1" },
    ])
  })

  it("says the phone didn't connect after a long wait, and links the cleanup: the phone may hold a passkey", async () => {
    await closeOnLaptop({ openFor: 25_000 })
    expect(help()?.dataset.card).toBe("10s_plus")
    expect(help()?.textContent).toContain("Your phone didn't connect")
    expect(help()?.textContent).toContain("Check that Bluetooth")
    expect(help()?.textContent).not.toContain("Nothing was saved")
    expect(leftoverLink(help())?.getAttribute("href")).toBe(LEFTOVER_HREF)
  })

  it("reads exactly 10 seconds as a long wait", async () => {
    await closeOnLaptop({ openFor: 10_000 })
    expect(help()?.dataset.card).toBe("10s_plus")
  })

  it("times the request from its first issue, not from the click", async () => {
    await closeOnLaptop({ issueAfter: 10_000, openFor: 3_000 })
    expect(help()?.dataset.card).toBe("under_10s")
  })

  it("keeps the first issue time when the browser issues the request again", async () => {
    await closeOnLaptop({ reissueAfter: 9_000, openFor: 12_000 })
    expect(help()?.dataset.card).toBe("10s_plus")
    expect(passkeyRows()).toEqual([expect.objectContaining({ prompts: "1", elapsed: "10_60s" })])
  })

  it("adds the Windows line and the Windows Hello answer on Windows only", async () => {
    useUserAgent(WINDOWS)
    await closeOnLaptop({ openFor: 25_000 })
    expect(help()?.textContent).toContain('choose "iPhone, iPad or Android device" instead')
    expect(answerValues()).toEqual([
      "no_phone",
      "no_bluetooth",
      "windows_hello",
      "phone_failed",
      "other",
    ])
    expect(helpPings()[0]![1]).toMatchObject({ os: "windows" })
  })

  it("leaves both out on a Mac", async () => {
    await closeOnLaptop({ openFor: 25_000 })
    expect(help()?.textContent).not.toContain("Windows Hello")
    expect(answerValues()).toEqual(["no_phone", "no_bluetooth", "phone_failed", "other"])
  })

  it.each([
    ["Windows", UA.windowsChrome, "windows"],
    ["Linux", UA.linuxChrome, "linux"],
  ])("leads with the phone link on %s, and keeps Try again beside Back", async (_name, ua, os) => {
    useUserAgent(ua)
    await closeOnLaptop({ openFor: 25_000 })
    expect(buttonNamed("Sign up on your phone instead")?.className).toContain("lcw-btn-gradient")
    expect(buttonNamed("Try again")?.className).toContain("lcw-btn-glass")
    expect(help()?.textContent).toContain("Check that Bluetooth")

    await act(async () => clickText("Sign up on your phone instead"))
    expect(container.querySelector('[data-testid="phone-link"]')).not.toBeNull()
    await act(async () => clickText("Back"))
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenLastCalledWith(
      "create",
      "alice",
      ["hybrid"],
      expect.any(Function),
      expect.any(AbortSignal),
    )
    const card = { sheet_open: "10s_plus", sheet_route: "phone_qr", os }
    expect(helpPings().slice(1)).toEqual([
      ["campaign_phone_help_exit", { ...card, control: "phone_link" }],
      ["campaign_phone_help_exit", { ...card, control: "try_again" }],
    ])
  })

  it("leads with Try again on a Mac, the phone link beside Back", async () => {
    await closeOnLaptop({ openFor: 25_000 })
    expect(buttonNamed("Try again")?.className).toContain("lcw-btn-gradient")
    expect(buttonNamed("Sign up on your phone instead")?.className).toContain("lcw-btn-glass")
    expect(help()?.querySelector("h2")?.textContent).toBe(PHONE_HELP_COPY.slow.title)
    expect(help()?.querySelector('[data-testid="phone-help-extension"]')).toBeNull()
  })

  describe("where a password manager's extension answers creation", () => {
    const managerLine = () =>
      help()?.querySelector('[data-testid="phone-help-extension"]')?.textContent

    beforeEach(() => {
      Object.defineProperty(navigator, "credentials", {
        value: { get: Promise.resolve.bind(Promise, null), create: async () => null },
        configurable: true,
      })
    })

    afterEach(() => {
      delete (navigator as { credentials?: unknown }).credentials
    })

    it("blames nothing after a long close, and leads with the phone link", async () => {
      await closeOnLaptop({ openFor: 25_000 })
      expect(help()?.querySelector("h2")?.textContent).toBe(PHONE_HELP_COPY.extensionTitle)
      expect(managerLine()).toBe(PHONE_STEPS_COPY.extension)
      // The QR may still be what closed, so what to check stays.
      expect(help()?.textContent).toContain("Check that Bluetooth")
      expect(buttonNamed("Sign up on your phone instead")?.className).toContain("lcw-btn-gradient")
      expect(buttonNamed("Try again")?.className).toContain("lcw-btn-glass")
    })

    it("promises no QR code after a quick close: the manager can answer the retry first", async () => {
      await closeOnLaptop({ openFor: 3_000 })
      expect(help()?.dataset.card).toBe("under_10s")
      expect(help()?.querySelector("h2")?.textContent).toBe(PHONE_HELP_COPY.extensionTitle)
      expect(managerLine()).toBe(PHONE_STEPS_COPY.extension)
      expect(help()?.textContent).not.toContain(PHONE_HELP_COPY.quick.body)
    })

    it("carries the line on the card of a computer that can't reach a phone", async () => {
      posture.reach = "no-hybrid"
      await closeOnLaptop({ openFor: 25_000 }, "Create account with my security key")
      expect(help()?.dataset.card).toBe("no-phone")
      expect(managerLine()).toBe(PHONE_STEPS_COPY.extension)
      expect(help()?.textContent).toContain(PHONE_HELP_COPY.noPhone.body)
    })
  })

  it("keeps today's return to the name field after a close of the follow-up prompt", async () => {
    await closeOnLaptop({ openFor: 4_000, created: true })
    expect(help()).toBeNull()
    expect(container.textContent).toContain("Choose your zk.money")
    expect(helpPings()).toEqual([])
  })

  it("keeps today's return after a closed security key sheet where a phone is reachable", async () => {
    await closeOnLaptop({ openFor: 4_000 }, "Have a security key? Use it instead")
    expect(help()).toBeNull()
    expect(container.textContent).toContain("Choose your zk.money")
  })

  it("keeps today's return on a phone", async () => {
    posture.device = "phone"
    useUserAgent(UA.iosSafari)
    account.select.mockImplementationOnce(sheet({ openFor: 25_000 }))
    await render()
    await signUp()
    expect(help()).toBeNull()
    expect(container.textContent).toContain("Choose your zk.money")
    expect(helpPings()).toEqual([])
  })

  it("offers the phone link first on a computer that can't reach a phone", async () => {
    posture.reach = "no-hybrid"
    await closeOnLaptop({ openFor: 25_000 }, "Create account with my security key")
    expect(help()?.dataset.card).toBe("no-phone")
    expect(help()?.querySelector('[data-testid="passkey-leftover"]')).toBeNull()
    expect(help()?.textContent).toContain("Sign up on your phone instead?")
    expect(help()?.textContent).not.toMatch(/Windows Hello|What happened/)
    expect(helpPings()).toEqual([
      [
        "campaign_phone_help_shown",
        { sheet_open: "10s_plus", sheet_route: "security_key", os: "macos" },
      ],
    ])

    account.select.mockImplementationOnce(sheet({ openFor: 2_000 }))
    await act(async () => clickText("Try again with my security key"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenLastCalledWith(
      "create",
      "alice",
      ["security-key"],
      expect.any(Function),
      expect.any(AbortSignal),
    )
    expect(helpPings()).toContainEqual([
      "campaign_phone_help_exit",
      { sheet_open: "10s_plus", sheet_route: "security_key", os: "macos", control: "security_key" },
    ])
  })

  it("Try again opens the browser's QR prompt again, as a new attempt with no second check", async () => {
    await closeOnLaptop({ openFor: 3_000 })
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenLastCalledWith(
      "create",
      "alice",
      ["hybrid"],
      expect.any(Function),
      expect.any(AbortSignal),
    )
    expect(attempts()).toBe(2)
    expect(join).toHaveBeenCalled()
    expect(helpPings()).toContainEqual([
      "campaign_phone_help_exit",
      { sheet_open: "under_10s", sheet_route: "phone_qr", os: "macos", control: "try_again" },
    ])
  })

  it("shows the card again, with its own timing, after a second close", async () => {
    await closeOnLaptop({ openFor: 3_000 })
    account.select.mockImplementationOnce(sheet({ openFor: 30_000 }))
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    await flush()
    expect(help()?.dataset.card).toBe("10s_plus")
    expect(helpPings().filter(([event]) => event === "campaign_phone_help_shown")).toHaveLength(2)
  })

  it("the card's key link opens the sheet on the key variant, whose button runs the key", async () => {
    await closeOnLaptop({ openFor: 3_000 })
    expect(account.select).toHaveBeenCalledTimes(1)
    expect(attempts()).toBe(1)
    await act(async () => clickText("Have a security key? Use it instead"))
    await flush()
    // The card counted the tap and began a new attempt; the ceremony waits for the warning's button.
    expect(helpPings()).toContainEqual([
      "campaign_phone_help_exit",
      { sheet_open: "under_10s", sheet_route: "phone_qr", os: "macos", control: "security_key" },
    ])
    expect(attempts()).toBe(2)
    expect(account.select).toHaveBeenCalledTimes(1)
    expect(help()).toBeNull()
    const steps = container.querySelector('[data-testid="phone-steps"]')!.textContent ?? ""
    expect(steps).toContain("Create account with your security key")
    expect(steps).toContain("lose the key, lose the wallet")
    expect(steps).toContain("Use my phone instead")
    expect(document.activeElement?.textContent).toBe("Create account with my security key")

    await act(async () => clickText("Create account with my security key"))
    await flush()
    await flush()
    expect(attempts()).toBe(2)
    expect(account.select).toHaveBeenCalledTimes(2)
    expect(account.select).toHaveBeenLastCalledWith(
      "create",
      "alice",
      ["security-key"],
      expect.any(Function),
      expect.any(AbortSignal),
    )
  })

  it("closing the key sheet the card opened ends its attempt as preflight_cancelled", async () => {
    await closeOnLaptop({ openFor: 3_000 })
    // The card's key link starts a passkey attempt of its own, as the name form's Continue does,
    // so the close below ends a live attempt rather than the one the closed prompt already ended.
    // (The tracker sends a prompt-free cancel once per page load, which this file shares, so the
    // row itself is asserted in the tracker's tests.)
    const begin = vi.spyOn(passkeyTelemetry, "begin")
    try {
      await act(async () => clickText("Have a security key? Use it instead"))
      await flush()
      expect(begin).toHaveBeenCalledTimes(1)
      expect(begin).toHaveBeenCalledWith({ ceremony: "create" })
      const handle = begin.mock.results[0]!.value as ReturnType<typeof passkeyTelemetry.begin>
      const end = vi.spyOn(handle, "end")
      await act(async () =>
        container.querySelector<HTMLElement>('button[aria-label="Close"]')!.click(),
      )
      await flush()
      expect(end).toHaveBeenCalledTimes(1)
      expect(end).toHaveBeenCalledWith({ outcome: "cancelled", reason: "in_app_cancel" })
    } finally {
      begin.mockRestore()
    }
    expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
    expect(container.textContent).toContain("Choose your zk.money")
    expect(campaignPings()).toContainEqual([
      "campaign_reserve_failed",
      { code: "preflight_cancelled", attempt: "2+" },
    ])
    expect(account.select).toHaveBeenCalledTimes(1)
  })

  it("hands the page to the phone, and Back returns to the same card", async () => {
    rememberInviteFor()
    await closeOnLaptop({ openFor: 25_000 })
    await act(async () => clickText("Sign up on your phone instead"))
    const panel = container.querySelector('[data-testid="phone-link"]')!
    expect(panel.textContent).toContain("Your invite is kept.")
    expect(panel.querySelector(".lcw-escape__url")!.textContent).toBe(
      "https://launch.zk.money/?invite=bcd2345&via=phone_link",
    )
    expect(panel.querySelector('[role="img"] svg')).not.toBeNull()
    const writeText = vi.fn(() => Promise.resolve())
    useClipboard({ writeText })
    await act(async () => clickText("Copy link"))
    expect(writeText).toHaveBeenCalledWith("https://launch.zk.money/?invite=bcd2345&via=phone_link")
    await act(async () => clickText("Back"))
    expect(help()?.dataset.card).toBe("10s_plus")
    expect(
      helpPings().map(([event, props]) => [event, (props as { control?: string }).control]),
    ).toEqual([
      ["campaign_phone_help_shown", undefined],
      ["campaign_phone_help_exit", "phone_link"],
      ["campaign_phone_help_exit", "copy_link"],
    ])
  })

  it("returns to the name field with the typed tag on Back", async () => {
    await closeOnLaptop({ openFor: 3_000 })
    await act(async () => clickText("Back"))
    expect(help()).toBeNull()
    expect(container.querySelector<HTMLInputElement>("input")!.value).toBe("alice")
  })

  it("asks What happened? once: a pick answers and thanks, and a later card asks no more", async () => {
    await closeOnLaptop({ openFor: 25_000 })
    const placeholder = answerSelect()!.options[0]!
    expect(answerSelect()!.value).toBe("")
    expect(placeholder.textContent).toBe("Pick one (optional)")
    expect(placeholder.disabled).toBe(true)
    await act(async () => pickAnswer("no_bluetooth"))
    expect(help()?.textContent).toContain("Thanks.")
    expect(answerSelect()).toBeNull()
    expect(helpPings()).toContainEqual([
      "campaign_phone_help_answer",
      {
        sheet_open: "10s_plus",
        sheet_route: "phone_qr",
        os: "macos",
        close_answer: "no_bluetooth",
      },
    ])

    account.select.mockImplementationOnce(sheet({ openFor: 3_000 }))
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    await flush()
    expect(help()?.dataset.card).toBe("under_10s")
    expect(help()?.textContent).not.toContain("What happened?")
  })

  it("sends nothing for a skipped question, and Try again works without an answer", async () => {
    await closeOnLaptop({ openFor: 25_000 })
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(helpPings().some(([event]) => event === "campaign_phone_help_answer")).toBe(false)
    expect(join).toHaveBeenCalled()
  })

  it("asks no more after the name sheet is closed and opened again", async () => {
    await closeOnLaptop({ openFor: 25_000 })
    await act(async () => pickAnswer("phone_failed"))
    act(() => root.unmount())
    root = createRoot(container)
    await closeOnLaptop({ openFor: 25_000 })
    expect(help()).not.toBeNull()
    expect(help()?.textContent).not.toContain("What happened?")
    expect(helpPings().filter(([event]) => event === "campaign_phone_help_answer")).toHaveLength(1)
  })

  it("shows no card for a run that settles after its screen went away", async () => {
    let release!: () => void
    const hold = new Promise<void>((resolve) => (release = resolve))
    account.select.mockImplementationOnce(sheet({ openFor: 25_000, hold }))
    await render()
    await signUp()
    await act(async () => clickText("Show QR Code"))
    act(() => root.unmount())
    root = createRoot(container)
    await act(async () => release())
    await flush()
    expect(helpPings()).toEqual([])
  })

  it("ends the passkey request when its screen goes away, reserving and reporting nothing", async () => {
    let signal: AbortSignal | undefined
    account.select.mockImplementationOnce(
      (...args: unknown[]) =>
        new Promise((_, reject) => {
          signal = args[4] as AbortSignal
          signal.addEventListener("abort", () => reject(signal!.reason))
        }),
    )
    await render()
    await signUp()
    await act(async () => clickText("Show QR Code"))
    expect(signal?.aborted).toBe(false)
    act(() => root.unmount())
    root = createRoot(container)
    await flush()
    expect(signal?.aborted).toBe(true)
    expect(account.reserve).not.toHaveBeenCalled()
    expect(
      metrics.ping.mock.calls.filter(([event]) => event === "campaign_reserve_failed"),
    ).toEqual([])
  })

  it("keeps an older run's answer out of the newer run's card", async () => {
    let releaseA!: () => void
    const holdA = new Promise<void>((resolve) => (releaseA = resolve))
    account.select.mockImplementationOnce(sheet({ openFor: 2_000, created: true, hold: holdA }))
    await render()
    await signUp()
    await act(async () => clickText("Show QR Code"))
    act(() => root.unmount())
    root = createRoot(container)

    let releaseB!: () => void
    const holdB = new Promise<void>((resolve) => (releaseB = resolve))
    account.select.mockImplementationOnce(sheet({ openFor: 25_000, hold: holdB }))
    await render()
    await signUp()
    await act(async () => clickText("Show QR Code"))
    await act(async () => releaseA())
    await flush()
    await act(async () => releaseB())
    await flush()
    await flush()
    expect(help()?.dataset.card).toBe("10s_plus")
    expect(helpPings()).toEqual([
      [
        "campaign_phone_help_shown",
        { sheet_open: "10s_plus", sheet_route: "phone_qr", os: "macos" },
      ],
    ])
  })

  it("puts the phone check on laptop creation rows only", async () => {
    posture.reach = "unknown"
    await closeOnLaptop({ openFor: 3_000 })
    expect(passkeyRows()).toEqual([
      expect.objectContaining({
        ceremony: "create",
        reason: "prompt_closed",
        phone_reach: "unknown",
      }),
    ])
    metrics.ping.mockClear()
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    // Try again's own row carries the same check; it reserved without a request here.
    expect(passkeyRows().every((row) => row.phone_reach === "unknown")).toBe(true)
  })

  it("names no phone check on a phone", async () => {
    posture.device = "phone"
    useUserAgent(UA.iosSafari)
    account.select.mockImplementationOnce(sheet({ openFor: 3_000 }))
    await render()
    await signUp()
    expect(passkeyRows()).toEqual([expect.objectContaining({ reason: "prompt_closed" })])
    expect(passkeyRows()[0]).not.toHaveProperty("phone_reach")
    // A closed sheet names its own reason; the browser's error name rides on failed rows only.
    expect(passkeyRows()[0]).not.toHaveProperty("error_name")
  })

  function rememberInviteFor() {
    document.cookie = "lcw_invite=bcd2345; path=/"
  }
})

describe("the laptop sheet's lines before the prompt", () => {
  const line = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const THIS_COMPUTER = "phone-steps-this-computer"
  const EXTENSION = "phone-steps-extension"
  const WINDOWS_UNDER_BUTTON = "phone-steps-windows-under-button"
  const ALL = [THIS_COMPUTER, EXTENSION, WINDOWS_UNDER_BUTTON]
  const tip = () => line(THIS_COMPUTER)?.querySelector('[role="tooltip"]')?.textContent ?? ""
  const native = () => Promise.resolve.bind(Promise, null)
  const useCredentials = (value: { get: unknown; create: unknown }) =>
    Object.defineProperty(navigator, "credentials", { value, configurable: true })
  /** The browser's own functions, or a password manager's script over `create`. */
  const useExtension = (present: boolean) =>
    useCredentials({ get: native(), create: present ? async () => null : native() })

  afterEach(() => {
    delete (navigator as { credentials?: unknown }).credentials
  })

  async function openSheet(userAgent: string) {
    useUserAgent(userAgent)
    await render()
    await signUp()
  }

  it("shows none of them on a Mac whose browser answers passkeys itself", async () => {
    useExtension(false)
    await openSheet(UA.macSafari)
    expect(container.querySelector('[data-testid="phone-steps"]')).not.toBeNull()
    for (const id of ALL) expect(line(id)).toBeNull()
  })

  it("warns a browser with a password manager's extension, in a row whose tooltip names it", async () => {
    useExtension(true)
    await openSheet(UA.macSafari)
    const row = line(THIS_COMPUTER)!
    expect(row.closest(".lcw-phone-steps__why")).not.toBeNull()
    expect(row.querySelector("button")?.textContent).toBe(PHONE_STEPS_COPY.thisComputer.label)
    expect(row.querySelector("button")?.className).toContain("--gold")
    for (const sentence of PHONE_STEPS_COPY.thisComputer.extension)
      expect(tip()).toContain(sentence)
    expect(tip()).toContain("Bitwarden")
    expect(tip()).not.toContain("Windows Hello")
    expect(line(WINDOWS_UNDER_BUTTON)).toBeNull()
  })

  it("tells Windows which device to choose, in the row's tooltip", async () => {
    await openSheet(UA.windowsChrome)
    expect(tip()).toContain(PHONE_HELP_COPY.windows)
    expect(tip()).not.toContain("Bitwarden")
  })

  it("tells Windows which device to choose, under the QR button", async () => {
    await openSheet(UA.windowsChrome)
    const under = line(WINDOWS_UNDER_BUTTON)!
    expect(under.textContent).toBe(PHONE_HELP_COPY.windows)
    expect(under.closest(".lcw-phone-steps__why")).toBeNull()
    expect(under.tagName).toBe("P")
    expect(under.querySelector("button, a, [tabindex]")).toBeNull()
    const shot = container.querySelector(".lcw-phone-steps__shot")!
    expect(shot.compareDocumentPosition(under) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("keeps the row and the Windows line off a Linux browser that answers itself", async () => {
    await openSheet(UA.linuxChrome)
    for (const id of ALL) expect(line(id)).toBeNull()
  })

  it("names the extension before Windows Hello in one tooltip, the card's third", async () => {
    useExtension(true)
    await openSheet(UA.windowsChrome)
    const text = tip()
    expect(text.indexOf("Bitwarden")).toBeGreaterThan(-1)
    expect(text.indexOf(PHONE_HELP_COPY.windows)).toBeGreaterThan(text.indexOf("Bitwarden"))
    const steps = container.querySelector('[data-testid="phone-steps"]')!
    expect(steps.querySelectorAll('[role="tooltip"]')).toHaveLength(3)
    expect(account.select).not.toHaveBeenCalled()
  })

  it("says it in one line on the security-key variant, which a manager can answer too", async () => {
    useExtension(true)
    await openSheet(UA.windowsChrome)
    await act(async () => clickText("Have a security key? Use it instead"))
    expect(line(EXTENSION)?.textContent).toBe(PHONE_STEPS_COPY.extension)
    expect(line(EXTENSION)?.textContent).toContain("on this computer")
    for (const id of [THIS_COMPUTER, WINDOWS_UNDER_BUTTON]) expect(line(id)).toBeNull()
  })

  it("shows none of them on the security-key variant of a browser that answers itself", async () => {
    useExtension(false)
    await openSheet(UA.windowsChrome)
    await act(async () => clickText("Have a security key? Use it instead"))
    for (const id of ALL) expect(line(id)).toBeNull()
  })

  it("reads a manager's script over sign-in alone as no reason for the row", async () => {
    useCredentials({ get: async () => null, create: native() })
    await openSheet(UA.macSafari)
    expect(line(THIS_COMPUTER)).toBeNull()
  })
})

describe("the phone link on a refused laptop sign-up", () => {
  const PHONE_LINK = "Sign up on your phone instead"
  const helpPings = () =>
    campaignPings().filter(([event]) => String(event).startsWith("campaign_phone_help_"))

  it("sits beside Back under Try again, opens the QR panel, and Back returns to the refusal", async () => {
    const refusal = new PhoneRequiredError({ providerName: "Bitwarden" })
    await failOnLaptop(UA.macSafari, refusal)
    expect(refused()?.getAttribute("data-reason")).toBe("PhoneRequiredError")
    expect(buttonNamed("Try again")?.className).toContain("lcw-btn-gradient")
    expect(buttonNamed(PHONE_LINK)?.className).toContain("lcw-btn-glass")

    await act(async () => clickText(PHONE_LINK))
    const panel = container.querySelector('[data-testid="phone-link"]')!
    expect(panel.querySelector(".lcw-escape__url")!.textContent).toBe(
      "https://launch.zk.money/?via=phone_link",
    )
    useClipboard({ writeText: vi.fn(() => Promise.resolve()) })
    await act(async () => clickText("Copy link"))
    await act(async () => clickText("Back"))
    expect(refused()?.getAttribute("data-reason")).toBe("PhoneRequiredError")
    expect(refused()?.querySelector('[role="alert"]')?.textContent).toBe(refusal.message)
    // The tap counts belong to the help card.
    expect(helpPings()).toEqual([])

    await act(async () => clickText("Try again"))
    await flush()
    expect(container.querySelector('[data-testid="phone-steps"]')).not.toBeNull()
  })

  it.each([
    ["no key material", () => new NoPrfError()],
    ["a passkey that can't be backed up", () => new DeviceBoundPasskeyError()],
    ["an unsupported security key", () => new UnsupportedProviderError("security-key")],
  ])("keeps Try again first after %s", async (_name, refusal) => {
    await failOnLaptop(UA.windowsChrome, refusal())
    expect(buttonNamed("Try again")?.className).toContain("lcw-btn-gradient")
    expect(buttonNamed(PHONE_LINK)?.className).toContain("lcw-btn-glass")
  })

  it("leads where the browser can't use passkeys on this site, which offers no retry", async () => {
    await failOnLaptop(UA.macSafari, new RelatedOriginPasskeyError())
    expect(refused()?.getAttribute("data-reason")).toBe("RelatedOriginPasskeyError")
    expect(buttonNamed("Try again")).toBeUndefined()
    expect(buttonNamed(PHONE_LINK)?.className).toContain("lcw-btn-gradient")
  })

  it("leads where the browser can't reach a phone, and Back returns to that refusal", async () => {
    posture.reach = "below-floor"
    await render()
    await signUp()
    expect(buttonNamed("Try again")).toBeUndefined()
    expect(buttonNamed(PHONE_LINK)?.className).toContain("lcw-btn-gradient")
    await act(async () => clickText(PHONE_LINK))
    expect(container.querySelector('[data-testid="phone-link"]')).not.toBeNull()
    await act(async () => clickText("Back"))
    expect(refused()?.getAttribute("data-reason")).toBe("PhoneUnreachableError")
  })

  it("is not offered after an unsupported manager, which the phone would offer again", async () => {
    await failOnLaptop(UA.macSafari, new UnsupportedProviderError("manager"))
    expect(refused()).not.toBeNull()
    expect(buttonNamed(PHONE_LINK)).toBeUndefined()
    expect(buttonNamed("Try again")?.className).toContain("lcw-btn-gradient")
  })

  it("is not offered on a phone", async () => {
    await failOnPhone(UA.iosSafari, new PhoneRequiredError())
    expect(refused()?.getAttribute("data-reason")).toBe("PhoneRequiredError")
    expect(buttonNamed(PHONE_LINK)).toBeUndefined()
  })

  it("is not offered by a refusal card given no handler", async () => {
    const { PasskeyRefusal } = await import("../src/components/PasskeyRefusal")
    await act(async () =>
      root.render(
        <PasskeyRefusal error={new PhoneRequiredError()} onRetry={() => {}} onBack={() => {}} />,
      ),
    )
    expect(refused()).not.toBeNull()
    expect(buttonNamed(PHONE_LINK)).toBeUndefined()
  })
})

describe("loss notice", () => {
  const continueButton = () =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === "Continue")

  it("shows with a phone's sign-up button before any tap", async () => {
    posture.device = "phone"
    await render()
    await flush()
    expect(continueButton()).toBeDefined()
    const notices = container.querySelectorAll('[data-testid="passkey-loss-notice"]')
    expect(notices).toHaveLength(1)
    expect(notices[0]!.textContent).toContain(
      "There is no account recovery. Lose your passkey, lose the wallet.",
    )
    expect(account.select).not.toHaveBeenCalled()
  })

  it("stays off a laptop's name form: its sheet carries the line", async () => {
    await render()
    await flush()
    expect(continueButton()).toBeDefined()
    expect(container.querySelector('[data-testid="passkey-loss-notice"]')).toBeNull()
  })
})

describe("iOS floor notice", () => {
  it("shows on a phone below the floor and not on a laptop", async () => {
    posture.device = "phone"
    posture.iosBelow = true
    await render()
    await flush()
    expect(container.querySelector('[data-testid="ios-floor-notice"]')).not.toBeNull()

    act(() => root.unmount())
    container.remove()
    posture.device = "laptop"
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await render()
    await flush()
    expect(container.querySelector('[data-testid="ios-floor-notice"]')).toBeNull()
  })
})
