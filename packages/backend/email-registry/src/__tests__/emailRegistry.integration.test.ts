import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest"
import express from "express"
import request from "supertest"
import emailRegistryRouter from "../routes/emailRegistry"
import RegistryStore2 from "../registryStore2"
import {
  setupTestDatabase,
  cleanDatabase,
  teardownTestDatabase,
  ensureTablesExist,
  isDatabaseAvailable,
} from "./setup/db"

// Full integration test with PostgreSQL database

describe("Email Registry Integration Tests", () => {
  let app: express.Application
  const TEST_NETWORK_ID = "1".repeat(77)
  const TEST_EMAIL_HASH = "0x" + "a".repeat(64)
  const TEST_SUB_HASH = "0x" + "b".repeat(64)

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
    app.use("/api/email-registry", emailRegistryRouter)
  })

  afterAll(async () => {
    if (dbAvailable) {
      await teardownTestDatabase()
    }
  })

  describe("Full Stack Storage Tests", () => {
    it("should store and retrieve mapping end-to-end", async () => {

      // Store mapping via API
      const storeResponse = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: TEST_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })

      expect(storeResponse.status).toBe(200)
      expect(storeResponse.body.success).toBe(true)

      // Verify it was actually stored in database via RegistryStore2
      const result = await RegistryStore2.getSubHashMapping(TEST_EMAIL_HASH, TEST_NETWORK_ID)
      expect(result.isOk()).toBe(true)
      if (result.isOk()) {
        expect(result.value).toBeDefined()
        expect(result.value?.emailHash).toBe(TEST_EMAIL_HASH.toLowerCase())
        expect(result.value?.subHash).toBe(TEST_SUB_HASH.toLowerCase())
      }

      // Retrieve via API
      const getResponse = await request(app).get(
        `/api/email-registry/get-sub-hash/${TEST_EMAIL_HASH}/${TEST_NETWORK_ID}`
      )

      expect(getResponse.status).toBe(200)
      expect(getResponse.body.subHash).toBeDefined()
      expect(getResponse.body.subHash).toBe(TEST_SUB_HASH.toLowerCase())

      // Check existence via API
      const checkResponse = await request(app).get(
        `/api/email-registry/check-email-hash/${TEST_EMAIL_HASH}/${TEST_NETWORK_ID}`
      )

      expect(checkResponse.status).toBe(200)
      expect(checkResponse.body.exists).toBe(true)
    })

    it("should handle network isolation", async () => {
      const NETWORK_1 = "1".repeat(77)
      const NETWORK_2 = "2".repeat(77)

      // Store same emailHash on different networks
      await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: "0x" + "1".repeat(64),
          networkId: NETWORK_1,
        })

      await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: "0x" + "2".repeat(64),
          networkId: NETWORK_2,
        })

      // Verify isolation - same emailHash should have different subHashes
      const response1 = await request(app).get(
        `/api/email-registry/get-sub-hash/${TEST_EMAIL_HASH}/${NETWORK_1}`
      )
      const response2 = await request(app).get(
        `/api/email-registry/get-sub-hash/${TEST_EMAIL_HASH}/${NETWORK_2}`
      )

      expect(response1.status).toBe(200)
      expect(response2.status).toBe(200)
      expect(response1.body.subHash).not.toBe(response2.body.subHash)
    })

    it("should return 404 for non-existent mapping", async () => {
      const NON_EXISTENT_HASH = "0x" + "f".repeat(64)

      const getResponse = await request(app).get(
        `/api/email-registry/get-sub-hash/${NON_EXISTENT_HASH}/${TEST_NETWORK_ID}`
      )

      expect(getResponse.status).toBe(404)
      expect(getResponse.body.error).toBeDefined()
    })

    it("should handle validation errors gracefully", async () => {

      // Invalid emailHash (too short)
      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: "0xabc",
          subHash: TEST_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.error).toBe("Validation failed")
      expect(response.body.details).toBeDefined()
    })

    it("should update existing mapping (upsert)", async () => {

      const NEW_SUB_HASH = "0x" + "c".repeat(64)

      // Store initial mapping
      await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: TEST_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })

      // Update with new subHash
      await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: NEW_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })

      // Verify the update
      const getResponse = await request(app).get(
        `/api/email-registry/get-sub-hash/${TEST_EMAIL_HASH}/${TEST_NETWORK_ID}`
      )

      expect(getResponse.status).toBe(200)
      expect(getResponse.body.subHash).toBe(NEW_SUB_HASH.toLowerCase())
    })

    it("should handle concurrent requests", async () => {
      const HASH_1 = "0x" + "1".repeat(64)
      const HASH_2 = "0x" + "2".repeat(64)
      const HASH_3 = "0x" + "3".repeat(64)

      // Store multiple mappings concurrently
      await Promise.all([
        request(app)
          .post("/api/email-registry/store-mapping")
          .send({
            emailHash: HASH_1,
            subHash: TEST_SUB_HASH,
            networkId: TEST_NETWORK_ID,
          }),
        request(app)
          .post("/api/email-registry/store-mapping")
          .send({
            emailHash: HASH_2,
            subHash: TEST_SUB_HASH,
            networkId: TEST_NETWORK_ID,
          }),
        request(app)
          .post("/api/email-registry/store-mapping")
          .send({
            emailHash: HASH_3,
            subHash: TEST_SUB_HASH,
            networkId: TEST_NETWORK_ID,
          }),
      ])

      // Verify all were stored
      const [check1, check2, check3] = await Promise.all([
        request(app).get(`/api/email-registry/check-email-hash/${HASH_1}/${TEST_NETWORK_ID}`),
        request(app).get(`/api/email-registry/check-email-hash/${HASH_2}/${TEST_NETWORK_ID}`),
        request(app).get(`/api/email-registry/check-email-hash/${HASH_3}/${TEST_NETWORK_ID}`),
      ])

      expect(check1.body.exists).toBe(true)
      expect(check2.body.exists).toBe(true)
      expect(check3.body.exists).toBe(true)
    })
  })
})
