import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import express from "express"
import request from "supertest"
import { ok, err } from "neverthrow"
import emailRegistryRouter from "../routes/emailRegistry"
import RegistryStore2 from "../registryStore2"

// Mock the RegistryStore2
vi.mock("../registryStore2", () => ({
  default: {
    addSubHashMapping: vi.fn(),
    getSubHashMapping: vi.fn(),
    hasEmailHash: vi.fn(),
  },
}))

// Mock logger to avoid console noise
vi.mock("../../utils/logger", () => ({
  logger: {
    log: vi.fn(),
  },
}))

describe("Email Registry Routes", () => {
  let app: express.Application
  const TEST_NETWORK_ID = "1".repeat(77)
  const TEST_EMAIL_HASH = "0x" + "a".repeat(64)
  const TEST_SUB_HASH = "0x" + "b".repeat(64)

  beforeEach(() => {
    // Set test environment to disable rate limiting
    process.env.NODE_ENV = "test"

    // Reset mocks completely - clears call history AND return values
    vi.resetAllMocks()
    app = express()
    app.use(express.json())
    app.use("/api/email-registry", emailRegistryRouter)
  })

  afterEach(() => {
    vi.resetAllMocks()
  })

  describe("POST /store-mapping", () => {
    it("should successfully store email and subhash mapping", async () => {
      vi.mocked(RegistryStore2.addSubHashMapping).mockResolvedValueOnce(ok(undefined))

      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: TEST_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })
      console.log("response: ", response.body)

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ success: true })
      expect(RegistryStore2.addSubHashMapping).toHaveBeenCalledWith(
        TEST_EMAIL_HASH,
        TEST_SUB_HASH,
        TEST_NETWORK_ID
      )
    })

    it("should reject non-string emailHash", async () => {
      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: 12345,
          subHash: TEST_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.details[0].field).toEqual("emailHash")
      expect(RegistryStore2.addSubHashMapping).not.toHaveBeenCalled()
    })

    it("should reject non-string subHash", async () => {
      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: 67890,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.details[0].field).toEqual("subHash")
      expect(RegistryStore2.addSubHashMapping).not.toHaveBeenCalled()
    })

    it("should reject emailHash with incorrect length (not 64 chars)", async () => {
      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: "tooshort",
          subHash: TEST_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.details[0].field).toEqual("emailHash")
      expect(RegistryStore2.addSubHashMapping).not.toHaveBeenCalled()
    })

    it("should reject subHash with incorrect length", async () => {
      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: "a".repeat(32), // Only 32 chars instead of 64
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.details[0].field).toEqual("subHash")
      expect(RegistryStore2.addSubHashMapping).not.toHaveBeenCalled()
    })

    it("should reject request with missing emailHash", async () => {
      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          subHash: TEST_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.details[0].field).toEqual("emailHash")
      expect(RegistryStore2.addSubHashMapping).not.toHaveBeenCalled()
    })

    it("should reject request with missing subHash", async () => {
      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.details[0].field).toEqual("subHash")
      expect(RegistryStore2.addSubHashMapping).not.toHaveBeenCalled()
    })

    it("should reject request with empty emailHash", async () => {
      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: "",
          subHash: TEST_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.details[0].field).toEqual("emailHash")
    })

    it("should reject request with empty subHash", async () => {
      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: "",
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(400)
      expect(response.body.details[0].field).toEqual("subHash")
    })

    it("should handle RegistryStore errors gracefully", async () => {
      // Clear any previous mock state to ensure test isolation
      vi.mocked(RegistryStore2.addSubHashMapping).mockClear()

      vi.mocked(RegistryStore2.addSubHashMapping).mockResolvedValue(
        err({
          code: "DATABASE_ERROR",
          message: "Storage error",
          cause: new Error("Storage error"),
        })
      )

      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: TEST_SUB_HASH,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(500)
      expect(response.body).toEqual({
        code: "DATABASE_ERROR",
        message: "Storage error",
        error: "Failed to store mapping",
      })

      // Verify the mock was called
      expect(RegistryStore2.addSubHashMapping).toHaveBeenCalledTimes(1)
    })

    it("should allow updating existing mapping", async () => {
      const newSubHash = "0x" + "c".repeat(64) // Another valid 64-char hex string

      vi.mocked(RegistryStore2.addSubHashMapping).mockResolvedValueOnce(ok(undefined))

      const response = await request(app)
        .post("/api/email-registry/store-mapping")
        .send({
          emailHash: TEST_EMAIL_HASH,
          subHash: newSubHash,
          networkId: TEST_NETWORK_ID,
        })

      expect(response.status).toBe(200)
      expect(RegistryStore2.addSubHashMapping).toHaveBeenCalledWith(
        TEST_EMAIL_HASH,
        newSubHash,
        TEST_NETWORK_ID
      )
    })
  })

  describe("GET /get-sub-hash/:emailHash/:networkId", () => {
    it("should successfully retrieve subHash for existing emailHash", async () => {
      const mockMapping = {
        emailHash: TEST_EMAIL_HASH,
        subHash: TEST_SUB_HASH,
        timestamp: Date.now(),
      }
      vi.mocked(RegistryStore2.getSubHashMapping).mockResolvedValueOnce(ok(mockMapping))

      const response = await request(app).get(
        `/api/email-registry/get-sub-hash/${TEST_EMAIL_HASH}/${TEST_NETWORK_ID}`
      )

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ subHash: TEST_SUB_HASH })
      expect(RegistryStore2.getSubHashMapping).toHaveBeenCalledWith(
        TEST_EMAIL_HASH.toLowerCase(),
        TEST_NETWORK_ID
      )
    })

    it("should error if emailHash is not a valid hex string", async () => {
      const mockMapping = {
        emailHash: "0xabc123",
        subHash: TEST_SUB_HASH,
        timestamp: Date.now(),
      }
      vi.mocked(RegistryStore2.getSubHashMapping).mockResolvedValueOnce(ok(mockMapping))

      const response = await request(app).get(
        `/api/email-registry/get-sub-hash/ABC123/${TEST_NETWORK_ID}`
      )

      expect(response.status).toBe(400)
      expect(response.body.details[0].field).toEqual("emailHash")
    })

    it("should fail if 0x prefix if missing", async () => {
      const mockMapping = {
        emailHash: "d".repeat(64),
        subHash: TEST_SUB_HASH,
        timestamp: Date.now(),
      }
      vi.mocked(RegistryStore2.getSubHashMapping).mockResolvedValueOnce(ok(mockMapping))

      const response = await request(app).get(
        `/api/email-registry/get-sub-hash/abc123/${TEST_NETWORK_ID}`
      )

      expect(response.status).toBe(400)
      expect(response.body.details[0].field).toEqual("emailHash")
    })

    it("should return 404 when mapping not found", async () => {
      vi.mocked(RegistryStore2.getSubHashMapping).mockResolvedValueOnce(err({
        code: "NOT_FOUND",
        message: "Mapping not found",
        cause: new Error("Mapping not found"),
      }))

      const response = await request(app).get(
        `/api/email-registry/get-sub-hash/${TEST_EMAIL_HASH}/${TEST_NETWORK_ID}`
      )

      expect(response.status).toBe(404)
      expect(response.body).toEqual({
        error: "Mapping not found",
        code: "NOT_FOUND",
        message: "Mapping not found",
      })
    })

    it("should reject request with missing emailHash parameter, wrong route", async () => {
      const response = await request(app).get(
        `/api/email-registry/get-sub-hash//${TEST_NETWORK_ID}`
      )

      expect(response.status).toBe(404)
    })

    it("should handle RegistryStore errors gracefully", async () => {
      vi.mocked(RegistryStore2.getSubHashMapping).mockResolvedValueOnce(
        err({
          code: "DATABASE_ERROR",
          message: "Retrieval error",
          cause: new Error("Retrieval error"),
        })
      )

      const response = await request(app).get(
        `/api/email-registry/get-sub-hash/${TEST_EMAIL_HASH}/${TEST_NETWORK_ID}`
      )

      expect(response.status).toBe(404)
      expect(response.body).toEqual({
        error: 'Mapping not found',
        code: 'DATABASE_ERROR',
        message: 'Retrieval error'
      })
    })


  })

  describe("GET /check-email-hash/:emailHash/:networkId", () => {
    it("should return true when emailHash exists", async () => {
      vi.mocked(RegistryStore2.hasEmailHash).mockResolvedValueOnce(ok(true))

      const response = await request(app).get(
        `/api/email-registry/check-email-hash/${TEST_EMAIL_HASH}/${TEST_NETWORK_ID}`
      )

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ exists: true })
      expect(RegistryStore2.hasEmailHash).toHaveBeenCalledWith(
        TEST_EMAIL_HASH.toLowerCase(),
        TEST_NETWORK_ID
      )
    })

    it("should return false when emailHash does not exist", async () => {
      vi.mocked(RegistryStore2.hasEmailHash).mockResolvedValueOnce(ok(false))

      const response = await request(app).get(
        `/api/email-registry/check-email-hash/${TEST_EMAIL_HASH}/${TEST_NETWORK_ID}`
      )

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ exists: false })
    })



    it("should reject request with missing emailHash parameter", async () => {
      const response = await request(app).get(
        `/api/email-registry/check-email-hash//${TEST_NETWORK_ID}`
      )

      expect(response.status).toBe(404)
    })

    it("should handle RegistryStore errors gracefully", async () => {
      // Clear any previous mock state to ensure test isolation
      vi.mocked(RegistryStore2.hasEmailHash).mockClear()

      vi.mocked(RegistryStore2.hasEmailHash).mockResolvedValue(
        err({
          code: "DATABASE_ERROR",
          message: "Check error",
          cause: new Error("Check error"),
        })
      )

      const response = await request(app).get(
        `/api/email-registry/check-email-hash/${TEST_EMAIL_HASH}/${TEST_NETWORK_ID}`
      )

      expect(response.status).toBe(500)
      expect(response.body).toEqual({
        error: "Failed to check emailHash",
        code: "DATABASE_ERROR",
        message: "Check error",
      })

      // Verify the mock was called
      expect(RegistryStore2.hasEmailHash).toHaveBeenCalledTimes(1)
    })
  })

  describe("Network isolation", () => {
    it("should isolate data by networkId", async () => {
      const network1 = "1".repeat(77)
      const network2 = "2".repeat(77)

      // Store mapping for network 1
      vi.mocked(RegistryStore2.getSubHashMapping)
        .mockResolvedValueOnce(ok({
          emailHash: TEST_EMAIL_HASH,
          subHash: "0x" + "1".repeat(64),
          timestamp: Date.now(),
        }))
        .mockResolvedValueOnce(err({
          code: "NOT_FOUND",
          message: "Mapping not found",
          cause: new Error("Mapping not found"),
        }))

      const response1 = await request(app).get(
        `/api/email-registry/get-sub-hash/${TEST_EMAIL_HASH}/${network1}`
      )

      const response2 = await request(app).get(
        `/api/email-registry/get-sub-hash/${TEST_EMAIL_HASH}/${network2}`
      )

      expect(response1.status).toBe(200)
      expect(response1.body.subHash).toBe("0x" + "1".repeat(64))
      expect(response2.status).toBe(404)
    })
  })
})
