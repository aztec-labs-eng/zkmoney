/**
 * "Forget this browser" wipes every account namespace, the session, the passkey breadcrumbs and
 * the claim stash, keeps the per-device keys, and reloads onto /claim.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ rpId: "localhost" }),
}))

const { forgetThisBrowser } = await import("../src/features/identity/forgetThisBrowser")
const { loadWalletIdentity, saveWalletIdentity } = await import(
  "../src/features/identity/walletIdentity"
)
const {
  getActiveCredentialId,
  getActiveStorageId,
  readCachedMsk,
  setActiveCredentialId,
  setActiveStorageId,
  writeCachedMsk,
} = await import("../src/platform/storage/activeStorage")
const { hasRecordFor } = await import("../src/platform/auth/WebPasskeyIdentityMap")
const { peekClaimStash, stashClaimLink } = await import("../src/features/paylink/claimStash")
const { CONNECT_STASH_KEY } = await import("../src/features/contacts/connectReceive")
const { WebPasskeyIdentityMap } = await import("../src/platform/auth/WebPasskeyIdentityMap")

describe("forgetThisBrowser", () => {
  const assign = vi.fn()
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    assign.mockClear()
    Object.defineProperty(window, "location", { value: { assign }, writable: true })
  })

  it("wipes every account on this browser and reloads onto /claim", async () => {
    saveWalletIdentity({ handle: "@alice", address: "0xa", claimedAt: 1 })
    setActiveStorageId("aaa")
    setActiveCredentialId("cred-a")
    writeCachedMsk({ v: 1, storageId: "aaa", credentialId: "cred-a", msk: `0x${"11".repeat(32)}` })
    localStorage.setItem("obsidion.aaa.obsidion_contacts", "a")
    localStorage.setItem("obsidion.bbb.obsidion_contacts", "b")
    localStorage.setItem(
      "obsidion.obsidion_web_passkey_identity_map",
      JSON.stringify({
        version: 1,
        entries: { "cred-a": { credentialId: "cred-a", rpId: "localhost", l2Address: "0xa" } },
      }),
    )
    localStorage.setItem("webwallet.registration.terms", "{}")
    localStorage.setItem("webwallet.admission", "{}")
    localStorage.setItem("webwallet.hide-balances", "true")
    localStorage.setItem("webwallet.passkeyEnv", "{}")
    localStorage.setItem("obsidion.obsidion_network", "testnet")
    localStorage.setItem("obsidion.obsidion_config:analytics.consent", "granted")
    localStorage.setItem("zkm_bid", "b1")
    stashClaimLink("link")
    sessionStorage.setItem(CONNECT_STASH_KEY, "{}")

    await forgetThisBrowser()

    expect(loadWalletIdentity()).toBeNull()
    expect(getActiveStorageId()).toBeNull()
    expect(getActiveCredentialId()).toBeNull()
    expect(readCachedMsk()).toBeNull()
    expect(localStorage.getItem("obsidion.aaa.obsidion_contacts")).toBeNull()
    expect(localStorage.getItem("obsidion.bbb.obsidion_contacts")).toBeNull()
    expect(hasRecordFor("localhost", "cred-a")).toBe(false)
    expect(peekClaimStash()).toBeNull()
    expect(sessionStorage.getItem(CONNECT_STASH_KEY)).toBeNull()
    expect(localStorage.getItem("webwallet.registration.terms")).toBeNull()
    expect(localStorage.getItem("webwallet.admission")).toBeNull()
    expect(localStorage.getItem("webwallet.hide-balances")).toBeNull()
    // Per-device keys survive: they were written before any account existed.
    expect(Object.keys(localStorage).sort()).toEqual([
      "obsidion.obsidion_config:analytics.consent",
      "obsidion.obsidion_network",
      "webwallet.passkeyEnv",
      "zkm_bid",
    ])
    expect(assign).toHaveBeenCalledWith("/claim")
  })

  it("with no active account still wipes every namespace and reloads", async () => {
    localStorage.setItem("obsidion.aaa.obsidion_contacts", "a")
    localStorage.setItem("obsidion.bbb.obsidion_contacts", "b")
    await forgetThisBrowser()
    expect(Object.keys(localStorage)).toEqual([])
    expect(assign).toHaveBeenCalledWith("/claim")
  })

  it("still reloads when the breadcrumb wipe fails", async () => {
    setActiveStorageId("aaa")
    localStorage.setItem("obsidion.aaa.obsidion_contacts", "a")
    const clear = vi
      .spyOn(WebPasskeyIdentityMap.prototype, "clear")
      .mockRejectedValueOnce(new Error("blocked"))
    await expect(forgetThisBrowser()).rejects.toThrow("blocked")
    expect(localStorage.getItem("obsidion.aaa.obsidion_contacts")).toBeNull()
    expect(getActiveStorageId()).toBeNull()
    expect(assign).toHaveBeenCalledWith("/claim")
    clear.mockRestore()
  })
})
