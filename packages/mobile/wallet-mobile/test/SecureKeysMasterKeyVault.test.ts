/**
 * Unit tests for `SecureKeysMasterKeyVault`. The wrapper is one-line-per
 * method except for `load()`, which has the only behavior worth testing:
 * convert the specific "Master secret key not found" error into
 * `undefined`, rethrow everything else.
 *
 * SecureKeys is mocked at module scope because the JSI bridge isn't
 * available outside React Native.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const loadMasterSecretMock: ReturnType<typeof vi.fn> = vi.fn()
const storeMasterSecretMock: ReturnType<typeof vi.fn> = vi.fn()
const masterSecretExistsMock: ReturnType<typeof vi.fn> = vi.fn()

vi.mock("@obsidion/react-native-keys", () => ({
  SecureKeys: {
    loadMasterSecret: () => loadMasterSecretMock(),
    storeMasterSecret: (hex: string) => storeMasterSecretMock(hex),
    masterSecretExists: () => masterSecretExistsMock(),
  },
}))

import { SecureKeysMasterKeyVault } from "../src/platform/passkey/SecureKeysMasterKeyVault"

describe("SecureKeysMasterKeyVault", () => {
  beforeEach(() => {
    loadMasterSecretMock.mockReset()
    storeMasterSecretMock.mockReset()
    masterSecretExistsMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("load()", () => {
    it("returns the hex string when SecureKeys.loadMasterSecret resolves", async () => {
      loadMasterSecretMock.mockResolvedValue("0xabc")
      const vault = new SecureKeysMasterKeyVault()
      expect(await vault.load()).toBe("0xabc")
      expect(loadMasterSecretMock).toHaveBeenCalledTimes(1)
    })

    it("returns undefined when SecureKeys throws 'Master secret key not found'", async () => {
      loadMasterSecretMock.mockRejectedValue(new Error("Master secret key not found"))
      const vault = new SecureKeysMasterKeyVault()
      expect(await vault.load()).toBeUndefined()
    })

    it("rethrows when SecureKeys throws any other Error (Keychain failure)", async () => {
      const failure = new Error("Keychain operation failed: -25291")
      loadMasterSecretMock.mockRejectedValue(failure)
      const vault = new SecureKeysMasterKeyVault()
      await expect(vault.load()).rejects.toThrow("Keychain operation failed: -25291")
    })

    it("rethrows when SecureKeys throws the iOS-only Error", async () => {
      // Production code throws this from non-iOS platforms before the JSI call.
      loadMasterSecretMock.mockRejectedValue(new Error("SecureKeys is only available on iOS"))
      const vault = new SecureKeysMasterKeyVault()
      await expect(vault.load()).rejects.toThrow("SecureKeys is only available on iOS")
    })

    it("F4: rethrows when an Error message merely CONTAINS 'Master secret key not found' as a substring", async () => {
      // Pin the exact-match guard. A substring match would silently swallow
      // wrapped errors that happen to mention the not-found string.
      loadMasterSecretMock.mockRejectedValue(
        new Error("wrapped: Master secret key not found (downstream)"),
      )
      const vault = new SecureKeysMasterKeyVault()
      await expect(vault.load()).rejects.toThrow(
        "wrapped: Master secret key not found (downstream)",
      )
    })

    it("F4: rethrows when a non-Error value (string) is thrown, even if its content matches the not-found message", async () => {
      // Pin the instanceof Error guard. A bare string with the magic
      // message must propagate, not be silently converted to undefined.
      loadMasterSecretMock.mockImplementation(() => {
        return Promise.reject("Master secret key not found")
      })
      const vault = new SecureKeysMasterKeyVault()
      await expect(vault.load()).rejects.toBe("Master secret key not found")
    })
  })

  describe("store() / exists()", () => {
    it("store() forwards the hex string verbatim to SecureKeys.storeMasterSecret", async () => {
      storeMasterSecretMock.mockResolvedValue(undefined)
      const vault = new SecureKeysMasterKeyVault()
      await vault.store("0xdeadbeef")
      expect(storeMasterSecretMock).toHaveBeenCalledWith("0xdeadbeef")
      expect(storeMasterSecretMock).toHaveBeenCalledTimes(1)
    })

    it("exists() returns the boolean from SecureKeys.masterSecretExists", async () => {
      masterSecretExistsMock.mockResolvedValue(true)
      const vault = new SecureKeysMasterKeyVault()
      expect(await vault.exists()).toBe(true)

      masterSecretExistsMock.mockResolvedValue(false)
      expect(await vault.exists()).toBe(false)
    })
  })
})
