import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// Test-only constants. Mirror them inside vi.mock factories below (cannot
// reference them directly because vi.mock is hoisted above top-level consts).
const TEST_VKEY_HASH = "0xdeadbeef"
const WRONG_VKEY_HASH = "0xbadbad"

vi.mock("@obsidion/react-native-keys", () => ({
  SecureGrumpkinKey: {
    storeGrumpkinKey: vi.fn().mockResolvedValue(undefined),
    loadGrumpkinKey: vi.fn().mockResolvedValue(null),
    grumpkinKeyExists: vi.fn().mockResolvedValue(false),
    deleteGrumpkinKey: vi.fn().mockResolvedValue(true),
  },
}))

// Mock native boundary before any imports that transitively load it.
vi.mock("@obsidion/sdk", () => {
  class ZKAppAttestFeePaymentMethod {
    constructor(public readonly args: unknown[]) {}
  }
  return { ZKAppAttestFeePaymentMethod }
})

vi.mock("@aztec/foundation/curves/bn254", () => {
  class Fr {
    constructor(public readonly hex: string) {}
    static fromHexString(hex: string) {
      return new Fr(hex)
    }
    toString() {
      return this.hex
    }
    toBigInt() {
      return BigInt(this.hex)
    }
    toBuffer() {
      return Buffer.from(this.hex.replace(/^0x/, ""), "hex")
    }
  }
  return { Fr }
})

vi.mock("@aztec/foundation/crypto/poseidon", () => ({
  // Default hash = 0xdeadbeef so cacheProof passes the assertion. Tests that
  // need a mismatch override with vi.mocked(...).mockResolvedValueOnce(...).
  poseidon2Hash: vi.fn().mockResolvedValue({
    toBuffer: () => Buffer.from("deadbeef", "hex"),
  }),
}))

vi.mock("../../src/platform/appAttest/appAttestCircuit", () => ({
  getAppAttestVkey: () => [
    { toBuffer: () => Buffer.from("aaaa", "hex") },
    { toBuffer: () => Buffer.from("bbbb", "hex") },
  ],
  getAppAttestVkBase64: () => "vk",
  getAppAttestCircuitManifest: () => ({ bytecode: "b", abi: {} }),
  EXPECTED_APP_ATTEST_VKEY_HASH: "0xdeadbeef",
}))

vi.mock("../../src/platform/appAttest/AppAttestService", () => {
  class AppAttestService {
    enroll = vi.fn()
    createFeePaymentMethod = vi.fn()
    isSupported = vi.fn().mockReturnValue(true)
    isEnrolled = vi.fn().mockResolvedValue(false)
  }
  return { AppAttestService }
})

import { SponsorZkService } from "../../src/platform/fees/SponsorZkService"
import { AppAttestStorage } from "../../src/platform/appAttest/AppAttestStorage"
import { InMemoryStorage } from "../helpers/InMemoryStorage"

type MockedAppAttestService = {
  enroll: ReturnType<typeof vi.fn>
  createFeePaymentMethod: ReturnType<typeof vi.fn>
  isSupported: ReturnType<typeof vi.fn>
  isEnrolled: ReturnType<typeof vi.fn>
}

function getInternalAppAttest(svc: SponsorZkService): MockedAppAttestService {
  return (svc as unknown as { appAttest: MockedAppAttestService }).appAttest
}

const manifest = { bytecode: "bytes", abi: {} } as any
const vk = "base64-vk"
const taggingPublicKey = { x: {} as any, y: {} as any }
const fakeField = (hex: string) =>
  ({
    toString: () => hex,
    toBigInt: () => BigInt(hex),
    toBuffer: () => Buffer.from(hex.replace(/^0x/, ""), "hex"),
  }) as any
const fakeProof = {
  proof: [],
  publicInputs: [fakeField("0x01"), fakeField("0x02"), fakeField("0x03"), fakeField("0x04")],
  vkBytes: new Uint8Array(),
}

async function flushMicrotasks(ticks = 5): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve()
  }
}

