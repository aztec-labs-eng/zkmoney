/**
 * The unlock gate under the phone policy: no ceremony starts before the wallet exists (it is what
 * verifies the recovered key); on a laptop the phone steps hold the ceremony until Continue; a
 * refusal renders in place with its exits; a browser without a record for the active passkey, or
 * an unlock with no session, goes to /enter.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
vi.setConfig({ testTimeout: 30_000 })

/** A wallet whose derivation depends on `this`, like the real one. */
class FakeWallet {
  readonly tag = "wallet"
  async deriveAccountAddress(msk: { toString(): string }) {
    return { toString: () => `${this.tag}:${msk.toString()}` }
  }
}

type Derive = (msk: { toString(): string }) => Promise<string>

const h = vi.hoisted(() => ({
  unlock: vi.fn(async (_derive: (msk: { toString(): string }) => Promise<string>) => {}),
  probePhoneReach: vi.fn(async () => "unknown"),
  clear: vi.fn(),
  retryUnlock: vi.fn(async () => {}),
  wallet: undefined as unknown,
  assign: vi.fn(),
}))

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({
    obsidionAccount: undefined,
    accountExists: true,
    unlockError: "locked",
    retryUnlock: h.retryUnlock,
  }),
  useAztecContext: () => ({ obsidionWallet: h.wallet }),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => {
  const auth = () => ({
    unlock: h.unlock,
    probePhoneReach: h.probePhoneReach,
    clear: h.clear,
    lockOut: h.clear,
  })
  return { getAuthService: auth, peekAuthService: auth }
})
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ rpId: "localhost" }),
}))
vi.mock("../src/dev/demoFlag", () => ({ isDemoMode: () => false }))
vi.mock("../src/ui/PxeBoot", () => ({ BootSplash: () => <div>boot splash</div> }))
vi.mock("../src/ui/ForgetBrowserModal", () => ({
  ForgetBrowserModal: () => <div data-testid="forget-browser-modal">forget modal</div>,
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/lib/analytics", () => ({ fireEvent: vi.fn(), failureCode: () => "err" }))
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

async function render() {
  const { UnlockGate } = await import("../src/features/identity/UnlockGate")
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route
            path="/"
            element={
              <UnlockGate>
                <span>wallet surface</span>
              </UnlockGate>
            }
          />
          <Route path="/enter" element={<div>enter route</div>} />
        </Routes>
      </MemoryRouter>,
    )
  })
  await flush()
}

