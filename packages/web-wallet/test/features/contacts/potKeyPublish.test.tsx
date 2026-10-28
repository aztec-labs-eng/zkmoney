/** The pot key goes out on the first tap of a session and never without one: a signed POST, once per
 *  service, chain and key. A locked wallet waits for a later tap; a failure waits for the next session. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { walletStorage } from "../../../src/platform/storage/walletStorage"

const KEY = `0x${"ab".repeat(64)}`
const RECORD = {
  bootstrap: "0xb",
  chainId: 31337,
  pubkey: KEY,
  signature: "0xs",
  keySignature: "0xk",
}

const s = vi.hoisted(() => ({ msk: undefined as object | undefined }))
const publishPotKey = vi.hoisted(() => vi.fn(async (_record: unknown) => {}))

vi.mock("../../../src/config/env", () => ({
  getConfig: () => ({
    splitLinksEnabled: true,
    accountServiceUrl: "https://acct.test",
    l1ChainId: 31337,
  }),
}))
vi.mock("../../../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => s.msk }),
}))
vi.mock("@obsidion/front-core", () => ({
  AccountServiceClient: class {
    publishPotKey = publishPotKey
  },
  deriveBootstrapKey: () => ({ address: "0xB" }),
  signPotKeyRecord: async () => RECORD,
}))
vi.mock("@obsidion/sdk", () => ({
  derivePotSigningPubkey: async () => ({}),
  encodePotPubkey: () => KEY,
}))
vi.mock("../../../src/features/onboarding/recoveryProbes", () => ({
  bootstrapKeyProvider: () => ({ subject: "0xb", signClientDataHash: async () => "0x" }),
}))

const { PotKeyPublishMount, POT_KEY_PUBLISHED_KEY } = await import(
  "../../../src/features/contacts/PotKeyPublishMount"
)
const { accountLocalStorage } = await import("../../../src/platform/storage/accountLocalStorage")

describe("PotKeyPublishMount", () => {
  let container: HTMLDivElement
  let root: Root

  const tap = async () => {
    await act(async () => {
      window.dispatchEvent(new Event("pointerdown"))
    })
  }

  beforeEach(async () => {
    for (const key of walletStorage.keys()) walletStorage.removeItem(key)
    s.msk = {}
    publishPotKey.mockReset()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  const mount = async () => {
    await act(async () => root.render(<PotKeyPublishMount />))
  }

  it("sends nothing before a tap", async () => {
    await mount()
    await act(async () => {})
    expect(publishPotKey).not.toHaveBeenCalled()
  })

  it("publishes once, on the first tap", async () => {
    await mount()
    await tap()
    expect(publishPotKey).toHaveBeenCalledOnce()
    expect(publishPotKey).toHaveBeenCalledWith(RECORD)
    expect(accountLocalStorage.getItem(POT_KEY_PUBLISHED_KEY)).toBe(
      `https://acct.test|31337|${KEY}`,
    )
    await tap()
    expect(publishPotKey).toHaveBeenCalledOnce()
  })

  it("waits out a locked wallet for the next tap", async () => {
    s.msk = undefined
    await mount()
    await tap()
    expect(publishPotKey).not.toHaveBeenCalled()
    s.msk = {}
    await tap()
    expect(publishPotKey).toHaveBeenCalledOnce()
  })

  it("skips a key already published to this service and chain", async () => {
    accountLocalStorage.setItem(POT_KEY_PUBLISHED_KEY, `https://acct.test|31337|${KEY}`)
    await mount()
    await tap()
    expect(publishPotKey).not.toHaveBeenCalled()
  })

  it("publishes again for a different service", async () => {
    accountLocalStorage.setItem(POT_KEY_PUBLISHED_KEY, `https://other.test|31337|${KEY}`)
    await mount()
    await tap()
    expect(publishPotKey).toHaveBeenCalledOnce()
  })

  it("leaves a failure for the next session", async () => {
    publishPotKey.mockRejectedValueOnce(new Error("503"))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await mount()
    await tap()
    await tap()
    expect(publishPotKey).toHaveBeenCalledOnce()
    expect(accountLocalStorage.getItem(POT_KEY_PUBLISHED_KEY)).toBeNull()
    warn.mockRestore()
  })
})
