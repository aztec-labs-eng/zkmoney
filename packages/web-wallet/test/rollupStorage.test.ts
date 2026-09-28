import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import {
  __resetActiveRollupForTests,
  adoptLegacyKeys,
  DEMO_ROLLUP,
  DEVICE_KEYS,
  deviceStorage,
  MIGRATION_LOCK,
  PRE_PARTITION_ROLLUP,
  rollupKey,
  rollupStorage,
  setActiveRollup,
} from "../src/platform/storage/rollupStorage"
import { closeWalletStore, walletStorage } from "../src/platform/storage/walletStorage"
import { sandboxProfile } from "./fixtures/sandboxProfile"
import { demoBootInput } from "../src/dev/demoProfile"

const FIXTURE_VERSION = sandboxProfile().shared.rollupVersion
const TESTNET_VERSION = PRE_PARTITION_ROLLUP[Network.TESTNET]!

const seedLegacy = () => {
  localStorage.setItem("webwallet.identity", "id")
  localStorage.setItem("webwallet.storageId", "sid")
  localStorage.setItem("webwallet.credentialId", "cred")
  localStorage.setItem("webwallet.msk", "secret")
  localStorage.setItem("obsidion.aaa.obsidion_contacts", "contacts")
  localStorage.setItem("obsidion.obsidion_web_passkey_identity_map", "map")
  localStorage.setItem("obsidion-google-callback:abc", "relay")
}

