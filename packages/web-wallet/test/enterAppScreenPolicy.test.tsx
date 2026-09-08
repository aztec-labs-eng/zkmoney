/**
 * /enter under the phone policy: a refusal from the passkey policy, a passkey no anchor names, and
 * any other failure all keep the user on the screen with the reason and a retry. Only a cancelled
 * prompt, or a cancel at the phone steps, falls through to /claim.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
vi.setConfig({ testTimeout: 30_000 })

const h = vi.hoisted(() => ({
  navigate: vi.fn(),
  enterWithPasskey: vi.fn(),
  showReportableError: vi.fn(),
  fireEvent: vi.fn(),
  saveWalletIdentity: vi.fn(),
}))

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => h.navigate,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ setObsidionAccount: vi.fn() }),
  useAztecContext: () => ({ obsidionWallet: { wallet: true } }),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ rpId: "localhost" }),
}))
vi.mock("../src/features/onboarding/oxideOnboarding", () => ({
  enterWithPasskey: h.enterWithPasskey,
  confirmTag: vi.fn(),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ probePhoneReach: async () => "unknown", useLaptopRoute: () => {} }),
}))
vi.mock("../src/features/identity/admission", () => ({ checkAdmission: vi.fn() }))
vi.mock("../src/features/identity/walletIdentity", () => ({
  saveWalletIdentity: h.saveWalletIdentity,
}))
vi.mock("../src/features/paylink/claimStash", () => ({ peekClaimStash: () => undefined }))
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({ decodeLink: vi.fn() }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: h.showReportableError }))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: h.fireEvent,
  failureCode: (e: unknown) => (e instanceof Error ? e.name : "err"),
}))
vi.mock("../src/features/onboarding/InvitationChrome", () => ({
  InvitationChrome: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}))
vi.mock("../src/features/onboarding/OnboardingCard", () => ({
  OnboardingSpinnerBody: ({ label }: { label: string }) => <div>{label}</div>,
}))
vi.mock("../src/features/onboarding/steps/ConfirmTagModal", () => ({ ConfirmTagModal: () => null }))
vi.mock("../src/features/onboarding/steps/InvitationStep", () => ({ InvitationStep: () => null }))
vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({
    title,
    testId,
    onClick,
  }: {
    title: string
    testId?: string
    onClick?: () => void
  }) => (
    <button data-testid={testId} onClick={onClick}>
      {title}
    </button>
  ),
  NumberedStepRow: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}))

let container: HTMLDivElement
let root: Root

const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)))

// The module registry is reset per test, so the errors come from the same registry as the screen:
// `isPasskeyPolicyError` is an `instanceof` check.
const policyErrors = () => import("@obsidion/passkey-web")

async function render(path = "/enter") {
  const { EnterAppScreen } = await import("../src/features/onboarding/EnterAppScreen")
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <EnterAppScreen />
      </MemoryRouter>,
    )
  })
  await flush()
}

type EnterOptions = { gate: () => Promise<void>; discover?: boolean }
/** An entry that waits at the gate the way the real one does, then answers `result`. */
const gatedEntry = (result: unknown) =>
  h.enterWithPasskey.mockImplementationOnce(
    async (_w: unknown, _c: unknown, _h: unknown, options: EnterOptions) => {
      await options.gate()
      return result
    },
  )
const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)

const navigatedToClaim = () =>
  h.navigate.mock.calls.some((call) => (call as unknown[])[0] === "/claim")
const refused = () => container.querySelector<HTMLElement>('[data-testid="enter-refused"]')
const retry = () => container.querySelector<HTMLButtonElement>('[data-testid="enter-retry"]')!

