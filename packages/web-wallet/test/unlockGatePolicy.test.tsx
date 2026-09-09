/**
 * The unlock gate's two guarantees under the phone policy: no ceremony starts before the wallet
 * exists (it is what verifies the recovered key), and the derivation handed to `unlock` is a
 * closure over the wallet, so a method that reads `this` still works.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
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
  retryUnlock: vi.fn(async () => {}),
  wallet: undefined as unknown,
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
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ unlock: h.unlock }),
}))
vi.mock("../src/dev/demoFlag", () => ({ isDemoMode: () => false }))
vi.mock("../src/ui/PxeBoot", () => ({ BootSplash: () => <div>boot splash</div> }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/lib/analytics", () => ({ fireEvent: vi.fn(), failureCode: () => "err" }))
vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
}))

let container: HTMLDivElement
let root: Root

async function render() {
  const { UnlockGate } = await import("../src/features/identity/UnlockGate")
  await act(async () => {
    root.render(
      <MemoryRouter>
        <UnlockGate>
          <span>wallet surface</span>
        </UnlockGate>
      </MemoryRouter>,
    )
  })
}

beforeEach(() => {
  vi.resetModules()
  h.unlock.mockClear()
  h.wallet = undefined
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

  it("unlocks through a closure over the wallet's own derivation", async () => {
    h.wallet = new FakeWallet()
    await render()
    const button = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Unlock with passkey"),
    )!
    await act(async () => button.click())
    expect(h.unlock).toHaveBeenCalledTimes(1)
    const derive: Derive = h.unlock.mock.calls[0]![0]
    // Called detached from the wallet, the way `selectRecoveredMsk` calls it.
    await expect(derive({ toString: () => "msk" })).resolves.toBe("wallet:msk")
    expect(h.retryUnlock).toHaveBeenCalledTimes(1)
  })
})