const bootInput = () => ({
  env: {
    VITE_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
    VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
  },
  fetchImpl: (async () =>
    new Response(JSON.stringify(sandboxProfile()), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch,
})

describe("rollupStorage", () => {
  beforeEach(() => {
    localStorage.clear()
    setActiveRollup("7")
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    setActiveRollup(FIXTURE_VERSION)
  })

  it("prefixes every key with the active rollup", () => {
    rollupStorage.setItem("webwallet.identity", "v")
    expect(localStorage.getItem("rollup.7.webwallet.identity")).toBe("v")
    expect(rollupStorage.getItem("webwallet.identity")).toBe("v")
    expect(rollupStorage.keys()).toEqual(["webwallet.identity"])
    rollupStorage.removeItem("webwallet.identity")
    expect(rollupStorage.getItem("webwallet.identity")).toBeNull()
  })

  it("lists only the active partition's keys", () => {
    rollupStorage.setItem("a", "1")
    localStorage.setItem("rollup.8.b", "2")
    localStorage.setItem("c", "3")
    expect(rollupStorage.keys()).toEqual(["a"])
  })

  it("switches every call to a new partition and leaves the old one alone", () => {
    rollupStorage.setItem("k", "seven")
    setActiveRollup("8")
    expect(rollupStorage.getItem("k")).toBeNull()
    rollupStorage.setItem("k", "eight")
    expect(localStorage.getItem("rollup.7.k")).toBe("seven")
    expect(localStorage.getItem("rollup.8.k")).toBe("eight")
  })

  it("throws before the rollup is set, but not for device keys", () => {
    __resetActiveRollupForTests()
    expect(() => rollupKey("x")).toThrow(/before resolveBootConfig/)
    expect(() => rollupStorage.getItem("x")).toThrow(/before resolveBootConfig/)
    expect(() => rollupStorage.setItem("x", "1")).toThrow(/before resolveBootConfig/)
    expect(() => rollupStorage.keys()).toThrow(/before resolveBootConfig/)
    expect(() => deviceStorage.setItem("zkm_bid", "d")).not.toThrow()
    expect(localStorage.getItem("zkm_bid")).toBe("d")
  })

  it("keeps one partition across module instances", async () => {
    vi.resetModules()
    const fresh = await import("../src/platform/storage/rollupStorage")
    expect(fresh.rollupKey("x")).toBe("rollup.7.x")
  })

  it("returns null and no-ops without localStorage", () => {
    vi.stubGlobal("localStorage", undefined)
    expect(rollupStorage.getItem("x")).toBeNull()
    expect(() => rollupStorage.setItem("x", "1")).not.toThrow()
    expect(() => rollupStorage.removeItem("x")).not.toThrow()
    expect(rollupStorage.keys()).toEqual([])
    expect(() => adoptLegacyKeys(Network.SANDBOX)).not.toThrow()
    expect(() => rollupStorage.removeFromEveryPartition(["webwallet.msk"])).not.toThrow()
  })

  describe("vitest setup", () => {
    it("seeds the sandbox fixture's partition, so a later profile boot reads what a suite wrote", async () => {
      setActiveRollup(FIXTURE_VERSION)
      rollupStorage.setItem("webwallet.identity", "before-boot")
      const { env, storage } = await bootModules()
      await env.resolveBootConfig(bootInput())
      expect(storage.rollupStorage.getItem("webwallet.identity")).toBe("before-boot")
    })
  })

  describe("deviceStorage", () => {
    it("writes device keys unprefixed whatever the rollup", () => {
      deviceStorage.setItem("zkm_bid", "device")
      expect(localStorage.getItem("zkm_bid")).toBe("device")
      setActiveRollup("8")
      expect(deviceStorage.getItem("zkm_bid")).toBe("device")
    })

    it("refuses a key that is not a device key", () => {
      expect(() => deviceStorage.getItem("webwallet.identity")).toThrow(/not a device key/)
      expect(() => deviceStorage.setItem("webwallet.identity", "x")).toThrow(/not a device key/)
    })
  })

  describe("removeFromEveryPartition", () => {
    it("clears the named keys from every partition, the active one included, and the top level", () => {
      localStorage.setItem("rollup.7.webwallet.msk", "mine")
      localStorage.setItem("rollup.8.webwallet.msk", "theirs")
      localStorage.setItem("rollup.8.webwallet.storageId", "sid")
      localStorage.setItem("rollup.8.webwallet.identity", "id")
      localStorage.setItem("webwallet.msk", "legacy")
      rollupStorage.removeFromEveryPartition(["webwallet.msk", "webwallet.storageId"])
      expect(localStorage.getItem("rollup.7.webwallet.msk")).toBeNull()
      expect(localStorage.getItem("rollup.8.webwallet.msk")).toBeNull()
      expect(localStorage.getItem("rollup.8.webwallet.storageId")).toBeNull()
      expect(localStorage.getItem("rollup.8.webwallet.identity")).toBe("id")
      expect(localStorage.getItem("webwallet.msk")).toBeNull()
    })

    it("touches nothing from the demo partition", () => {
      setActiveRollup(DEMO_ROLLUP)
      localStorage.setItem("rollup.8.webwallet.msk", "theirs")
      localStorage.setItem("webwallet.msk", "legacy")
      rollupStorage.removeFromEveryPartition(["webwallet.msk"])
      expect(localStorage.getItem("rollup.8.webwallet.msk")).toBe("theirs")
      expect(localStorage.getItem("webwallet.msk")).toBe("legacy")
    })
  })

  describe("adoptLegacyKeys", () => {
    it("moves the wallet families into the active partition on sandbox and drops the cached key", () => {
      seedLegacy()
      adoptLegacyKeys(Network.SANDBOX)
      for (const key of [
        "webwallet.identity",
        "webwallet.storageId",
        "webwallet.credentialId",
        "obsidion.aaa.obsidion_contacts",
        "obsidion.obsidion_web_passkey_identity_map",
        "obsidion-google-callback:abc",
      ]) {
        expect(localStorage.getItem(key)).toBeNull()
        expect(localStorage.getItem(`rollup.7.${key}`)).not.toBeNull()
      }
      expect(localStorage.getItem("webwallet.msk")).toBeNull()
      expect(Object.keys(localStorage).some((k) => k.endsWith("webwallet.msk"))).toBe(false)
    })

    it("targets the pre-partition rollup on testnet, which is the active one today", () => {
      setActiveRollup(TESTNET_VERSION)
      seedLegacy()
      adoptLegacyKeys(Network.TESTNET)
      expect(localStorage.getItem(`rollup.${TESTNET_VERSION}.webwallet.identity`)).toBe("id")
      expect(localStorage.getItem("webwallet.identity")).toBeNull()
    })

    it("leaves the active partition empty when the browser skipped a roll", () => {
      setActiveRollup("9")
      seedLegacy()
      adoptLegacyKeys(Network.TESTNET)
      expect(localStorage.getItem(`rollup.${TESTNET_VERSION}.webwallet.identity`)).toBe("id")
      expect(rollupStorage.keys()).toEqual([])
      expect(Object.keys(localStorage).every((k) => k.startsWith("rollup."))).toBe(true)
    })

    it("leaves device keys, foreign keys and other partitions alone", () => {
      for (const key of DEVICE_KEYS) localStorage.setItem(key, "keep")
      localStorage.setItem("rk-recent", "rainbow")
      localStorage.setItem("rollup.8.webwallet.identity", "other")
      adoptLegacyKeys(Network.SANDBOX)
      for (const key of DEVICE_KEYS) expect(localStorage.getItem(key)).toBe("keep")
      expect(localStorage.getItem("rk-recent")).toBe("rainbow")
      expect(localStorage.getItem("rollup.8.webwallet.identity")).toBe("other")
      expect(rollupStorage.keys()).toEqual([])
    })

    it("does not overwrite a key the partition already holds", () => {
      localStorage.setItem("rollup.7.webwallet.identity", "partitioned")
      localStorage.setItem("webwallet.identity", "legacy")
      adoptLegacyKeys(Network.SANDBOX)
      expect(localStorage.getItem("rollup.7.webwallet.identity")).toBe("partitioned")
      expect(localStorage.getItem("webwallet.identity")).toBeNull()
    })

    it("removes the legacy wagmi store and is a no-op the second time", () => {
      localStorage.setItem("wagmi.store", "{}")
      seedLegacy()
      adoptLegacyKeys(Network.SANDBOX)
      const after = Object.entries(localStorage)
      expect(localStorage.getItem("wagmi.store")).toBeNull()
      adoptLegacyKeys(Network.SANDBOX)
      expect(Object.entries(localStorage)).toEqual(after)
    })

    it("stops at a failed write, keeps the rest at the top level, and resumes on retry", () => {
      localStorage.setItem("webwallet.a", "1")
      localStorage.setItem("webwallet.b", "2")
      localStorage.setItem("webwallet.c", "3")
      const original = Storage.prototype.setItem
      const failing = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key: string, value: string) {
          if (key === "rollup.7.webwallet.b") throw new Error("QuotaExceededError")
          return original.call(this, key, value)
        })
      expect(() => adoptLegacyKeys(Network.SANDBOX)).toThrow(/webwallet\.b/)
      expect(localStorage.getItem("rollup.7.webwallet.a")).toBe("1")
      expect(localStorage.getItem("webwallet.a")).toBeNull()
      expect(localStorage.getItem("webwallet.b")).toBe("2")
      expect(localStorage.getItem("webwallet.c")).toBe("3")
      failing.mockRestore()
      adoptLegacyKeys(Network.SANDBOX)
      expect(localStorage.getItem("rollup.7.webwallet.b")).toBe("2")
      expect(localStorage.getItem("rollup.7.webwallet.c")).toBe("3")
      expect(localStorage.getItem("webwallet.b")).toBeNull()
    })

    it("frees each key before writing it, so a store with no headroom still moves", () => {
      localStorage.setItem("webwallet.a", "1")
      const original = Storage.prototype.setItem
      const full = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key: string, value: string) {
          if (this.getItem("webwallet.a") !== null) throw new Error("QuotaExceededError")
          return original.call(this, key, value)
        })
      adoptLegacyKeys(Network.SANDBOX)
      full.mockRestore()
      expect(localStorage.getItem("rollup.7.webwallet.a")).toBe("1")
      expect(localStorage.getItem("webwallet.a")).toBeNull()
    })
  })

  // A boot case imports a fresh `env` so `getConfig()` starts unseeded; the partition is shared
  // across instances, so either `rollupStorage` instance reads what that boot set.
  const bootModules = async () => ({
    env: await import("../src/config/env"),
    storage: await import("../src/platform/storage/rollupStorage"),
  })

  describe("resolveBootConfig", () => {
    // Only an OPFS-backed boot sweeps localStorage; an in-memory store leaves it alone.
    const persistentBoot = async () => {
      vi.resetModules()
      vi.doMock("../src/platform/storage/createPxeStore", () => ({
        opfsAvailable: async () => true,
      }))
      await closeWalletStore()
      return bootModules()
    }
    afterEach(() => {
      vi.doUnmock("../src/platform/storage/createPxeStore")
    })

    it("sets the partition from the profile and adopts a legacy key", async () => {
      const { env, storage } = await persistentBoot()
      localStorage.setItem("webwallet.identity", "legacy")
      await env.resolveBootConfig(bootInput())
      expect(storage.rollupKey("x")).toBe(`rollup.${FIXTURE_VERSION}.x`)
      expect(walletStorage.getItem("webwallet.identity")).toBe("legacy")
      expect(localStorage.getItem("webwallet.identity")).toBeNull()
    })

    it("leaves localStorage alone when the store is in memory", async () => {
      vi.resetModules()
      const { env } = await bootModules()
      await closeWalletStore()
      localStorage.setItem("webwallet.identity", "legacy")
      await env.resolveBootConfig(bootInput())
      expect(localStorage.getItem("webwallet.identity")).toBe("legacy")
    })

    it("waits for the migration lock before adopting", async () => {
      const { env } = await persistentBoot()
      const { resolveBootConfig } = env
      localStorage.setItem("webwallet.identity", "legacy")
      let release!: () => void
      const held = navigator.locks.request(
        MIGRATION_LOCK,
        () => new Promise<void>((resolve) => (release = resolve)),
      )
      const booting = resolveBootConfig(bootInput())
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(localStorage.getItem("webwallet.identity")).toBe("legacy")
      release()
      await held
      await booting
      expect(localStorage.getItem("webwallet.identity")).toBeNull()
    })

    it("rejects when the sweep fails and seeds no config", async () => {
      const { env } = await persistentBoot()
      localStorage.setItem("webwallet.identity", "legacy")
      const original = Storage.prototype.setItem
      const failing = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key: string, value: string) {
          if (key.startsWith("rollup.") && key.endsWith("webwallet.identity")) {
            throw new Error("QuotaExceededError")
          }
          return original.call(this, key, value)
        })
      await expect(env.resolveBootConfig(bootInput())).rejects.toThrow(/webwallet\.identity/)
      expect(() => env.getConfig()).toThrow()
      expect(localStorage.getItem("webwallet.identity")).toBe("legacy")
      failing.mockRestore()
      await closeWalletStore()
      await env.resolveBootConfig(bootInput())
      expect(walletStorage.getItem("webwallet.identity")).toBe("legacy")
    })

    it("keeps a pending registration under adopted pointers reachable through its store", async () => {
      vi.resetModules()
      vi.doMock("../src/platform/storage/createPxeStore", () => ({
        opfsAvailable: async () => true,
      }))
      await closeWalletStore()
      const env = await import("../src/config/env")
      const account = "0x00000000000000000000000000000000000000aa"
      const record = {
        account,
        tag: "alice",
        nameHash: `0x${"77".repeat(32)}`,
        l2Address: `0x${"cd".repeat(32)}`,
        l1ChainId: 11155111,
        sipaAddress: "0x00000000000000000000000000000000000000c3",
        fee: "1",
        beneficiary: "0x00000000000000000000000000000000000000b5",
        depositToken: "0x00000000000000000000000000000000000000d4",
        broadcast: true,
        phase: "awaiting_deposit",
        retries: 0,
        startTime: Date.now(),
      }
      localStorage.setItem("webwallet.storageId", "sid")
      localStorage.setItem("webwallet.credentialId", "cred")
      localStorage.setItem(
        "obsidion.sid.@obsidion/pending-registration/records",
        JSON.stringify({ [account]: record }),
      )
      await env.resolveBootConfig(bootInput())
      const { getPendingStore } = await import("../src/features/onboarding/webRegistration")
      const store = getPendingStore()
      await store.load()
      expect(store.current()?.tag).toBe("alice")
      expect(localStorage.getItem("obsidion.sid.@obsidion/pending-registration/records")).toBeNull()
      vi.doUnmock("../src/platform/storage/createPxeStore")
    })

    it("gives a demo boot its own partition and adopts nothing", async () => {
      const { env, storage } = await bootModules()
      localStorage.setItem("webwallet.identity", "real")
      localStorage.setItem("rollup.7.webwallet.msk", "other")
      await env.resolveBootConfig(demoBootInput({}))
      expect(storage.rollupKey("x")).toBe("rollup.demo.x")
      expect(localStorage.getItem("webwallet.identity")).toBe("real")
      expect(localStorage.getItem("rollup.7.webwallet.msk")).toBe("other")
    })
  })
})