describe("SponsorZkService", () => {
  let adapter: InMemoryStorage
  let storage: AppAttestStorage

  beforeEach(() => {
    AppAttestStorage.resetForTests()
    adapter = new InMemoryStorage()
    storage = AppAttestStorage.get(adapter)
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // ------------------------------------------------------------------------
  // enrollInBackground — happy path
  // ------------------------------------------------------------------------

  describe("enrollInBackground happy path", () => {
    it("transitions idle → enrolling → enrolled and fires callbacks in order", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      aa.enroll.mockResolvedValue(fakeProof)

      const progressStages: string[] = []
      const onComplete = vi.fn()
      const onError = vi.fn()

      expect(svc.state).toBe("idle")
      svc.enrollInBackground(manifest, vk, taggingPublicKey, {
        onProgress: (p) => progressStages.push(p.stage),
        onComplete,
        onError,
      })
      expect(svc.state).toBe("enrolling")

      await svc.waitForEnrollment()

      expect(svc.state).toBe("enrolled")
      expect(progressStages).toEqual(["generating-key", "complete"])
      expect(onComplete).toHaveBeenCalledTimes(1)
      expect(onError).not.toHaveBeenCalled()
      expect(await storage.getEnrollmentState()).toBe("enrolled")
    })

    it("marks storage as enrolling before calling appAttest.enroll", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      let stateWhenEnrollCalled: string | null = null
      aa.enroll.mockImplementation(async () => {
        stateWhenEnrollCalled = await storage.getEnrollmentState()
        return fakeProof
      })
      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      await svc.waitForEnrollment()
      expect(stateWhenEnrollCalled).toBe("enrolling")
    })

    it("caches the consolidated proof bundle returned by appAttest.enroll", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      const cacheSpy = vi.spyOn(svc, "cacheProof")
      aa.enroll.mockResolvedValue(fakeProof)
      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      await svc.waitForEnrollment()
      expect(cacheSpy).toHaveBeenCalledWith(fakeProof)
    })

    it("waitForEnrollment resolves to undefined once runEnrollment finishes", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      aa.enroll.mockResolvedValue(fakeProof)
      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      await expect(svc.waitForEnrollment()).resolves.toBeUndefined()
    })
  })

  // ------------------------------------------------------------------------
  // enrollInBackground — re-entrance guards
  // ------------------------------------------------------------------------

  describe("enrollInBackground re-entrance guards", () => {
    it("is a no-op when already enrolling (appAttest.enroll called exactly once)", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      let resolveEnroll: (v: unknown) => void = () => {}
      aa.enroll.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveEnroll = resolve as (v: unknown) => void
          }),
      )

      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      // Flush so runEnrollment reaches the aa.enroll() call
      await flushMicrotasks()

      // Second/third calls while first is pending should no-op
      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      svc.enrollInBackground(manifest, vk, taggingPublicKey)

      expect(aa.enroll).toHaveBeenCalledTimes(1)
      resolveEnroll(fakeProof)
      await svc.waitForEnrollment()
    })

    it("is a no-op when already enrolled", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      aa.enroll.mockResolvedValue(fakeProof)
      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      await svc.waitForEnrollment()
      expect(svc.state).toBe("enrolled")

      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      expect(aa.enroll).toHaveBeenCalledTimes(1)
    })

    it("proceeds with a fresh enrollment after an error (error doesn't latch)", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      aa.enroll.mockRejectedValueOnce(new Error("boom"))
      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      await svc.waitForEnrollment()
      expect(svc.state).toBe("error")

      aa.enroll.mockResolvedValueOnce(fakeProof)
      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      expect(svc.state).toBe("enrolling")
      await svc.waitForEnrollment()
      expect(svc.state).toBe("enrolled")
      expect(aa.enroll).toHaveBeenCalledTimes(2)
    })
  })

  // ------------------------------------------------------------------------
  // enrollInBackground — error path
  // ------------------------------------------------------------------------

  describe("enrollInBackground error path", () => {
    it("transitions to error, persists error to storage, and invokes onError", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      const onError = vi.fn()
      const onComplete = vi.fn()
      aa.enroll.mockRejectedValue(new Error("attestation failed"))

      svc.enrollInBackground(manifest, vk, taggingPublicKey, { onError, onComplete })
      await svc.waitForEnrollment()

      expect(svc.state).toBe("error")
      expect(svc.currentProgress).toBeNull()
      expect(await storage.getEnrollmentState()).toBe("error")
      expect(onError).toHaveBeenCalledWith(expect.any(Error))
      expect(onError.mock.calls[0][0].message).toBe("attestation failed")
      expect(onComplete).not.toHaveBeenCalled()
    })

    it("wraps non-Error throws into an Error instance", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      const onError = vi.fn()
      aa.enroll.mockRejectedValue("string rejection")

      svc.enrollInBackground(manifest, vk, taggingPublicKey, { onError })
      await svc.waitForEnrollment()

      expect(onError).toHaveBeenCalledTimes(1)
      const err = onError.mock.calls[0][0]
      expect(err).toBeInstanceOf(Error)
      expect(err.message).toBe("string rejection")
    })

    it("clears the pending enrollmentPromise in finally so a second call can run", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      aa.enroll.mockRejectedValueOnce(new Error("first"))
      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      await svc.waitForEnrollment()
      // waitForEnrollment should be a no-op now, even though state is "error"
      await expect(svc.waitForEnrollment()).resolves.toBeUndefined()
    })
  })

  // ------------------------------------------------------------------------
  // checkAndRecoverEnrollment
  // ------------------------------------------------------------------------

  describe("checkAndRecoverEnrollment", () => {
    it("clears a stuck 'enrolling' state on startup and reports interruption", async () => {
      await storage.setEnrollmentState("enrolling")
      const svc = new SponsorZkService()
      const interrupted = await svc.checkAndRecoverEnrollment()
      expect(interrupted).toBe(true)
      expect(svc.state).toBe("idle")
      expect(await storage.getEnrollmentState()).toBe("idle")
    })

    it("rehydrates 'enrolled' state without reporting interruption", async () => {
      await storage.setEnrollmentState("enrolled")
      const svc = new SponsorZkService()
      const interrupted = await svc.checkAndRecoverEnrollment()
      expect(interrupted).toBe(false)
      expect(svc.state).toBe("enrolled")
    })

    it("leaves 'error' state for the provider to handle via retry scheduling", async () => {
      await storage.setEnrollmentState("error")
      const svc = new SponsorZkService()
      const interrupted = await svc.checkAndRecoverEnrollment()
      expect(interrupted).toBe(false)
      expect(svc.state).toBe("idle") // in-memory stays idle; provider will schedule retry
    })

    it("is a no-op when storage is 'idle'", async () => {
      const svc = new SponsorZkService()
      const interrupted = await svc.checkAndRecoverEnrollment()
      expect(interrupted).toBe(false)
      expect(svc.state).toBe("idle")
    })
  })

  // ------------------------------------------------------------------------
  // createFeePaymentMethod
  // ------------------------------------------------------------------------

  describe("createFeePaymentMethod", () => {
    const params = {
      fpcAddress: {} as any,
      gasSettings: {} as any,
      tpkMHash: {} as any,
      certChainVkey: [],
      certChainProof: [],
      certChainPublicInputs: [],
    }

    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(Date.UTC(2026, 3, 17, 10, 0, 0)))
    })

    it("throws when not enrolled (neither in memory nor in storage)", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      aa.isEnrolled = vi.fn().mockResolvedValue(false)
      await expect(svc.createFeePaymentMethod(params)).rejects.toThrow(/Not enrolled/)
    })

    it("auto-recovers when storage reports enrolled but memory is idle", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      aa.isEnrolled = vi.fn().mockResolvedValue(true)
      aa.createFeePaymentMethod.mockResolvedValue({ kind: "fpm" })

      const result = await svc.createFeePaymentMethod(params)
      expect(svc.state).toBe("enrolled")
      expect(result).toEqual({ kind: "fpm" })
    })

    it("increments the tx index for each call on the same day", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      aa.isEnrolled = vi.fn().mockResolvedValue(true)
      aa.createFeePaymentMethod.mockResolvedValue({ kind: "fpm" })

      const calls: number[] = []
      aa.createFeePaymentMethod.mockImplementation(async (args: any) => {
        calls.push(args.txIndex)
        return { kind: "fpm" }
      })

      await svc.createFeePaymentMethod(params)
      await svc.createFeePaymentMethod(params)
      await svc.createFeePaymentMethod(params)

      expect(calls).toEqual([0, 1, 2])
      expect(await storage.getTxIndex(20260417)).toBe(3)
    })

    it("throws once the daily limit (20) is reached", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      aa.isEnrolled = vi.fn().mockResolvedValue(true)
      aa.createFeePaymentMethod.mockResolvedValue({ kind: "fpm" })

      await storage.setTxIndex(20)
      await expect(svc.createFeePaymentMethod(params)).rejects.toThrow(
        /Daily transaction limit reached/,
      )
    })

    it("starts from 0 on a new UTC day", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      aa.isEnrolled = vi.fn().mockResolvedValue(true)
      aa.createFeePaymentMethod.mockResolvedValue({ kind: "fpm" })

      // Burn some indexes today
      await storage.setTxIndex(5)

      // Advance to the next UTC day
      vi.setSystemTime(new Date(Date.UTC(2026, 3, 18, 0, 0, 1)))

      const calls: number[] = []
      aa.createFeePaymentMethod.mockImplementation(async (args: any) => {
        calls.push(args.txIndex)
        return { kind: "fpm" }
      })

      await svc.createFeePaymentMethod(params)
      expect(calls).toEqual([0])
      expect(await storage.getTxIndex(20260418)).toBe(1)
    })
  })

  // ------------------------------------------------------------------------
  // reset
  // ------------------------------------------------------------------------

  describe("reset", () => {
    it("clears in-memory state and persists 'idle' to storage", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      aa.enroll.mockResolvedValue(fakeProof)
      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      await svc.waitForEnrollment()
      expect(svc.state).toBe("enrolled")

      await svc.reset()
      expect(svc.state).toBe("idle")
      expect(svc.currentProgress).toBeNull()
      expect(await storage.getEnrollmentState()).toBe("idle")
    })

    it("permits a fresh enrollment after reset", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      aa.enroll.mockResolvedValue(fakeProof)
      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      await svc.waitForEnrollment()

      await svc.reset()
      aa.enroll.mockClear()
      aa.enroll.mockResolvedValue(fakeProof)

      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      expect(svc.state).toBe("enrolling")
      await svc.waitForEnrollment()
      expect(svc.state).toBe("enrolled")
      expect(aa.enroll).toHaveBeenCalledTimes(1)
    })
  })

  // ------------------------------------------------------------------------
  // loadCachedProof + vkey validation
  // ------------------------------------------------------------------------

  describe("loadCachedProof + vkey validation", () => {
    it("returns null when no proof is cached", async () => {
      const svc = new SponsorZkService()
      expect(await svc.loadCachedProof()).toBeNull()
    })

    it("returns the deserialized blob when the vkey hash matches", async () => {
      const svc = new SponsorZkService()
      await storage.setCachedProof({
        vkeyHash: TEST_VKEY_HASH,
        vkeyFields: ["0xaaaa", "0xbbbb"],
        proofFields: ["0x01", "0x02"],
        publicInputs: ["0x03", "0x04", "0x05", "0x06"],
      })

      const loaded = await svc.loadCachedProof()
      expect(loaded).not.toBeNull()
      expect(loaded!.vkeyFields.length).toBe(2)
      expect(loaded!.proofFields.length).toBe(2)
      expect(loaded!.publicInputs.length).toBe(4)
    })

    it("clears storage and returns null when cached proof public inputs are stale", async () => {
      const svc = new SponsorZkService()
      svc["_state"] = "enrolled"
      await storage.setCachedProof({
        vkeyHash: TEST_VKEY_HASH,
        vkeyFields: ["0xaaaa"],
        proofFields: ["0x01"],
        publicInputs: ["0x03"],
      })

      const loaded = await svc.loadCachedProof()
      expect(loaded).toBeNull()
      expect(svc.state).toBe("idle")
      expect(await storage.getCachedProof()).toBeNull()
    })

    it("clears storage and returns null when cached proof tpk_m_hash mismatches", async () => {
      const svc = new SponsorZkService()
      svc["_state"] = "enrolled"
      await storage.setCachedProof({
        vkeyHash: TEST_VKEY_HASH,
        vkeyFields: ["0xaaaa"],
        proofFields: ["0x01"],
        publicInputs: ["0x03", "0x04", "0x05", "0x06"],
      })

      const loaded = await svc.loadCachedProof(fakeField("0x07"))
      expect(loaded).toBeNull()
      expect(svc.state).toBe("idle")
      expect(await storage.getCachedProof()).toBeNull()
    })

    it("clears storage and returns null when the vkey hash does not match", async () => {
      const svc = new SponsorZkService()
      svc["_state"] = "enrolled" // simulate previously-enrolled
      await storage.setCachedProof({
        vkeyHash: WRONG_VKEY_HASH,
        vkeyFields: ["0xaaaa"],
        proofFields: ["0x01"],
        publicInputs: ["0x03"],
      })
      await storage.setEnrollmentState("enrolled")
      await storage.saveEnrollment({
        attestKeyId: "k",
        grumpkinPrivKey: "00",
        grumpkinPkX: "0x01",
        grumpkinPkY: "0x02",
        tpkMHash: "0x03",
      })

      const loaded = await svc.loadCachedProof()
      expect(loaded).toBeNull()
      expect(svc.state).toBe("idle")
      expect(await storage.getCachedProof()).toBeNull()
      expect(await storage.getEnrollment()).toBeNull()
    })
  })

  // ------------------------------------------------------------------------
  // cacheProof
  // ------------------------------------------------------------------------

  describe("cacheProof", () => {
    it("writes a consolidated blob with vkey + proof + publicInputs", async () => {
      const svc = new SponsorZkService()
      const proofResult = {
        proof: [{ toBuffer: () => Buffer.from("01", "hex") } as any],
        publicInputs: [
          fakeField("0x02"),
          fakeField("0x03"),
          fakeField("0x04"),
          fakeField("0x05"),
        ],
        vkBytes: new Uint8Array(),
      }

      await svc.cacheProof(proofResult)
      const stored = await storage.getCachedProof()
      expect(stored).not.toBeNull()
      expect(stored!.vkeyHash).toBe(TEST_VKEY_HASH)
      expect(stored!.vkeyFields).toEqual(["0xaaaa", "0xbbbb"])
      expect(stored!.proofFields).toEqual(["0x01"])
      expect(stored!.publicInputs).toEqual(["0x02", "0x03", "0x04", "0x05"])
    })

    it("throws when proof public inputs are not v2", async () => {
      const svc = new SponsorZkService()
      await expect(
        svc.cacheProof({ proof: [], publicInputs: [fakeField("0x02")], vkBytes: new Uint8Array() }),
      ).rejects.toThrow(/4 public inputs/)
    })

    it("throws when the bundled vkey hash does not match the constant", async () => {
      const { poseidon2Hash } = await import("@aztec/foundation/crypto/poseidon")
      vi.mocked(poseidon2Hash).mockResolvedValueOnce({
        toBuffer: () => Buffer.from("cafe", "hex"),
      } as any)

      const svc = new SponsorZkService()
      await expect(svc.cacheProof(fakeProof as any)).rejects.toThrow(
        /bundled vkey hash mismatch/,
      )
      expect(await storage.getCachedProof()).toBeNull()
    })
  })

  // ------------------------------------------------------------------------
  // checkAndRecoverEnrollment vkey staleness
  // ------------------------------------------------------------------------

  describe("checkAndRecoverEnrollment detects stale cache", () => {
    it("clears storage when a cached proof is bound to a different circuit version", async () => {
      await storage.setCachedProof({
        vkeyHash: WRONG_VKEY_HASH,
        vkeyFields: ["0xaaaa"],
        proofFields: ["0x01"],
        publicInputs: ["0x02"],
      })
      await storage.setEnrollmentState("enrolled")
      await storage.saveEnrollment({
        attestKeyId: "k",
        grumpkinPrivKey: "00",
        grumpkinPkX: "0x01",
        grumpkinPkY: "0x02",
        tpkMHash: "0x03",
      })

      const svc = new SponsorZkService()
      const interrupted = await svc.checkAndRecoverEnrollment()
      expect(interrupted).toBe(true)
      expect(svc.state).toBe("idle")
      expect(await storage.getCachedProof()).toBeNull()
      expect(await storage.getEnrollment()).toBeNull()
    })

    it("is a no-op when the cached proof vkey matches", async () => {
      await storage.setCachedProof({
        vkeyHash: TEST_VKEY_HASH,
        vkeyFields: ["0xaaaa"],
        proofFields: ["0x01"],
        publicInputs: ["0x02", "0x03", "0x04", "0x05"],
      })
      await storage.setEnrollmentState("enrolled")
      const svc = new SponsorZkService()
      const interrupted = await svc.checkAndRecoverEnrollment()
      expect(interrupted).toBe(false)
      expect(svc.state).toBe("enrolled")
      expect(await storage.getCachedProof()).not.toBeNull()
    })
  })

  // ------------------------------------------------------------------------
  // isEnrolling getter
  // ------------------------------------------------------------------------

  describe("isEnrolling", () => {
    it("reflects the current state for each enrollment lifecycle stage", async () => {
      const svc = new SponsorZkService()
      const aa = getInternalAppAttest(svc)
      let resolveEnroll: (v: unknown) => void = () => {}
      aa.enroll.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveEnroll = resolve as (v: unknown) => void
          }),
      )
      expect(svc.isEnrolling).toBe(false)
      svc.enrollInBackground(manifest, vk, taggingPublicKey)
      expect(svc.isEnrolling).toBe(true)
      await flushMicrotasks() // let runEnrollment reach aa.enroll()
      resolveEnroll(fakeProof)
      await svc.waitForEnrollment()
      expect(svc.isEnrolling).toBe(false)
    })
  })
})
