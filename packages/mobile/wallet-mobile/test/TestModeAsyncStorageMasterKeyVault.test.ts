/**
 * Unit tests for `TestModeAsyncStorageMasterKeyVault`. AsyncStorage is
 * mocked at module scope so the vault's hex-in/hex-out contract can be
 * exercised without a native bridge — the load-bearing assertions are
 * (a) round-trip identity, (b) `null → undefined` translation on empty,
 * and (c) backing-store rejection propagation (R4 partial-state
 * detection depends on it).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const getItemMock: ReturnType<typeof vi.fn> = vi.fn()
const setItemMock: ReturnType<typeof vi.fn> = vi.fn()

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: (key: string) => getItemMock(key),
    setItem: (key: string, value: string) => setItemMock(key, value),
  },
}))

import { TestModeAsyncStorageMasterKeyVault } from "../src/platform/passkey/TestModeAsyncStorageMasterKeyVault"

const STORAGE_KEY = "test_msk_hex"

describe("TestModeAsyncStorageMasterKeyVault", () => {
  beforeEach(() => {
    getItemMock.mockReset()
    setItemMock.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("load()", () => {
    it("returns the hex string verbatim when AsyncStorage has a value", async () => {
      getItemMock.mockResolvedValue("0xdeadbeef")
      const vault = new TestModeAsyncStorageMasterKeyVault()
      expect(await vault.load()).toBe("0xdeadbeef")
      expect(getItemMock).toHaveBeenCalledWith(STORAGE_KEY)
    })

    it("returns undefined (NOT null) when the key is unset", async () => {
      // The MasterKeyVault contract is `string | undefined`, not
      // `string | null`. `TestAlphaAuthService.getSecretKey` does a
      // truthiness check, so `null` would technically work — but the
      // partial-state detection in U5 reads vault.load() and contrasts
      // it with K256, so the type contract has to hold.
      getItemMock.mockResolvedValue(null)
      const vault = new TestModeAsyncStorageMasterKeyVault()
      const result = await vault.load()
      expect(result).toBeUndefined()
      expect(result).not.toBeNull()
    })

    it("propagates AsyncStorage rejections instead of swallowing them as undefined", async () => {
      // R4 partial-state detection depends on this: a backing-store
      // failure must NOT look like "no MSK" to the caller.
      const failure = new Error("AsyncStorage backing-store unavailable")
      getItemMock.mockRejectedValue(failure)
      const vault = new TestModeAsyncStorageMasterKeyVault()
      await expect(vault.load()).rejects.toThrow(
        "AsyncStorage backing-store unavailable",
      )
    })
  })

  describe("store()", () => {
    it("forwards the hex string verbatim to AsyncStorage.setItem", async () => {
      setItemMock.mockResolvedValue(undefined)
      const vault = new TestModeAsyncStorageMasterKeyVault()
      await vault.store("0xabcdef0123456789")
      expect(setItemMock).toHaveBeenCalledWith(STORAGE_KEY, "0xabcdef0123456789")
      expect(setItemMock).toHaveBeenCalledTimes(1)
    })

    it("propagates AsyncStorage.setItem rejections", async () => {
      setItemMock.mockRejectedValue(new Error("disk full"))
      const vault = new TestModeAsyncStorageMasterKeyVault()
      await expect(vault.store("0xff")).rejects.toThrow("disk full")
    })
  })

  describe("exists()", () => {
    it("returns true when AsyncStorage has any non-null value", async () => {
      getItemMock.mockResolvedValue("0xff")
      const vault = new TestModeAsyncStorageMasterKeyVault()
      expect(await vault.exists()).toBe(true)
    })

    it("returns false when AsyncStorage has no value", async () => {
      getItemMock.mockResolvedValue(null)
      const vault = new TestModeAsyncStorageMasterKeyVault()
      expect(await vault.exists()).toBe(false)
    })
  })

  describe("round-trip", () => {
    it("store(hex) followed by load() returns the same hex byte-for-byte", async () => {
      // Simulate AsyncStorage's actual behavior: setItem persists, getItem
      // returns the persisted value.
      let stored: string | null = null
      setItemMock.mockImplementation(async (_key: string, value: string) => {
        stored = value
      })
      getItemMock.mockImplementation(async () => stored)

      const vault = new TestModeAsyncStorageMasterKeyVault()
      const hex = "0x" + "ab".repeat(32) // 32 bytes / 64 hex chars
      await vault.store(hex)
      expect(await vault.load()).toBe(hex)
      expect(await vault.exists()).toBe(true)
    })
  })
})
