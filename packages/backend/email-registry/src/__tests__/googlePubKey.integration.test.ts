import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import express from "express"
import request from "supertest"
import googlePubKeyRouter from "../routes/googlePubKey.js"
import RegistryStore2 from "../registryStore2.js"
import {
  setupTestDatabase,
  cleanDatabase,
  teardownTestDatabase,
  ensureTablesExist,
  isDatabaseAvailable,
} from "./setup/db.js"

// NO MOCKING - This is a real integration test with PostgreSQL!

describe("Google PubKey Integration Tests", () => {
  let app: express.Application
  const TEST_NETWORK_ID = "1".repeat(77)
  const TEST_JWK_ID_1 = "0x" + "a".repeat(64)
  const TEST_JWK_ID_2 = "0x" + "b".repeat(64)

  let dbAvailable = false

  beforeAll(async () => {
    dbAvailable = await isDatabaseAvailable()
    if (dbAvailable) {
      await setupTestDatabase()
      await ensureTablesExist()
    } else {
      console.warn("⚠️  Database not available - skipping integration tests")
    }
  })

  beforeEach(async () => {
    if (!dbAvailable) {
      console.log("Skipping test - database not available")
      return
    }

    // Clean database between tests for isolation
    await cleanDatabase()

    // Create fresh Express app
    app = express()
    app.use(express.json())
    app.use("/api/google", googlePubKeyRouter)
  })

  afterAll(async () => {
    if (dbAvailable) {
      await teardownTestDatabase()
    }
  })

  describe("Full Stack JWK ID Management", () => {
    it("should add and retrieve JWK IDs end-to-end", async () => {
      // Add JWK ID
      const addResponse = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID_1,
          networkId: TEST_NETWORK_ID,
        })

      expect(addResponse.status).toBe(200)
      expect(addResponse.body.success).toBe(true)
      expect(addResponse.body.message).toBe("JWK ID added successfully")

      // Verify it was actually stored in RegistryStore2
      const storedJwkIdsResult = await RegistryStore2.getJwkIds(TEST_NETWORK_ID)
      expect(storedJwkIdsResult.isOk()).toBe(true)
      if (storedJwkIdsResult.isOk()) {
        const storedJwkIds = storedJwkIdsResult.value
        expect(storedJwkIds).toHaveLength(1)
        expect(storedJwkIds[0].id).toBe(TEST_JWK_ID_1)
      }

      // Retrieve via API
      const getResponse = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)

      expect(getResponse.status).toBe(200)
      expect(getResponse.body.success).toBe(true)
      expect(getResponse.body.jwkIds).toHaveLength(1)
      expect(getResponse.body.jwkIds[0].id).toBe(TEST_JWK_ID_1)
    })

    it("should persist JWK IDs to database", async () => {
      // Add JWK ID
      await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID_1,
          networkId: TEST_NETWORK_ID,
        })

      // Verify it was stored in the database
      const storedJwkIdsResult = await RegistryStore2.getJwkIds(TEST_NETWORK_ID)
      expect(storedJwkIdsResult.isOk()).toBe(true)
      if (storedJwkIdsResult.isOk()) {
        const storedJwkIds = storedJwkIdsResult.value
        expect(storedJwkIds).toHaveLength(1)
        expect(storedJwkIds[0].id).toBe(TEST_JWK_ID_1)
      }
    })

    it("should handle multiple JWK IDs", async () => {
      // Add first JWK ID
      const response1 = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID_1,
          networkId: TEST_NETWORK_ID,
        })

      expect(response1.status).toBe(200)

      // Add second JWK ID
      const response2 = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID_2,
          networkId: TEST_NETWORK_ID,
        })

      expect(response2.status).toBe(200)

      // Retrieve all JWK IDs
      const getResponse = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)

      expect(getResponse.status).toBe(200)
      expect(getResponse.body.jwkIds).toHaveLength(2)
      const ids = getResponse.body.jwkIds.map((jwk: any) => jwk.id)
      expect(ids).toContain(TEST_JWK_ID_1)
      expect(ids).toContain(TEST_JWK_ID_2)
    })

    it("should update timestamp when adding existing JWK ID", async () => {
      // Add JWK ID first time
      const response1 = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID_1,
          networkId: TEST_NETWORK_ID,
        })

      expect(response1.status).toBe(200)

      // Get the first timestamp from the database
      const firstJwkIdsResult = await RegistryStore2.getJwkIds(TEST_NETWORK_ID)
      expect(firstJwkIdsResult.isOk()).toBe(true)
      const firstTimestamp = firstJwkIdsResult.isOk() ? firstJwkIdsResult.value[0].lastUpdated : 0

      // Wait a bit
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Add same JWK ID again
      const response2 = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID_1,
          networkId: TEST_NETWORK_ID,
        })

      expect(response2.status).toBe(200)

      // Get the second timestamp from the database
      const secondJwkIdsResult = await RegistryStore2.getJwkIds(TEST_NETWORK_ID)
      expect(secondJwkIdsResult.isOk()).toBe(true)
      const secondTimestamp = secondJwkIdsResult.isOk() ? secondJwkIdsResult.value[0].lastUpdated : 0

      // Should still only have one JWK ID
      const getResponse = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)
      expect(getResponse.body.jwkIds).toHaveLength(1)

      // Timestamp should be updated
      expect(secondTimestamp).toBeGreaterThan(firstTimestamp)
    })

    it("should handle network isolation", async () => {
      const NETWORK_1 = "1".repeat(77)
      const NETWORK_2 = "2".repeat(77)

      // Add JWK IDs to different networks
      await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID_1,
          networkId: NETWORK_1,
        })

      await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID_2,
          networkId: NETWORK_2,
        })

      // Verify isolation
      const response1 = await request(app).get(`/api/google/get-jwk/${NETWORK_1}`)
      const response2 = await request(app).get(`/api/google/get-jwk/${NETWORK_2}`)

      expect(response1.body.jwkIds).toHaveLength(1)
      expect(response1.body.jwkIds[0].id).toBe(TEST_JWK_ID_1)

      expect(response2.body.jwkIds).toHaveLength(1)
      expect(response2.body.jwkIds[0].id).toBe(TEST_JWK_ID_2)
    })

    it("should complete full lifecycle: add, get, remove", async () => {
      // 1. Initially empty
      let response = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)
      expect(response.body.jwkIds).toHaveLength(0)

      // 2. Add a JWK ID
      response = await request(app)
        .post("/api/google/add-jwk")
        .send({ jwkId: TEST_JWK_ID_1, networkId: TEST_NETWORK_ID })
      expect(response.status).toBe(200)

      // 3. Verify it's there
      response = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)
      expect(response.body.jwkIds).toHaveLength(1)
      expect(response.body.jwkIds[0].id).toBe(TEST_JWK_ID_1)

      // 4. Remove the JWK ID
      response = await request(app)
        .delete("/api/google/remove-jwk")
        .send({ jwkId: TEST_JWK_ID_1, networkId: TEST_NETWORK_ID })
      expect(response.status).toBe(200)

      // 5. Verify it's gone
      response = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)
      expect(response.body.jwkIds).toHaveLength(0)

      // 6. Verify it's gone from the database
      const storedJwkIdsResult = await RegistryStore2.getJwkIds(TEST_NETWORK_ID)
      expect(storedJwkIdsResult.isOk()).toBe(true)
      if (storedJwkIdsResult.isOk()) {
        expect(storedJwkIdsResult.value).toHaveLength(0)
      }
    })

    it("should handle storage errors gracefully", async () => {
      // Note: Database errors are harder to simulate in integration tests
      // This test verifies the error handling structure exists
      // For actual database errors, we'd need to mock the database connection
      // or use a test that actually triggers a database constraint violation

      // Test with invalid data that should trigger a validation error
      const response = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: "invalid", // Invalid format
          networkId: TEST_NETWORK_ID,
        })

      // Should return 400 error for validation failure
      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(response.body.error).toBeDefined()
    })
  })

  describe("Input Validation", () => {
    it("should reject invalid networkId format in GET request", async () => {
      const invalidNetworkId = "invalid-network-id"
      const response = await request(app).get(`/api/google/get-jwk/${invalidNetworkId}`)

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(response.body.error).toBeDefined()
    })

    it("should reject missing jwkId in POST request", async () => {
      const response = await request(app)
        .post("/api/google/add-jwk")
        .send({
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(response.body.error).toBe("Validation failed")
      expect(response.body.details).toBeDefined()
      expect(response.body.details[0].field).toBe("jwkId")
    })

    it("should reject jwkId without 0x prefix", async () => {
      const response = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: "abc123",
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(response.body.error).toBe("Validation failed")
      expect(response.body.details).toBeDefined()
      expect(response.body.details[0].field).toBe("jwkId")
    })

    it("should reject invalid hex string format", async () => {
      const response = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: "0xNotValidHex",
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(response.body.error).toBeDefined()
    })
  })

  describe("Edge Cases", () => {
    it("should handle removing non-existent JWK ID gracefully", async () => {
      const response = await request(app)
        .delete("/api/google/remove-jwk")
        .send({
          jwkId: TEST_JWK_ID_1,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(200)
      expect(response.body.success).toBe(true)
      expect(response.body.message).toBe("JWK ID removed successfully")
    })

    it("should return empty array for network with no JWK IDs", async () => {
      const response = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)

      expect(response.status).toBe(200)
      expect(response.body.success).toBe(true)
      expect(response.body.jwkIds).toEqual([])
    })
  })
})

