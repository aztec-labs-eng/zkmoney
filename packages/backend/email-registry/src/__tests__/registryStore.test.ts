import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import RegistryStore from "../registryStore"
import * as fs from "fs"
import * as path from "path"
import { ok } from "neverthrow"

// Mock fs and logger
vi.mock("fs")
vi.mock("../utils/logger", () => ({
  logger: {
    log: vi.fn(),
  },
}))

describe("RegistryStore", () => {
  // these are hashes
  const TEST_NETWORK_ID = "0x" + "c".repeat(64)
  const TEST_NETWORK_ID_2 = "0x" + "d".repeat(64)

  beforeEach(() => {
    vi.clearAllMocks()

    // Mock filesystem operations to prevent actual disk I/O during tests
    vi.mocked(fs.existsSync).mockReturnValue(false)
    vi.mocked(fs.mkdirSync).mockReturnValue(undefined)
    vi.mocked(fs.writeFileSync).mockReturnValue(undefined)
    vi.mocked(fs.readFileSync).mockReturnValue("{}")

    // Reset the store's internal state by calling a private method
    // This is a workaround since the store is a singleton
    ;(RegistryStore as any).jwkIdsByNetwork = new Map()
    ;(RegistryStore as any).subHashMappingsByNetwork = new Map()
    ;(RegistryStore as any).initialized = false
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("JWK ID Management", () => {
    it("should add a new JWK ID", () => {
      const jwkId = "0x" + "a".repeat(64)

      RegistryStore.addJwkId(jwkId, TEST_NETWORK_ID)

      const jwkIds = RegistryStore.getJwkIds(TEST_NETWORK_ID)
      expect(jwkIds).toHaveLength(1)
      expect(jwkIds[0].id).toBe(jwkId)
      expect(jwkIds[0].lastUpdated).toBeDefined()
      expect(typeof jwkIds[0].lastUpdated).toBe("number")
    })

    it("should update timestamp when adding existing JWK ID", () => {
      const jwkId = "0x" + "a".repeat(64)

      RegistryStore.addJwkId(jwkId, TEST_NETWORK_ID)
      const firstTimestamp = RegistryStore.getJwkIds(TEST_NETWORK_ID)[0].lastUpdated

      // Wait a bit to ensure timestamp changes
      vi.useFakeTimers()
      vi.advanceTimersByTime(1000)

      RegistryStore.addJwkId(jwkId, TEST_NETWORK_ID)
      const secondTimestamp = RegistryStore.getJwkIds(TEST_NETWORK_ID)[0].lastUpdated

      vi.useRealTimers()

      expect(secondTimestamp).toBeGreaterThan(firstTimestamp)
      expect(RegistryStore.getJwkIds(TEST_NETWORK_ID)).toHaveLength(1)
    })

    it("should remove a JWK ID", () => {
      const jwkId = "0x" + "b".repeat(64)

      RegistryStore.addJwkId(jwkId, TEST_NETWORK_ID)
      expect(RegistryStore.getJwkIds(TEST_NETWORK_ID)).toHaveLength(1)

      RegistryStore.removeJwkId(jwkId, TEST_NETWORK_ID)
      expect(RegistryStore.getJwkIds(TEST_NETWORK_ID)).toHaveLength(0)
    })

    it("should handle removing non-existent JWK ID gracefully", () => {
      const jwkId = "0x" + "c".repeat(64)

      expect(() => {
        RegistryStore.removeJwkId(jwkId, TEST_NETWORK_ID)
      }).not.toThrow()

      expect(RegistryStore.getJwkIds(TEST_NETWORK_ID)).toHaveLength(0)
    })

    it("should manage multiple JWK IDs", () => {
      const jwkId1 = "0x" + "e".repeat(64)
      const jwkId2 = "0x" + "f".repeat(64)
      const jwkId3 = "0x" + "a".repeat(64)

      RegistryStore.addJwkId(jwkId1, TEST_NETWORK_ID)
      RegistryStore.addJwkId(jwkId2, TEST_NETWORK_ID)
      RegistryStore.addJwkId(jwkId3, TEST_NETWORK_ID)

      const jwkIds = RegistryStore.getJwkIds(TEST_NETWORK_ID)

      expect(jwkIds).toHaveLength(3)
      expect(jwkIds.map((j) => j.id)).toContain(jwkId1)
      expect(jwkIds.map((j) => j.id)).toContain(jwkId2)
      expect(jwkIds.map((j) => j.id)).toContain(jwkId3)
    })

    it("should isolate JWK IDs by network", () => {
      const jwkId1 = "0x" + "a".repeat(64)
      const jwkId2 = "0x" + "b".repeat(64)

      RegistryStore.addJwkId(jwkId1, TEST_NETWORK_ID)
      RegistryStore.addJwkId(jwkId2, TEST_NETWORK_ID_2)

      const network1Jwks = RegistryStore.getJwkIds(TEST_NETWORK_ID)
      const network2Jwks = RegistryStore.getJwkIds(TEST_NETWORK_ID_2)

      expect(network1Jwks).toHaveLength(1)
      expect(network2Jwks).toHaveLength(1)
      expect(network1Jwks[0].id).toBe(jwkId1)
      expect(network2Jwks[0].id).toBe(jwkId2)
    })
  })

  describe("SubHash Mapping Management", () => {
    it("should add a subHash mapping with string inputs", () => {
      const emailHash = "0x" + "c".repeat(64)
      const subHash = "0x" + "d".repeat(64)

      RegistryStore.addSubHashMapping(emailHash, subHash, TEST_NETWORK_ID)

      const mappingResult = RegistryStore.getSubHashMapping(emailHash, TEST_NETWORK_ID)
      expect(mappingResult.isOk()).toBe(true)

      expect(mappingResult._unsafeUnwrap().emailHash).toBe(emailHash)
      expect(mappingResult._unsafeUnwrap().subHash).toBe(subHash)
      expect(mappingResult._unsafeUnwrap().timestamp).toBeDefined()
    })

    it("should update existing mapping", () => {
      const emailHash = "0x" + "e".repeat(64)
      const subHash1 = "0x" + "f".repeat(64)
      const subHash2 = "0x" + "a".repeat(64)

      RegistryStore.addSubHashMapping(emailHash, subHash1, TEST_NETWORK_ID)
      let mapping = RegistryStore.getSubHashMapping(emailHash, TEST_NETWORK_ID)
      expect(mapping.isOk()).toBe(true)
      expect(mapping._unsafeUnwrap().subHash).toBe(subHash1)

      RegistryStore.addSubHashMapping(emailHash, subHash2, TEST_NETWORK_ID)
      mapping = RegistryStore.getSubHashMapping(emailHash, TEST_NETWORK_ID)
      expect(mapping.isOk()).toBe(true)
      expect(mapping._unsafeUnwrap().subHash).toBe(subHash2)
    })

    it("should return undefined for non-existent mapping", () => {
      const nonexistentEmailHash = "0x" + "a".repeat(64)
      const mappingResult = RegistryStore.getSubHashMapping(nonexistentEmailHash, TEST_NETWORK_ID)
      expect(mappingResult.isOk()).toBe(false)
      expect(mappingResult._unsafeUnwrapErr().code).toBe("NOT_FOUND")
    })

    it("should check if email hash exists", () => {
      const emailHash = "0x" + "a".repeat(64)
      const subHash = "0x" + "b".repeat(64)

      const hasEmailHashResult = RegistryStore.hasEmailHash(emailHash, TEST_NETWORK_ID)
      expect(hasEmailHashResult.isOk()).toBe(true)
      expect(hasEmailHashResult._unsafeUnwrap()).toBe(false)

      RegistryStore.addSubHashMapping(emailHash, subHash, TEST_NETWORK_ID)
      const hasEmailHashResult2 = RegistryStore.hasEmailHash(emailHash, TEST_NETWORK_ID)

      expect(hasEmailHashResult2.isOk()).toBe(true)
      expect(hasEmailHashResult2._unsafeUnwrap()).toBe(true)
    })

    it("should isolate subHash mappings by network", () => {
      const emailHash = "0x" + "c".repeat(64)
      const subHash1 = "0x" + "d".repeat(64)
      const subHash2 = "0x" + "e".repeat(64)

      RegistryStore.addSubHashMapping(emailHash, subHash1, TEST_NETWORK_ID)
      RegistryStore.addSubHashMapping(emailHash, subHash2, TEST_NETWORK_ID_2)

      const mapping1 = RegistryStore.getSubHashMapping(emailHash, TEST_NETWORK_ID)
      const mapping2 = RegistryStore.getSubHashMapping(emailHash, TEST_NETWORK_ID_2)
      expect(mapping1.isOk()).toBe(true)
      expect(mapping2.isOk()).toBe(true)

      expect(mapping1._unsafeUnwrap().subHash).toBe(subHash1)
      expect(mapping2._unsafeUnwrap().subHash).toBe(subHash2)
    })
  })

  describe("Edge Cases", () => {
    it("should reject empty network ID", () => {
      const jwkId = "0x" + "a".repeat(64)
      const result = RegistryStore.addJwkId(jwkId, "")

      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr().code).toBe("INVALID_INPUT")
      expect(result._unsafeUnwrapErr().message).toContain("Must be 32 bytes with 0x prefix")
    })

    // TODO: this should throw
    it("should reject very long hex strings", () => {
      const longHex = "0x" + "a".repeat(128)
      const subHash = "0x" + "b".repeat(64)

      const result = RegistryStore.addSubHashMapping(longHex, subHash, TEST_NETWORK_ID)
      expect(result.isErr()).toBe(true)
      expect(result._unsafeUnwrapErr().code).toBe("INVALID_INPUT")
      expect(result._unsafeUnwrapErr().message).toContain("Must be 32 bytes with 0x prefix")
    })

    it("should handle concurrent additions to different networks", () => {
      const network1 = "0x" + "a".repeat(64)
      const network2 = "0x" + "b".repeat(64)
      const network3 = "0x" + "c".repeat(64)

      RegistryStore.addJwkId("0x" + "d".repeat(64), network1)
      RegistryStore.addJwkId("0x" + "e".repeat(64), network2)
      RegistryStore.addJwkId("0x" + "f".repeat(64), network3)

      expect(RegistryStore.getJwkIds(network1)).toHaveLength(1)
      expect(RegistryStore.getJwkIds(network2)).toHaveLength(1)
      expect(RegistryStore.getJwkIds(network3)).toHaveLength(1)
    })

    it("should maintain timestamp ordering", () => {
      vi.useFakeTimers()

      const jwkId1 = "0x" + "a".repeat(64)
      const jwkId2 = "0x" + "b".repeat(64)

      RegistryStore.addJwkId(jwkId1, TEST_NETWORK_ID)
      vi.advanceTimersByTime(1000)
      RegistryStore.addJwkId(jwkId2, TEST_NETWORK_ID)

      const jwkIds = RegistryStore.getJwkIds(TEST_NETWORK_ID)
      const jwk1Time = jwkIds.find((j) => j.id === jwkId1)!.lastUpdated
      const jwk2Time = jwkIds.find((j) => j.id === jwkId2)!.lastUpdated

      expect(jwk2Time).toBeGreaterThan(jwk1Time)

      vi.useRealTimers()
    })
  })
})
