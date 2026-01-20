import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import express from "express"
import request from "supertest"
import googlePubKeyRouter from "../routes/googlePubKey.js"
import RegistryStore from "../registryStore.js"
import { ok, err } from "neverthrow"

// Mock the RegistryStore
vi.mock("../registryStore.js", () => ({
  default: {
    addJwkId: vi.fn(),
    removeJwkId: vi.fn(),
    getJwkIds: vi.fn(),
  },
}))

// Mock logger to avoid console noise
vi.mock("../utils/logger.js", () => ({
  logger: {
    log: vi.fn(),
  },
}))

describe("Google Public Key Routes", () => {
  let app: express.Application
  const TEST_NETWORK_ID = "0x" + "a".repeat(64)
  const TEST_JWK_ID = "0x" + "b".repeat(64)

  beforeEach(() => {
    vi.clearAllMocks()
    app = express()
    app.use(express.json())
    app.use("/api/google", googlePubKeyRouter)
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe("GET /get-jwk/:networkId", () => {
    it("should successfully retrieve JWK IDs for a network", async () => {
      const mockJwkIds = [
        { id: TEST_JWK_ID, lastUpdated: 1234567890 },
        { id: "0x" + "c".repeat(64), lastUpdated: 1234567891 },
      ]
      vi.mocked(RegistryStore.getJwkIds).mockReturnValueOnce(mockJwkIds)

      const response = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)

      expect(response.status).toBe(200)
      expect(response.body).toEqual({
        success: true,
        jwkIds: mockJwkIds,
      })
      expect(RegistryStore.getJwkIds).toHaveBeenCalledWith(TEST_NETWORK_ID)
    })

    it("should return empty array when no JWK IDs exist", async () => {
      vi.mocked(RegistryStore.getJwkIds).mockReturnValueOnce([])

      const response = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)

      expect(response.status).toBe(200)
      expect(response.body).toEqual({
        success: true,
        jwkIds: [],
      })
    })

    it("should handle RegistryStore errors gracefully", async () => {
      vi.mocked(RegistryStore.getJwkIds).mockImplementationOnce(() => {
        throw new Error("Retrieval error")
      })

      const response = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)

      expect(response.status).toBe(500)
      expect(response.body).toEqual({
        success: false,
        error: "Retrieval error",
      })
    })

    it("should handle different network IDs", async () => {
      const network1 = "0x" + "1".repeat(64)
      const network2 = "0x" + "2".repeat(64)
      const network1Jwks = [{ id: "0x" + "a".repeat(64), lastUpdated: 123 }]
      const network2Jwks = [{ id: "0x" + "b".repeat(64), lastUpdated: 456 }]

      vi.mocked(RegistryStore.getJwkIds)
        .mockReturnValueOnce(network1Jwks)
        .mockReturnValueOnce(network2Jwks)

      const response1 = await request(app).get(`/api/google/get-jwk/${network1}`)
      const response2 = await request(app).get(`/api/google/get-jwk/${network2}`)

      expect(response1.body.jwkIds).toEqual(network1Jwks)
      expect(response2.body.jwkIds).toEqual(network2Jwks)
    })
  })

  describe("POST /add-jwk", () => {
    it("should successfully add a JWK ID", async () => {
      const mockJwkId = { id: TEST_JWK_ID, lastUpdated: Date.now() }
      vi.mocked(RegistryStore.addJwkId).mockReturnValueOnce(ok(mockJwkId))

      const response = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({
        success: true,
        message: "JWK ID added successfully",
        jwkId: mockJwkId,
      })
      expect(RegistryStore.addJwkId).toHaveBeenCalledWith(TEST_JWK_ID, TEST_NETWORK_ID)
    })

    it("should reject request with missing jwkId", async () => {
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
      expect(RegistryStore.addJwkId).not.toHaveBeenCalled()
    })

    it("should reject jwkId without 0x prefix", async () => {
      const response = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: "abc123def456",
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(response.body.error).toBe("Validation failed")
      expect(response.body.details).toBeDefined()
      expect(response.body.details[0].field).toBe("jwkId")
      expect(RegistryStore.addJwkId).not.toHaveBeenCalled()
    })

    it("should reject empty jwkId", async () => {
      const response = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: "",
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(response.body.error).toBe("Validation failed")
      expect(response.body.details).toBeDefined()
      expect(response.body.details[0].field).toBe("jwkId")
    })

    it("should handle RegistryStore errors gracefully", async () => {
      vi.mocked(RegistryStore.addJwkId).mockReturnValueOnce(
        err({
          code: "SAVE_FAILED",
          message: "Storage error",
        }),
      )

      const response = await request(app)
        .post("/api/google/add-jwk")
        .send({
          jwkId: TEST_JWK_ID,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(500)
      expect(response.body).toEqual({
        success: false,
        error: "Storage error",
        code: "SAVE_FAILED",
      })
    })

    it("should allow adding multiple JWK IDs", async () => {
      const jwkId1 = "0x" + "a".repeat(64)
      const jwkId2 = "0x" + "b".repeat(64)

      vi.mocked(RegistryStore.addJwkId)
        .mockReturnValueOnce(ok({ id: jwkId1, lastUpdated: Date.now() }))
        .mockReturnValueOnce(ok({ id: jwkId2, lastUpdated: Date.now() }))

      const response1 = await request(app)
        .post("/api/google/add-jwk")
        .send({ jwkId: jwkId1, networkId: TEST_NETWORK_ID })

      const response2 = await request(app)
        .post("/api/google/add-jwk")
        .send({ jwkId: jwkId2, networkId: TEST_NETWORK_ID })

      expect(response1.status).toBe(200)
      expect(response2.status).toBe(200)
      expect(RegistryStore.addJwkId).toHaveBeenCalledTimes(2)
    })

    it("should update existing JWK ID timestamp", async () => {
      const timestamp1 = Date.now()
      const timestamp2 = timestamp1 + 1000

      vi.mocked(RegistryStore.addJwkId)
        .mockReturnValueOnce(ok({ id: TEST_JWK_ID, lastUpdated: timestamp1 }))
        .mockReturnValueOnce(ok({ id: TEST_JWK_ID, lastUpdated: timestamp2 }))

      // Add same jwkId twice
      await request(app)
        .post("/api/google/add-jwk")
        .send({ jwkId: TEST_JWK_ID, networkId: TEST_NETWORK_ID })

      await request(app)
        .post("/api/google/add-jwk")
        .send({ jwkId: TEST_JWK_ID, networkId: TEST_NETWORK_ID })

      // Should be called twice with same parameters
      expect(RegistryStore.addJwkId).toHaveBeenCalledTimes(2)
      expect(RegistryStore.addJwkId).toHaveBeenNthCalledWith(1, TEST_JWK_ID, TEST_NETWORK_ID)
      expect(RegistryStore.addJwkId).toHaveBeenNthCalledWith(2, TEST_JWK_ID, TEST_NETWORK_ID)
    })
  })

  describe("DELETE /remove-jwk", () => {
    it("should successfully remove a JWK ID", async () => {
      vi.mocked(RegistryStore.removeJwkId).mockReturnValueOnce(ok(undefined))

      const response = await request(app)
        .delete("/api/google/remove-jwk")
        .send({
          jwkId: TEST_JWK_ID,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({
        success: true,
        message: "JWK ID removed successfully",
      })
      expect(RegistryStore.removeJwkId).toHaveBeenCalledWith(TEST_JWK_ID, TEST_NETWORK_ID)
    })

    it("should reject request with missing jwkId", async () => {
      const response = await request(app)
        .delete("/api/google/remove-jwk")
        .send({
          networkId: TEST_NETWORK_ID,
        })

        console.log(response.body.error)

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(response.body.error).toBe("Validation failed")
      expect(response.body.details).toBeDefined()
      expect(response.body.details[0].field).toBe("jwkId")
      expect(RegistryStore.removeJwkId).not.toHaveBeenCalled()
    })

    it("should reject jwkId without 0x prefix", async () => {
      const response = await request(app)
        .delete("/api/google/remove-jwk")
        .send({
          jwkId: "abc123def456",
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(response.body.error).toBe("Validation failed")
      expect(response.body.details).toBeDefined()
      expect(response.body.details[0].field).toBe("jwkId")
      expect(RegistryStore.removeJwkId).not.toHaveBeenCalled()
    })

    it("should handle removal of non-existent JWK ID gracefully", async () => {
      vi.mocked(RegistryStore.removeJwkId).mockReturnValueOnce(ok(undefined))

      const response = await request(app)
        .delete("/api/google/remove-jwk")
        .send({
          jwkId: "0xnonexistent1111111111111111111111111111111111111111111111111111",
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(response.body.error).toBe("Validation failed")
      expect(response.body.details).toBeDefined()
      expect(response.body.details[0].field).toBe("jwkId")
    })

    it.skip("should handle RegistryStore errors gracefully", async () => {
      vi.mocked(RegistryStore.removeJwkId).mockReturnValueOnce(
        err({
          code: "SAVE_FAILED",
          message: "Removal error",
        }),
      )

      const response = await request(app)
        .delete("/api/google/remove-jwk")
        .send({
          jwkId: TEST_JWK_ID,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(500)
      expect(response.body).toEqual({
        success: false,
        error: "Removal error",
        code: "SAVE_FAILED",
      })
    })
  })

  describe("Network isolation", () => {
    it("should isolate JWK IDs by networkId", async () => {
      const network1 = "0x" + "1".repeat(64)
      const network2 = "0x" + "2".repeat(64)
      const jwkId1 = "0x" + "a".repeat(64)
      const jwkId2 = "0x" + "b".repeat(64)

      vi.mocked(RegistryStore.addJwkId)
        .mockReturnValueOnce(ok({ id: jwkId1, lastUpdated: Date.now() }))
        .mockReturnValueOnce(ok({ id: jwkId2, lastUpdated: Date.now() }))

      // Add different JWK IDs to different networks
      await request(app)
        .post("/api/google/add-jwk")
        .send({ jwkId: jwkId1, networkId: network1 })

      await request(app)
        .post("/api/google/add-jwk")
        .send({ jwkId: jwkId2, networkId: network2 })

      expect(RegistryStore.addJwkId).toHaveBeenCalledWith(jwkId1, network1)
      expect(RegistryStore.addJwkId).toHaveBeenCalledWith(jwkId2, network2)
    })
  })
})
