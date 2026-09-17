// @vitest-environment jsdom
import { StrictMode, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  AmbiguousPasskeyError,
  NoWalletForPasskeyError,
  PhoneRequiredError,
} from "@obsidion/passkey-web"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

type Deferred = { promise: Promise<string>; resolve: (v: string) => void }
const posture = vi.hoisted(() => ({
  device: "laptop" as "laptop" | "phone",
  reach: "ok" as string,
  iosBelow: false,
  deferred: null as { promise: Promise<string>; resolve: (v: string) => void } | null,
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
vi.mock("../src/registration/accountServiceClient", () => ({
  checkNameAvailability: vi.fn(async () => "available"),
}))
vi.mock("../src/registration/handoff", () => ({ rememberReservation: vi.fn() }))
const metrics = vi.hoisted(() => ({ ping: vi.fn(), pingOncePerVisit: vi.fn() }))
vi.mock("../src/lib/metrics", () => ({
  ping: metrics.ping,
  pingOncePerVisit: metrics.pingOncePerVisit,
}))
const join = vi.hoisted(() => vi.fn())
vi.mock("../src/state/app", () => ({ useApp: () => ({ join }) }))

const { Register } = await import("../src/screens/Register")

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  posture.device = "laptop"
  posture.reach = "ok"
  posture.iosBelow = false
  posture.deferred = null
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
  })
  metrics.ping.mockReset()
  join.mockReset()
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

function defer(): Deferred {
  let resolve!: (v: string) => void
  const promise = new Promise<string>((r) => (resolve = r))
  return { promise, resolve }
}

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

/** Type a name, Reserve tag → the explain sheet. */
async function toExplain() {
  await act(async () => type("alice"))
  await act(async () => clickText("Reserve tag"))
  await flush()
}

describe("laptop preflight", () => {
  it("shows the phone steps before any ceremony, and runs it only on a route click", async () => {
    await render()
    await toExplain()
    await act(async () => clickText("Reserve with passkey"))
    await flush()
    expect(container.querySelector('[data-testid="phone-steps"]')).not.toBeNull()
    expect(account.select).not.toHaveBeenCalled()

    await act(async () => clickText("Scan a QR code with my phone"))
    await flush()
    await flush()
    // The picked route rides into the ceremony, so the browser's sheet opens on that device.
    expect(account.select).toHaveBeenCalledWith("create", "alice", ["hybrid"])
    expect(join).toHaveBeenCalled()
  })

  it("the security-key button runs the same ceremony on the key's route", async () => {
    await render()
    await toExplain()
    await act(async () => clickText("Reserve with passkey"))
    await flush()
    await act(async () => clickTestId("phone-steps-security-key"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenCalledWith("create", "alice", ["security-key"])
  })

  it("refuses a browser below the floor, without a ceremony", async () => {
    posture.reach = "below-floor"
    await render()
    await toExplain()
    await act(async () => clickText("Reserve with passkey"))
    await flush()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane).not.toBeNull()
    expect(pane?.textContent).toContain("can't reach your phone")
    expect(account.select).not.toHaveBeenCalled()
  })

  it("offers a security key when the browser cannot reach a phone", async () => {
    posture.reach = "no-hybrid"
    await render()
    await toExplain()
    await act(async () => clickText("Reserve with passkey"))
    await flush()
    expect(container.querySelector('[data-testid="passkey-refused"]')).toBeNull()
    const steps = container.querySelector('[data-testid="phone-steps"]')!.textContent ?? ""
    expect(steps).toMatch(/security key/i)
    // The route this browser lacks may be explained, never given as the instruction.
    expect(steps).not.toMatch(/scan|QR/i)

    await act(async () => clickText("Continue with my security key"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenCalledWith("create", "alice", ["security-key"])
  })

  it("an assert entry routes through the same probe and steps as create", async () => {
    // The explain sheet's "Show passkeys" and the pick sheet's reserved-name link both call the
    // shared preflight; this exercises it via "Show passkeys", so a laptop assert sees the steps.
    await render()
    await toExplain()
    await act(async () => clickText("Show passkeys"))
    await flush()
    expect(container.querySelector('[data-testid="phone-steps"]')).not.toBeNull()
    expect(account.select).not.toHaveBeenCalled()
  })

  it("a cancel during the phone steps returns to the originating step", async () => {
    await render()
    await toExplain()
    await act(async () => clickText("Reserve with passkey"))
    await flush()
    await act(async () => clickTestId("phone-steps-cancel"))
    await flush()
    expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
    expect(container.textContent).toContain("Welcome")
    expect(account.select).not.toHaveBeenCalled()
  })

  it("a probe that resolves after a cancel does not reopen the flow", async () => {
    const d = defer()
    posture.deferred = d
    await render()
    await toExplain()
    await act(async () => clickText("Reserve with passkey"))
    await flush()
    // Still probing: the cancel is available and the steps are not shown yet.
    expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
    expect(container.textContent).toContain("Checking your phone")
    await act(async () => clickText("Cancel"))
    await flush()
    expect(container.textContent).toContain("Welcome")
    // The stale probe settles now; it must not advance the cancelled attempt to the steps.
    await act(async () => {
      d.resolve("ok")
      await Promise.resolve()
    })
    expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
    expect(container.textContent).toContain("Welcome")
    expect(account.select).not.toHaveBeenCalled()
  })
})

describe("phone posture", () => {
  it("runs the ceremony without the phone steps", async () => {
    posture.device = "phone"
    await render()
    await toExplain()
    await act(async () => clickText("Reserve with passkey"))
    await flush()
    await flush()
    expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
    // No steps, so no route: a phone's own passkey is the only one it can use, and its sheet is
    // never steered.
    expect(account.select).toHaveBeenCalledWith("create", "alice", undefined)
    expect(join).toHaveBeenCalled()
  })
})

describe("refusals and cancels", () => {
  it("a dismissed sheet returns to the originating step and fires passkey_cancelled", async () => {
    posture.device = "phone"
    account.select.mockRejectedValue(
      Object.assign(new Error("dismissed"), { name: "NotAllowedError" }),
    )
    await render()
    await toExplain()
    await act(async () => clickText("Reserve with passkey"))
    await flush()
    expect(container.querySelector('[data-testid="passkey-refused"]')).toBeNull()
    expect(container.textContent).toContain("Welcome")
    expect(metrics.ping).toHaveBeenCalledWith("campaign_reserve_failed", {
      code: "passkey_cancelled",
    })
  })

  it("a policy refusal shows the wallet's words; a phone-required retry restarts through the steps", async () => {
    posture.device = "phone"
    account.select.mockRejectedValueOnce(new PhoneRequiredError())
    await render()
    await toExplain()
    await act(async () => clickText("Reserve with passkey"))
    await flush()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("PhoneRequiredError")
    expect(pane?.textContent).toContain("Use your phone")

    // Try again re-runs the entry: on a phone it goes straight to the (now succeeding) ceremony.
    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenCalledTimes(2)
  })

  it("a refusal on a computer with no phone route retries back into the key steps", async () => {
    posture.reach = "no-hybrid"
    account.select.mockRejectedValueOnce(new PhoneRequiredError())
    await render()
    await toExplain()
    await act(async () => clickText("Reserve with passkey"))
    await flush()
    await act(async () => clickText("Continue with my security key"))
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

  it("the sign-up sheet keeps the passkey pitch short and skips the backup promise", async () => {
    await render()
    await toExplain()
    const sheet = container.textContent ?? ""
    expect(sheet).not.toContain("Backed up automatically")
    expect(sheet).toMatch(/no password, no seed phrase/i)
    expect(sheet).toMatch(/log in with your passkey manager/i)
  })

  it("the no-account refusal uses the campaign's body and Back returns to name entry", async () => {
    posture.device = "phone"
    account.select.mockRejectedValue(new NoWalletForPasskeyError())
    await render()
    await toExplain()
    await act(async () => clickText("Reserve with passkey"))
    await flush()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("NoWalletForPasskeyError")
    expect(pane?.textContent).toContain("No campaign account for this passkey")
    await act(async () => clickText("Back"))
    await flush()
    expect(container.textContent).toContain("Choose your zk.money")
  })

  it("an ambiguity refusal offers no retry", async () => {
    posture.device = "phone"
    account.select.mockRejectedValue(new AmbiguousPasskeyError())
    await render()
    await toExplain()
    await act(async () => clickText("Reserve with passkey"))
    await flush()
    const pane = container.querySelector('[data-testid="passkey-refused"]')!
    expect(pane.getAttribute("data-reason")).toBe("AmbiguousPasskeyError")
    const buttons = [...pane.querySelectorAll("button")].map((b) => b.textContent)
    expect(buttons).not.toContain("Try again")
    expect(buttons).toContain("Back")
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
