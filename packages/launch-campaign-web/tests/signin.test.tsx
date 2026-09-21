// @vitest-environment jsdom
import { StrictMode, act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NoWalletForPasskeyError } from "@obsidion/passkey-web"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const posture = vi.hoisted(() => ({
  device: "phone" as "laptop" | "phone",
}))

vi.mock("@obsidion/passkey-web", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>
  return {
    ...actual,
    currentDevicePosture: () => posture.device,
    currentUserAgentInfo: async () => ({ osFamily: "ios", osVersionReported: "18.4" }),
  }
})

const account = vi.hoisted(() => ({ select: vi.fn(), signIn: vi.fn() }))
vi.mock("../src/registration/campaignAccount", () => ({
  selectCampaignIdentity: account.select,
  signInCurrentIdentity: account.signIn,
}))

const session = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock("../src/auth", () => ({ fetchSessionUser: session.fetch }))

const join = vi.hoisted(() => vi.fn())
vi.mock("../src/state/app", () => ({ useApp: () => ({ join }) }))

const { SignInFlow } = await import("../src/flows/SignInFlow")

const user = {
  handle: "alice",
  tag: "alice.zk.money",
  avatarUrl: "a.png",
  inviteCountGeneral: 0,
  inviteCountShareOnX: 0,
}

let container: HTMLDivElement
let root: Root
const onClose = vi.fn()
beforeEach(() => {
  posture.device = "phone"
  account.select.mockReset().mockResolvedValue({ address: "0xabc" })
  account.signIn.mockReset().mockResolvedValue(undefined)
  session.fetch.mockReset().mockResolvedValue(user)
  join.mockReset()
  onClose.mockReset()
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
  await act(async () =>
    root.render(
      <StrictMode>
        <SignInFlow onClose={onClose} />
      </StrictMode>,
    ),
  )
}

describe("SignInFlow", () => {
  it("asserts a passkey, signs in, and joins as the session user", async () => {
    await render()
    await flush()
    expect(account.select).toHaveBeenCalledTimes(1)
    expect(account.select).toHaveBeenCalledWith("passkey", "")
    expect(account.signIn).toHaveBeenCalledTimes(1)
    expect(join).toHaveBeenCalledWith(user)
    expect(onClose).not.toHaveBeenCalled()
  })

  it("closes quietly when the passkey sheet is dismissed", async () => {
    const cancel = new Error("dismissed")
    cancel.name = "NotAllowedError"
    account.select.mockRejectedValue(cancel)
    await render()
    await flush()
    expect(onClose).toHaveBeenCalled()
    expect(join).not.toHaveBeenCalled()
  })

  it("shows a policy refusal in the campaign's words", async () => {
    account.select.mockRejectedValue(new NoWalletForPasskeyError())
    await render()
    await flush()
    const refused = container.querySelector("[data-testid='passkey-refused']")
    expect(refused?.getAttribute("data-reason")).toBe("NoWalletForPasskeyError")
    expect(join).not.toHaveBeenCalled()
  })

  it("errors instead of joining when the session has no tag", async () => {
    session.fetch.mockResolvedValue(null)
    await render()
    await flush()
    expect(join).not.toHaveBeenCalled()
    expect(container.textContent).toContain("no tag yet")
  })

  it("a laptop runs the assertion at once, with no steps and no route", async () => {
    // The browser's own chooser decides which passkey answers, a password manager's extension
    // among them; the account layer admits this computer's copy.
    posture.device = "laptop"
    await render()
    await flush()
    expect(container.querySelector("[data-testid='phone-steps']")).toBeNull()
    expect(account.select).toHaveBeenCalledTimes(1)
    expect(account.select).toHaveBeenCalledWith("passkey", "")
  })
})
