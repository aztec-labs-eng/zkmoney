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

const posture = vi.hoisted(() => ({
  device: "laptop" as "laptop" | "phone",
  iosBelow: false,
}))

vi.mock("@obsidion/passkey-web", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>
  return {
    ...actual,
    currentDevicePosture: () => posture.device,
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
const onSignIn = vi.fn()
beforeEach(() => {
  posture.device = "laptop"
  posture.iosBelow = false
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
  onSignIn.mockReset()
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
        <Register onClose={() => {}} onSignIn={onSignIn} />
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

/** Type a name and click the CTA: the ceremony runs straight from this click. */
async function signUp() {
  await act(async () => type("alice"))
  await act(async () => clickText("Sign up with passkey"))
  await flush()
  await flush()
}

describe("one-click sign-up", () => {
  it("runs the ceremony straight from the CTA click, then reserves and joins", async () => {
    await render()
    await signUp()
    expect(account.select).toHaveBeenCalledTimes(1)
    expect(account.select).toHaveBeenCalledWith("create", "alice")
    expect(account.reserve).toHaveBeenCalled()
    expect(join).toHaveBeenCalled()
  })

  it("shows no interstitial of any kind before the ceremony", async () => {
    // The ceremony must ride the CTA click's user activation: nothing may render between them.
    account.select.mockImplementation(async () => {
      expect(container.querySelector('[data-testid="phone-steps"]')).toBeNull()
      expect(container.textContent).not.toContain("Welcome")
      return { address: "0xabc" }
    })
    await render()
    await signUp()
    expect(account.select).toHaveBeenCalled()
  })

  it("a phone runs the same one-click path", async () => {
    posture.device = "phone"
    await render()
    await signUp()
    expect(account.select).toHaveBeenCalledWith("create", "alice")
    expect(join).toHaveBeenCalled()
  })

  it("the sign-in helper hands over to the sign-in flow", async () => {
    await render()
    await act(async () => clickText("Sign in"))
    expect(onSignIn).toHaveBeenCalled()
    expect(account.select).not.toHaveBeenCalled()
  })
})

describe("refusals and cancels", () => {
  it("a dismissed sheet returns to the name entry and fires passkey_cancelled", async () => {
    account.select.mockRejectedValue(
      Object.assign(new Error("dismissed"), { name: "NotAllowedError" }),
    )
    await render()
    await signUp()
    expect(container.querySelector('[data-testid="passkey-refused"]')).toBeNull()
    expect(container.textContent).toContain("Choose your zk.money")
    expect(metrics.ping).toHaveBeenCalledWith("campaign_reserve_failed", {
      code: "passkey_cancelled",
    })
  })

  it("a policy refusal shows the wallet's words and Try again re-runs the entry", async () => {
    account.select.mockRejectedValueOnce(new PhoneRequiredError())
    await render()
    await signUp()
    const pane = container.querySelector('[data-testid="passkey-refused"]')
    expect(pane?.getAttribute("data-reason")).toBe("PhoneRequiredError")
    expect(pane?.textContent).toContain("Use your phone")

    await act(async () => clickText("Try again"))
    await flush()
    await flush()
    expect(account.select).toHaveBeenCalledTimes(2)
    expect(join).toHaveBeenCalled()
  })

  it("the no-account refusal uses the campaign's body and Back returns to name entry", async () => {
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

  it("an ambiguity refusal offers no retry", async () => {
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