beforeEach(() => {
  vi.resetModules()
  h.navigate.mockClear()
  h.enterWithPasskey.mockReset()
  h.showReportableError.mockClear()
  h.fireEvent.mockClear()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("EnterAppScreen refusals", () => {
  it("a phone-required refusal stays on /enter with the reason and a retry", async () => {
    const { PhoneRequiredError, DeviceBoundPasskeyError } = await policyErrors()
    h.enterWithPasskey.mockRejectedValueOnce(new PhoneRequiredError())
    await render()
    expect(container.textContent).toContain("Use your phone")
    expect(refused()?.dataset.reason).toBe("PhoneRequiredError")
    expect(navigatedToClaim()).toBe(false)
    // Not an error to report, but a failed entry the funnel counts.
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(h.fireEvent).toHaveBeenCalledWith("action_failed", {
      action: "enter",
      code: "PhoneRequiredError",
    })

    h.enterWithPasskey.mockRejectedValueOnce(new DeviceBoundPasskeyError())
    await act(async () => retry().click())
    await flush()
    expect(h.enterWithPasskey).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain("can't be backed up")
    expect(refused()?.dataset.reason).toBe("DeviceBoundPasskeyError")
    expect(navigatedToClaim()).toBe(false)
  })

  it("a passkey no anchor names stays on /enter and offers no way to create an account", async () => {
    h.enterWithPasskey.mockResolvedValueOnce({ entered: false, reason: "unknown" })
    await render()
    expect(container.textContent).toContain("No wallet was found")
    expect(refused()?.dataset.reason).toBe("NoWalletForPasskeyError")
    expect(container.textContent).not.toMatch(/create/i)
    expect(navigatedToClaim()).toBe(false)
  })

  it("a signup only the campaign vouches for says the deposit is missing, not the passkey", async () => {
    h.enterWithPasskey.mockResolvedValueOnce({
      entered: false,
      reason: "unclaimed",
      anchor: "campaign",
      account: { getAddress: () => ({ toString: () => "0xacc" }) },
      bootstrap: {},
    })
    await render()
    expect(refused()?.dataset.reason).toBe("UnpaidRegistrationError")
    expect(container.textContent).toContain("no deposit has landed")
    expect(container.textContent).not.toContain("No wallet was found")
    // The wallet is not opened and nothing navigates on its own: the exit is the way on.
    expect(h.saveWalletIdentity).not.toHaveBeenCalled()
    expect(navigatedToClaim()).toBe(false)

    await act(async () => byTestId("enter-cancel")!.click())
    await flush()
    expect(navigatedToClaim()).toBe(true)
  })

  it("an anchor that could not answer is reported and still keeps the user off /claim", async () => {
    h.enterWithPasskey.mockRejectedValueOnce(new Error("rpc down"))
    await render()
    expect(h.showReportableError).toHaveBeenCalledTimes(1)
    expect(refused()?.dataset.reason).toBe("error")
    expect(container.textContent).toContain("Try again")
    expect(navigatedToClaim()).toBe(false)
  })

  it("on a laptop the phone steps hold the prompt until Continue", async () => {
    gatedEntry({ entered: false, reason: "unknown" })
    await render()
    expect(byTestId("phone-steps")).not.toBeNull()
    expect(container.textContent).toContain("Get the passkey you signed up with")
    expect(refused()).toBeNull()

    await act(async () => byTestId("phone-steps-continue")!.click())
    await flush()
    expect(byTestId("phone-steps")).toBeNull()
    expect(refused()?.dataset.reason).toBe("NoWalletForPasskeyError")
    expect(navigatedToClaim()).toBe(false)
  })

  it("Cancel at the phone steps returns to /claim with nothing reported", async () => {
    gatedEntry({ entered: false, reason: "unknown" })
    await render()
    await act(async () => byTestId("phone-steps-cancel")!.click())
    await flush()
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(h.fireEvent).not.toHaveBeenCalledWith("action_failed", expect.anything())
    expect(refused()).toBeNull()
    expect(navigatedToClaim()).toBe(true)
  })

  it("leaving the screen at the phone steps navigates nowhere", async () => {
    gatedEntry({ entered: false, reason: "unknown" })
    await render()
    expect(byTestId("phone-steps")).not.toBeNull()
    await act(async () => root.unmount())
    root = createRoot(container)
    await flush()
    expect(h.navigate).not.toHaveBeenCalled()
    expect(h.showReportableError).not.toHaveBeenCalled()
  })

  it("?choose=1 asks the browser to list every passkey", async () => {
    h.enterWithPasskey.mockRejectedValueOnce(new DOMException("closed", "NotAllowedError"))
    await render("/enter?choose=1")
    expect(h.enterWithPasskey).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      undefined,
      expect.objectContaining({ discover: true }),
    )
  })

  it("a dismissed prompt returns to /claim with nothing reported", async () => {
    h.enterWithPasskey.mockRejectedValueOnce(new DOMException("closed", "NotAllowedError"))
    await render()
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(refused()).toBeNull()
    expect(navigatedToClaim()).toBe(true)
  })
})
