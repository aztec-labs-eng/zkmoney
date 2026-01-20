import { describe, it, expect, beforeEach, afterEach } from "vitest"
import express from "express"
import request from "supertest"
import emailRegistryRouter from "../routes/emailRegistry"
import RegistryStore from "../registryStore"
import * as fs from "fs"
import * as path from "path"

// NO MOCKING - This is a real integration test!

describe("Email Registry Integration Tests", () => {
  let app: express.Application
  const TEST_DATA_DIR = path.join(process.cwd(), "test-data-integration")
  const TEST_NETWORK_ID = "0x" + "c".repeat(64)
  const TEST_EMAIL_HASH = "0x" + "a".repeat(64)
  const TEST_SUB_HASH = "0x" + "b".repeat(64)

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
    app.use("/api/email-registry", emailRegistryRouter)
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

  describe("Full Stack Storage Tests", () => {
    it("should store and retrieve mapping end-to-end", async () => {
      // Store mapping
      const storeResponse = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: TEST_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })

      expect(storeResponse.status).toBe(200)
      expect(storeResponse.body.success).toBe(true)

      // Verify it was actually stored in RegistryStore
      const result = RegistryStore.getSubHashMapping(TEST_EMAIL_HASH, TEST_NETWORK_ID)
      expect(result.isOk()).toBe(true)
      if (result.isOk()) {
        expect(result.value.emailHash).toContain(TEST_EMAIL_HASH.toLowerCase())
        expect(result.value.subHash).toContain(TEST_SUB_HASH.toLowerCase())
      }

      // Retrieve via API
      const getResponse = await request(app).get(
        `/api/email-registry/get-sub-hash/${TEST_EMAIL_HASH}/${TEST_NETWORK_ID}`
      )

      expect(getResponse.status).toBe(200)
      expect(getResponse.body.subHash).toBeDefined()

      // Check existence via API
      const checkResponse = await request(app).get(
        `/api/email-registry/check-email-hash/${TEST_EMAIL_HASH}/${TEST_NETWORK_ID}`
      )

      expect(checkResponse.status).toBe(200)
      expect(checkResponse.body.exists).toBe(true)
    })

    it("should persist data to disk", async () => {
      // Store mapping
      await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: TEST_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })

      // Verify files were created
      expect(fs.existsSync(TEST_DATA_DIR)).toBe(true)
      expect(
        fs.existsSync(path.join(TEST_DATA_DIR, "subHashMappingsByNetwork.json"))
      ).toBe(true)

      // Read the file and verify contents
      const fileContents = fs.readFileSync(
        path.join(TEST_DATA_DIR, "subHashMappingsByNetwork.json"),
        "utf8"
      )
      const data = JSON.parse(fileContents)

      // The data should be keyed by normalized network ID (with 0x prefix)
      const normalizedNetworkId = TEST_NETWORK_ID.toLowerCase().startsWith("0x")
        ? TEST_NETWORK_ID.toLowerCase()
        : `0x${TEST_NETWORK_ID.toLowerCase()}`

      expect(Object.keys(data)).toContain(normalizedNetworkId)
    })

    it("should handle network isolation", async () => {
      const NETWORK_1 = "0x" + "1".repeat(64)
      const NETWORK_2 = "0x" + "2".repeat(64)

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

      // Verify isolation
      const response1 = await request(app).get(
        `/api/email-registry/get-sub-hash/${TEST_EMAIL_HASH}/${NETWORK_1}`
      )
      const response2 = await request(app).get(
        `/api/email-registry/get-sub-hash/${TEST_EMAIL_HASH}/${NETWORK_2}`
      )

      expect(response1.body.subHash).not.toBe(response2.body.subHash)
    })

    it("should handle storage errors gracefully", async () => {
      // Make the data directory read-only to force a write error
      if (!fs.existsSync(TEST_DATA_DIR)) {
        fs.mkdirSync(TEST_DATA_DIR, { recursive: true })
      }
      fs.chmodSync(TEST_DATA_DIR, 0o444) // Read-only

      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: TEST_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })

      // Should return 500 error
      expect(response.status).toBe(500)
      expect(response.body.error).toBeDefined()

      // Restore permissions for cleanup
      fs.chmodSync(TEST_DATA_DIR, 0o755)
    })
  })
})

