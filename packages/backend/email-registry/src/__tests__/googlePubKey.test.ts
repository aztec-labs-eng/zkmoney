import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import express from "express"
import request from "supertest"
import googlePubKeyRouter from "../routes/googlePubKey.js"
import { ok, err } from "neverthrow"
import RegistryStore from "../registryStore.js"

// Mock the RegistryStore2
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
  const TEST_NETWORK_ID = "1".repeat(77)
  const TEST_JWK_ID = "2".repeat(77)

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
        { id: BigInt(TEST_JWK_ID), lastUpdated: 1234567890 },
        { id: BigInt("1".repeat(77)), lastUpdated: 1234567891 },
      ]
      vi.mocked(RegistryStore.getJwkIds).mockResolvedValueOnce(ok(mockJwkIds))

      const response = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)

      expect(response.status).toBe(200)
      // BigInt values are serialized to strings in the response
      expect(response.body).toEqual({
        success: true,
        jwkIds: [
          { id: TEST_JWK_ID, lastUpdated: 1234567890 },
          { id: "1".repeat(77), lastUpdated: 1234567891 },
        ],
      })
      expect(RegistryStore.getJwkIds).toHaveBeenCalledWith(TEST_NETWORK_ID)
    })

    it("should return empty array when no JWK IDs exist", async () => {
      vi.mocked(RegistryStore.getJwkIds).mockResolvedValueOnce(ok([]))

      const response = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)

      expect(response.status).toBe(200)
      expect(response.body).toEqual({
        success: true,
        jwkIds: [],
      })
    })

    it("should handle RegistryStore errors gracefully", async () => {
      vi.mocked(RegistryStore.getJwkIds).mockResolvedValueOnce(
        err({
          code: "DATABASE_ERROR",
          message: "Retrieval error",
        }),
      )

      const response = await request(app).get(`/api/google/get-jwk/${TEST_NETWORK_ID}`)

      expect(response.status).toBe(500)
      expect(response.body).toEqual({
        success: false,
        error: "Retrieval error",
        code: "DATABASE_ERROR",
      })
    })

    it("should handle different network IDs", async () => {
      const network1 = "1".repeat(77)
      const network2 = "2".repeat(77)
      const network1Jwks = [{ id: BigInt("1".repeat(77)), lastUpdated: 123 }]
      const network2Jwks = [{ id: BigInt("2".repeat(77)), lastUpdated: 456 }]

      vi.mocked(RegistryStore.getJwkIds)
        .mockResolvedValueOnce(ok(network1Jwks))
        .mockResolvedValueOnce(ok(network2Jwks))

      const response1 = await request(app).get(`/api/google/get-jwk/${network1}`)
      const response2 = await request(app).get(`/api/google/get-jwk/${network2}`)

      // BigInt values are serialized to strings in the response
      expect(response1.body.jwkIds).toEqual([
        { id: BigInt("1".repeat(77)).toString(), lastUpdated: 123 },
      ])
      expect(response2.body.jwkIds).toEqual([
        { id: BigInt("2".repeat(77)).toString(), lastUpdated: 456 },
      ])
    })
  })
})
