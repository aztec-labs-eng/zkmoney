import { describe, it, expect, beforeEach, afterEach } from "vitest"
import express from "express"
import request from "supertest"
import googlePubKeyRouter from "../routes/googlePubKey.js"
import RegistryStore from "../registryStore.js"
import * as fs from "fs"
import * as path from "path"

// NO MOCKING - This is a real integration test!

describe("Google PubKey Integration Tests", () => {
  let app: express.Application
  const TEST_DATA_DIR = path.join(process.cwd(), "test-data-google-pubkey-integration")
  const TEST_NETWORK_ID = "0x" + "c".repeat(64)
  const TEST_JWK_ID_1 = "0x" + "a".repeat(64)
  const TEST_JWK_ID_2 = "0x" + "b".repeat(64)

  beforeEach(() => {
    // Set up test data directory
    ;(RegistryStore as any).dataDir = TEST_DATA_DIR

    // Clear in-memory state
    ;(RegistryStore as any).jwkIdsByNetwork = new Map()
    ;(RegistryStore as any).subHashMappingsByNetwork = new Map()
    ;(RegistryStore as any).initialized = false

    // Create fresh Express app
    app = express()
    app.use(express.json())
    app.use("/api/google", googlePubKeyRouter)
  })

  afterEach(() => {
    // Clean up test data directory
    if (fs.existsSync(TEST_DATA_DIR)) {
      fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true })
    }

    // Reset state
    ;(RegistryStore as any).jwkIdsByNetwork = new Map()
    ;(RegistryStore as any).subHashMappingsByNetwork = new Map()
    ;(RegistryStore as any).initialized = false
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
      expect(addResponse.body.jwkId).toBeDefined()
      expect(addResponse.body.jwkId.id).toBe(TEST_JWK_ID_1)
      expect(addResponse.body.jwkId.lastUpdated).toBeDefined()

      // Verify it was actually stored in RegistryStore
      const storedJwkIds = RegistryStore.getJwkIds(TEST_NETWORK_ID)
      expect(storedJwkIds).toHaveLength(1)
      expect(storedJwkIds[0].id).toBe(TEST_JWK_ID_1)

      // Retrieve via API
      const getResponse = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)

      expect(getResponse.status).toBe(200)
      expect(getResponse.body.success).toBe(true)
      expect(getResponse.body.jwkIds).toHaveLength(1)
      expect(getResponse.body.jwkIds[0].id).toBe(TEST_JWK_ID_1)
    })

    it("should persist JWK IDs to disk", async () => {
      // Add JWK ID
      await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID_1,
          networkId: TEST_NETWORK_ID,
        })

      // Verify files were created
      expect(fs.existsSync(TEST_DATA_DIR)).toBe(true)
      expect(fs.existsSync(path.join(TEST_DATA_DIR, "jwkIdsByNetwork.json"))).toBe(true)

      // Read the file and verify contents
      const fileContents = fs.readFileSync(
        path.join(TEST_DATA_DIR, "jwkIdsByNetwork.json"),
        "utf8",
      )
      const data = JSON.parse(fileContents)

      // The data should be keyed by normalized network ID
      const normalizedNetworkId = TEST_NETWORK_ID.toLowerCase()
      expect(Object.keys(data)).toContain(normalizedNetworkId)
      expect(data[normalizedNetworkId]).toHaveLength(1)
      expect(data[normalizedNetworkId][0].id).toBe(TEST_JWK_ID_1)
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

      const firstTimestamp = response1.body.jwkId.lastUpdated

      // Wait a bit
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Add same JWK ID again
      const response2 = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID_1,
          networkId: TEST_NETWORK_ID,
        })

      const secondTimestamp = response2.body.jwkId.lastUpdated

      // Should still only have one JWK ID
      const getResponse = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)
      expect(getResponse.body.jwkIds).toHaveLength(1)

      // Timestamp should be updated
      expect(secondTimestamp).toBeGreaterThan(firstTimestamp)
    })

    it("should handle network isolation", async () => {
      const NETWORK_1 = "0x" + "1".repeat(64)
      const NETWORK_2 = "0x" + "2".repeat(64)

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

      // 6. Verify the file was updated
      const fileContents = fs.readFileSync(
        path.join(TEST_DATA_DIR, "jwkIdsByNetwork.json"),
        "utf8",
      )
      const data = JSON.parse(fileContents)
      const normalizedNetworkId = TEST_NETWORK_ID.toLowerCase()
      expect(data[normalizedNetworkId]).toHaveLength(0)
    })

    it("should handle storage errors gracefully", async () => {
      // Make the data directory read-only to force a write error
      if (!fs.existsSync(TEST_DATA_DIR)) {
        fs.mkdirSync(TEST_DATA_DIR, { recursive: true })
      }
      fs.chmodSync(TEST_DATA_DIR, 0o444) // Read-only

      const response = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID_1,
          networkId: TEST_NETWORK_ID,
        })

      // Should return 500 error
      expect(response.status).toBe(500)
      expect(response.body.success).toBe(false)
      expect(response.body.error).toBeDefined()
      expect(response.body.code).toBe("SAVE_FAILED")

      // Restore permissions for cleanup
      fs.chmodSync(TEST_DATA_DIR, 0o755)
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

    it("should handle case-insensitive hex strings", async () => {
      const upperCaseJwkId = "0x" + "A".repeat(64)
      const lowerCaseJwkId = upperCaseJwkId.toLowerCase()

      // Add with uppercase
      await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: upperCaseJwkId,
          networkId: TEST_NETWORK_ID,
        })

      // Retrieve should normalize to lowercase
      const response = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)
      expect(response.body.jwkIds[0].id).toBe(lowerCaseJwkId)
    })
  })
})

