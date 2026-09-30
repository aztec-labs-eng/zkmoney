// @vitest-environment jsdom
import { StrictMode, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  AmbiguousPasskeyError,
  NoPrfError,
  NoWalletForPasskeyError,
  PhoneRequiredError,
} from "@obsidion/passkey-web"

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

vi.mock("@obsidion/passkey-web", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>
  return {
    ...actual,
    currentDevicePosture: () => posture.device,
    currentPhoneReach: () => posture.deferred?.promise ?? Promise.resolve(posture.reach),
    currentUserAgentInfo: async () => ({ osFamily: "ios", osVersionReported: "18.3" }),
    iosBelowFloor: () => posture.iosBelow,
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
    claim: {
      signature: "0x",
      nonce: "1",
      deadline: "1790000000",
      terms: { fee: "500000000000000000", reduced: true },
    },
  })
  account.complete.mockReset().mockResolvedValue({
    id: "u1",
    name: "n",
    image: null,
    handle: "alice",
    inviteCountGeneral: 0,
    inviteCountShareOnX: 0,
    tagEarned: false,
  })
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
})

const flush = () =>
  act(async () => {
    await Promise.resolve()
  })

async function render() {
  // StrictMode double-invokes effects in dev: it would wedge a mounted-ref that never resets.
  await act(async () =>
    root.render(
      <StrictMode>
        <Register onClose={() => {}} />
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
    expect(steps?.textContent).toContain("Welcome alice!")
    expect(steps?.textContent).toContain("Use your phone or security key")
    expect(account.select).not.toHaveBeenCalled()

    await act(async () => clickText("Sign up with passkey"))
    await flush()
    await flush()
    // Both routes ride into the ceremony, so the browser's sheet offers the phone and the key.
    expect(account.select).toHaveBeenCalledWith(
      "create",
      "alice",
      ["hybrid", "security-key"],
      expect.any(Function),
    )
    expect(account.reserve).toHaveBeenCalled()
    expect(join).toHaveBeenCalled()
  })

  // The one button may create the passkey on a security key, which keeps the only copy.
  it("promises a backup only for a phone while it offers a security key", async () => {
    await render()
    await signUp()
    const steps = container.querySelector('[data-testid="phone-steps"]')!.textContent ?? ""
    expect(steps).not.toContain("Backed up automatically")
    expect(steps).toContain("A phone backs it up automatically")
    expect(steps).toContain("A security key keeps the only copy")

    await act(async () => clickText("Sign up with passkey"))
    await flush()
    expect(account.select).toHaveBeenCalledWith(
      "create",
      "alice",
      ["hybrid", "security-key"],
      expect.any(Function),
    )
  })

  it("refuses a browser below the floor, without a ceremony", async () => {
    posture.reach = "below-floor"
    await render()
    await signUp()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane).not.toBeNull()
    expect(pane?.textContent).toContain("can't create a wallet passkey")
    expect(account.select).not.toHaveBeenCalled()
  })

  it("offers a security key when the browser cannot reach a phone", async () => {
    posture.reach = "no-hybrid"
    await render()
    await signUp()
    expect(container.querySelector('[data-testid="passkey-refused"]')).toBeNull()
    const steps = container.querySelector('[data-testid="phone-steps"]')!.textContent ?? ""
    expect(steps).toMatch(/security key/i)
    // The route this browser lacks may be explained, never given as the instruction; and a key
    // keeps the only copy, so nothing here promises a backup.
    expect(steps).not.toMatch(/scan|QR|phone|backed up/i)

    await act(async () => clickText("Sign up with passkey"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenCalledWith(
      "create",
      "alice",
      ["security-key"],
      expect.any(Function),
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
    expect(account.select).toHaveBeenCalledWith("create", "alice", undefined, expect.any(Function))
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
    account.select.mockRejectedValue(
      Object.assign(new Error("dismissed"), { name: "NotAllowedError" }),
    )
    await render()
    await signUp()
    expect(container.querySelector('[data-testid="passkey-refused"]')).toBeNull()
    expect(container.textContent).toContain("Choose your zk.money")
    expect(metrics.ping).toHaveBeenCalledWith("campaign_reserve_failed", {
      code: "passkey_cancelled",
      attempt: "1",
    })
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
    await act(async () => clickText("Sign up with passkey"))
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

  it("a laptop sign-up refused for its route says where the passkey must be saved", async () => {
    account.select.mockRejectedValueOnce(new PhoneRequiredError())
    await render()
    await signUp()
    await act(async () => clickText("Sign up with passkey"))
    await flush()
    await flush()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.textContent).toContain("Use your phone or a security key")
    const body = pane?.querySelector('[role="alert"]')?.textContent
    expect(body).toContain("To create your account, use your phone or a security key")
    expect(body).toContain("Select Try again")
    expect(body).toContain("decline it")
    expect(body).toContain("scan the QR code, or use your security key")
  })

  it.each(["laptop", "phone"] as const)(
    "a %s sign-up refused for no key material names a route that can give it",
    async (device) => {
      posture.device = device
      account.select.mockRejectedValueOnce(new NoPrfError())
      await render()
      await signUp()
      if (device === "laptop") {
        await act(async () => clickText("Sign up with passkey"))
        await flush()
        await flush()
      }
      const pane = container.querySelector('[data-testid="passkey-refused"]')
      expect(pane?.querySelector("h2")?.textContent).toBe("Try a different passkey manager")
      expect(pane?.querySelector('[role="alert"]')?.textContent).toBe(
        "This passkey didn't return the key the wallet needs. Select Try again, then use a " +
          "security key or choose a different passkey manager in your browser's prompt. On a " +
          "computer, you can also open this page in your phone's browser and sign up " +
          "there. You can delete the passkey this attempt saved from the password manager that " +
          "holds it.",
      )
      expect(pane?.textContent).toContain("Try again")
    },
  )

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

    await act(async () => clickText("Report this issue"))
    expect(report).toHaveBeenCalledWith({
      context: "campaign:reserve",
      title: "Passkey refused: ExtensionError",
      error: err,
    })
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
    await act(async () => clickText("Sign up with passkey"))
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