/** This browser's record for the active passkey, the way a commit leaves it, and the tab bound to it. */
async function seedRecord(credentialId = "cred") {
  const { bindSessionFromPointers, setActiveCredentialId, setActiveStorageId } = await import(
    "../src/platform/storage/activeStorage"
  )
  setActiveStorageId("aaa")
  setActiveCredentialId(credentialId)
  bindSessionFromPointers()
  localStorage.setItem(
    "obsidion.obsidion_web_passkey_identity_map",
    JSON.stringify({
      version: 1,
      entries: { cred: { credentialId: "cred", rpId: "localhost", l2Address: "0xabc" } },
    }),
  )
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const unlockButton = () =>
  [...container.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Unlock with passkey"),
  )!
const clickUnlock = async () => {
  await act(async () => unlockButton().click())
  await flush()
}
const clickContinue = async () => {
  await act(async () => byTestId("phone-steps-continue")!.click())
  await flush()
}

beforeEach(async () => {
  vi.resetModules()
  localStorage.clear()
  h.unlock.mockReset()
  h.probePhoneReach.mockReset().mockResolvedValue("unknown")
  h.clear.mockClear()
  h.retryUnlock.mockClear()
  h.assign.mockClear()
  h.wallet = undefined
  Object.defineProperty(window, "location", { value: { assign: h.assign }, writable: true })
  await seedRecord()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("UnlockGate under the phone policy", () => {
  it("shows the splash and starts no ceremony until the wallet exists", async () => {
    await render()
    expect(container.textContent).toContain("boot splash")
    expect(container.textContent).not.toContain("Unlock with passkey")
    expect(h.unlock).not.toHaveBeenCalled()
  })

  it("on a laptop the phone steps hold the ceremony until Continue, then unlocks through a closure over the wallet", async () => {
    h.wallet = new FakeWallet()
    await render()
    expect(container.textContent).toContain("Unlock with the phone that holds your passkey")
    await clickUnlock()
    expect(byTestId("phone-steps")).not.toBeNull()
    expect(h.probePhoneReach).toHaveBeenCalledTimes(1)
    expect(h.unlock).not.toHaveBeenCalled()

    await clickContinue()
    expect(h.unlock).toHaveBeenCalledTimes(1)
    const derive: Derive = h.unlock.mock.calls[0]![0]
    // Called detached from the wallet, the way `selectRecoveredMsk` calls it.
    await expect(derive({ toString: () => "msk" })).resolves.toBe("wallet:msk")
    expect(h.retryUnlock).toHaveBeenCalledTimes(1)
  })

  it("Cancel on the phone steps returns to the welcome screen with nothing started", async () => {
    h.wallet = new FakeWallet()
    await render()
    await clickUnlock()
    await act(async () => byTestId("phone-steps-cancel")!.click())
    await flush()
    expect(byTestId("phone-steps")).toBeNull()
    expect(container.textContent).toContain("Welcome back")
    expect(h.unlock).not.toHaveBeenCalled()
  })

  it("a browser that cannot reach a phone refuses before any QR", async () => {
    h.wallet = new FakeWallet()
    h.probePhoneReach.mockResolvedValue("no-hybrid")
    await render()
    await clickUnlock()
    expect(byTestId("unlock-refused")?.dataset.reason).toBe("PhoneUnreachableError")
    expect(container.textContent).toContain("can't reach your phone")
    expect(h.unlock).not.toHaveBeenCalled()
  })

  it("a policy refusal renders in place with a retry and the two exits", async () => {
    const { PhoneRequiredError } = await import("../src/platform/auth/passkeyErrors")
    h.wallet = new FakeWallet()
    h.unlock.mockRejectedValueOnce(new PhoneRequiredError())
    await render()
    await clickUnlock()
    await clickContinue()
    expect(byTestId("unlock-refused")?.dataset.reason).toBe("PhoneRequiredError")
    expect(byTestId("unlock-retry")).not.toBeNull()
    expect(h.retryUnlock).not.toHaveBeenCalled()

    // "Use a different passkey" signs out and reloads into the chooser.
    await act(async () => byTestId("unlock-choose-passkey")!.click())
    const { getActiveCredentialId } = await import("../src/platform/storage/activeStorage")
    expect(h.clear).toHaveBeenCalledTimes(1)
    expect(getActiveCredentialId()).toBeNull()
    expect(h.assign).toHaveBeenCalledWith("/enter?choose=1")
  })

  it("Forget this browser opens the confirmation from the refusal", async () => {
    const { DeviceBoundPasskeyError } = await import("../src/platform/auth/passkeyErrors")
    h.wallet = new FakeWallet()
    h.unlock.mockRejectedValueOnce(new DeviceBoundPasskeyError())
    await render()
    await clickUnlock()
    await clickContinue()
    await act(async () => byTestId("unlock-forget-browser")!.click())
    expect(byTestId("forget-browser-modal")).not.toBeNull()
  })

  it("no record for the active passkey goes straight to /enter", async () => {
    localStorage.removeItem("obsidion.obsidion_web_passkey_identity_map")
    h.wallet = new FakeWallet()
    await render()
    expect(container.textContent).toContain("enter route")
    expect(h.unlock).not.toHaveBeenCalled()
  })

  it("a chooser exit whose sign-out the store refuses stays put and reports", async () => {
    const { PhoneRequiredError } = await import("../src/platform/auth/passkeyErrors")
    const { showReportableError } = await import("../src/errors/errorModal")
    h.wallet = new FakeWallet()
    h.unlock.mockRejectedValueOnce(new PhoneRequiredError())
    await render()
    await clickUnlock()
    await clickContinue()
    const blocked = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("blocked")
    })
    try {
      await act(async () => byTestId("unlock-choose-passkey")!.click())
      await flush()
    } finally {
      blocked.mockRestore()
    }
    expect(h.assign).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain("enter route")
    expect(showReportableError).toHaveBeenCalled()
  })

  it("reads this tab's bound passkey, not a pointer another tab has since moved", async () => {
    const { setActiveCredentialId } = await import("../src/platform/storage/activeStorage")
    setActiveCredentialId("someone-else")
    h.wallet = new FakeWallet()
    await render()
    expect(container.textContent).not.toContain("enter route")
    expect(unlockButton()).toBeDefined()
  })

  it("a session that changed while the prompt was open ends the click quietly", async () => {
    const { SessionChangedError } = await import("../src/platform/auth/passkeyErrors")
    h.wallet = new FakeWallet()
    h.unlock.mockRejectedValueOnce(new SessionChangedError())
    await render()
    await clickUnlock()
    await clickContinue()
    expect(container.textContent).not.toContain("enter route")
    expect(byTestId("unlock-refused")).toBeNull()
    expect(h.retryUnlock).not.toHaveBeenCalled()
    expect(unlockButton()).toBeDefined()
  })

  it("an unlock that finds no passkey session goes to /enter", async () => {
    const { NoPasskeySessionError } = await import("../src/platform/auth/passkeyErrors")
    h.wallet = new FakeWallet()
    h.unlock.mockRejectedValueOnce(new NoPasskeySessionError())
    await render()
    await clickUnlock()
    await clickContinue()
    expect(container.textContent).toContain("enter route")
  })

  it("on a phone the ceremony starts at once", async () => {
    const ua = Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent")!
    Object.defineProperty(navigator, "userAgent", {
      value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X)",
      configurable: true,
    })
    try {
      h.wallet = new FakeWallet()
      await render()
      await clickUnlock()
      expect(byTestId("phone-steps")).toBeNull()
      expect(h.probePhoneReach).not.toHaveBeenCalled()
      expect(h.unlock).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(navigator, "userAgent", ua)
    }
  })
})
