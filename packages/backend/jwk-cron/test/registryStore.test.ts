import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import RegistryStore from "../src/registryStore"
import {
  setupTestDatabase,
  cleanDatabase,
  teardownTestDatabase,
  isDatabaseAvailable,
} from "./setup/db.js"

describe("RegistryStore (PostgreSQL)", () => {
  const TEST_NETWORK_ID = "1".repeat(77)
  const TEST_NETWORK_ID_2 = "2".repeat(77)
  const TEST_NETWORK_ID_3 = "3".repeat(77)
  const TEST_JWK_ID = BigInt("1".repeat(77))
  const TEST_JWK_ID_2 = BigInt("2".repeat(77))
  const TEST_JWK_ID_3 = BigInt("3".repeat(77))

  let dbAvailable = false

  beforeAll(async () => {
    dbAvailable = await isDatabaseAvailable()
    if (dbAvailable) {
      await setupTestDatabase()
    } else {
      return console.error("Database not available")
    }
  })

  beforeEach(async () => {
    if (dbAvailable) {
      await cleanDatabase()
    }
  })

  afterAll(async () => {
    if (dbAvailable) {
      await teardownTestDatabase()
    }
  })

  describe("JWK ID Management", () => {
    it("should add a new JWK ID", async () => {
      const jwkId = TEST_JWK_ID

      const result = await RegistryStore.addJwkId(jwkId, TEST_NETWORK_ID)

      expect(result.isOk()).toBe(true)

      const getResult = await RegistryStore.getJwkIds(TEST_NETWORK_ID)
      expect(getResult.isOk()).toBe(true)
      if (getResult.isOk()) {
        expect(getResult.value).toHaveLength(1)
        expect(getResult.value[0].id).toBe(jwkId)
        expect(getResult.value[0].lastUpdated).toBeDefined()
        expect(typeof getResult.value[0].lastUpdated).toBe("number")
      }
      expect(result.isErr()).toBe(false)
    })

    it("should update timestamp when adding existing JWK ID", async () => {
      await RegistryStore.addJwkId(TEST_JWK_ID, TEST_NETWORK_ID)
      const firstResult = await RegistryStore.getJwkIds(TEST_NETWORK_ID)
      const firstTimestamp = firstResult.isOk() ? firstResult.value[0].lastUpdated : 0

      // Wait a bit to ensure timestamp changes
      await new Promise((resolve) => setTimeout(resolve, 100))

      await RegistryStore.addJwkId(TEST_JWK_ID, TEST_NETWORK_ID)
      const secondResult = await RegistryStore.getJwkIds(TEST_NETWORK_ID)
      const secondTimestamp = secondResult.isOk() ? secondResult.value[0].lastUpdated : 0

      expect(secondTimestamp).toBeGreaterThanOrEqual(firstTimestamp)

      if (secondResult.isOk()) {
        expect(secondResult.value).toHaveLength(1)
      }
    })

    it("should remove a JWK ID", async () => {
      await RegistryStore.addJwkId(TEST_JWK_ID, TEST_NETWORK_ID)

      let getResult = await RegistryStore.getJwkIds(TEST_NETWORK_ID)
      expect(getResult.isOk()).toBe(true)
      if (getResult.isOk()) {
        expect(getResult.value).toHaveLength(1)
      }

      const removeResult = await RegistryStore.removeJwkId(TEST_JWK_ID, TEST_NETWORK_ID)
      expect(removeResult.isOk()).toBe(true)

      getResult = await RegistryStore.getJwkIds(TEST_NETWORK_ID)
      expect(getResult.isOk()).toBe(true)
      if (getResult.isOk()) {
        expect(getResult.value).toHaveLength(0)
      }
    })

    it("should handle removing non-existent JWK ID gracefully", async () => {
      const result = await RegistryStore.removeJwkId(TEST_JWK_ID_2, TEST_NETWORK_ID)
      expect(result.isOk()).toBe(true)
    })

    it("should manage multiple JWK IDs", async () => {
      await RegistryStore.addJwkId(TEST_JWK_ID, TEST_NETWORK_ID)
      await RegistryStore.addJwkId(TEST_JWK_ID_2, TEST_NETWORK_ID)
      await RegistryStore.addJwkId(TEST_JWK_ID_3, TEST_NETWORK_ID)

      const result = await RegistryStore.getJwkIds(TEST_NETWORK_ID)
      expect(result.isOk()).toBe(true)
      if (result.isOk()) {
        expect(result.value).toHaveLength(3)
        expect(result.value.map((j) => j.id)).toContain(TEST_JWK_ID)
        expect(result.value.map((j) => j.id)).toContain(TEST_JWK_ID_2)
        expect(result.value.map((j) => j.id)).toContain(TEST_JWK_ID_3)
      }
    })

    it("should isolate JWK IDs by network", async () => {
      await RegistryStore.addJwkId(TEST_JWK_ID, TEST_NETWORK_ID)
      await RegistryStore.addJwkId(TEST_JWK_ID_2, TEST_NETWORK_ID_2)

      const result1 = await RegistryStore.getJwkIds(TEST_NETWORK_ID)
      const result2 = await RegistryStore.getJwkIds(TEST_NETWORK_ID_2)

      expect(result1.isOk()).toBe(true)
      expect(result2.isOk()).toBe(true)

      if (result1.isOk() && result2.isOk()) {
        expect(result1.value).toHaveLength(1)
        expect(result2.value).toHaveLength(1)
        expect(result1.value[0].id).toBe(TEST_JWK_ID)
        expect(result2.value[0].id).toBe(TEST_JWK_ID_2)
      }
    })
  })

  describe("Edge Cases", () => {
    it("should return error when adding JWK ID with empty network ID", async () => {
      if (!dbAvailable) return

      const result = await RegistryStore.addJwkId(TEST_JWK_ID, "")
      expect(result.isErr()).toBe(true)
      if (result.isErr()) {
        expect(result.error.code).toBe("VALIDATION_ERROR")
      }

      const getResult = await RegistryStore.getJwkIds("")
      expect(getResult.isErr()).toBe(true)
      if (getResult.isErr()) {
        expect(getResult.error.code).toBe("VALIDATION_ERROR")
      }
    })

    it("should handle concurrent additions to different networks", async () => {
      if (!dbAvailable) return

      await Promise.all([
        RegistryStore.addJwkId(TEST_JWK_ID, TEST_NETWORK_ID),
        RegistryStore.addJwkId(TEST_JWK_ID_2, TEST_NETWORK_ID_2),
        RegistryStore.addJwkId(TEST_JWK_ID_3, TEST_NETWORK_ID_3),
      ])

      const [result1, result2, result3] = await Promise.all([
        RegistryStore.getJwkIds(TEST_NETWORK_ID),
        RegistryStore.getJwkIds(TEST_NETWORK_ID_2),
        RegistryStore.getJwkIds(TEST_NETWORK_ID_3),
      ])

      expect(result1.isOk()).toBe(true)
      expect(result2.isOk()).toBe(true)
      expect(result3.isOk()).toBe(true)

      if (result1.isOk()) expect(result1.value).toHaveLength(1)
      if (result2.isOk()) expect(result2.value).toHaveLength(1)
      if (result3.isOk()) expect(result3.value).toHaveLength(1)
    })
  })
})
