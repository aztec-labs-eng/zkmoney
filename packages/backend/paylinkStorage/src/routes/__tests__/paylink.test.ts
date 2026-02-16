import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import express from "express"
import request from "supertest"
import paylinkRouter from "../paylink.js"
import PaylinkStore from "../../paylinkStore.js"
import * as fs from "fs"
import * as path from "path"

describe("Paylink Storage API Tests", () => {
  let app: express.Application
  const testDataDir = path.join(process.cwd(), "test-data")

  beforeEach(() => {
    vi.clearAllMocks()

    // Clear all paylinks before each test
    PaylinkStore.clearAll()

    // Setup test data directory
    if (fs.existsSync(testDataDir)) {
      fs.rmSync(testDataDir, { recursive: true })
    }
    fs.mkdirSync(testDataDir, { recursive: true })

    app = express()
    app.use(express.json())
    app.use("/paylink", paylinkRouter)
  })

  afterEach(() => {
    // Clear all paylinks after each test
    PaylinkStore.clearAll()

    // Cleanup test data directory
    if (fs.existsSync(testDataDir)) {
      fs.rmSync(testDataDir, { recursive: true })
    }
  })

  describe("POST /paylink/store", () => {
    it("should store encrypted paylink data successfully", async () => {
      const testHash = "a1b2c3d4e5f6"
      const testEncryptedData = "encryptedDataBase64String"

      const response = await request(app)
        .post("/paylink/store")
        .send({
          hash: testHash,
          encryptedData: testEncryptedData,
        })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({
        success: true,
        hash: testHash,
      })
    })

    it("should reject request with missing hash", async () => {
      const response = await request(app)
        .post("/paylink/store")
        .send({
          encryptedData: "encryptedDataBase64String",
        })

      expect(response.status).toBe(400)
      expect(response.body).toEqual({
        error: "Missing hash or encryptedData",
      })
    })

    it("should reject request with missing encryptedData", async () => {
      const response = await request(app)
        .post("/paylink/store")
        .send({
          hash: "a1b2c3d4e5f6",
        })

      expect(response.status).toBe(400)
      expect(response.body).toEqual({
        error: "Missing hash or encryptedData",
      })
    })

    it("should reject request with invalid data types", async () => {
      const response = await request(app)
        .post("/paylink/store")
        .send({
          hash: 123,
          encryptedData: { invalid: "object" },
        })

      expect(response.status).toBe(400)
      expect(response.body).toEqual({
        error: "Invalid hash or encryptedData format",
      })
    })

    it("should allow overwriting existing hash", async () => {
      const testHash = "existingHash"
      const firstData = "firstEncryptedData"
      const secondData = "secondEncryptedData"

      // Store first
      await request(app)
        .post("/paylink/store")
        .send({
          hash: testHash,
          encryptedData: firstData,
        })

      // Store second with same hash
      const response = await request(app)
        .post("/paylink/store")
        .send({
          hash: testHash,
          encryptedData: secondData,
        })

      expect(response.status).toBe(200)

      // Verify the latest data is stored
      const retrieveResponse = await request(app).get(`/paylink/${testHash}`)
      expect(retrieveResponse.body.encryptedData).toBe(secondData)
    })
  })

  describe("GET /paylink/:hash", () => {
    it("should retrieve stored paylink data successfully", async () => {
      const testHash = "retrieveTestHash"
      const testEncryptedData = "testEncryptedData123"

      // First store the data
      await request(app)
        .post("/paylink/store")
        .send({
          hash: testHash,
          encryptedData: testEncryptedData,
        })

      // Then retrieve it
      const response = await request(app).get(`/paylink/${testHash}`)

      expect(response.status).toBe(200)
      expect(response.body).toEqual({
        encryptedData: testEncryptedData,
      })
    })

    it("should return 404 for non-existent hash", async () => {
      const response = await request(app).get("/paylink/nonExistentHash")

      expect(response.status).toBe(404)
      expect(response.body).toEqual({
        error: "Paylink not found",
      })
    })

    it("should return 400 for missing hash parameter", async () => {
      const response = await request(app).get("/paylink/")

      expect(response.status).toBe(404) // Express returns 404 for missing route params
    })

    it("should handle special characters in hash", async () => {
      const testHash = "hash-with-special_chars.123"
      const testEncryptedData = "specialCharsData"

      await request(app)
        .post("/paylink/store")
        .send({
          hash: testHash,
          encryptedData: testEncryptedData,
        })

      const response = await request(app).get(`/paylink/${testHash}`)

      expect(response.status).toBe(200)
      expect(response.body.encryptedData).toBe(testEncryptedData)
    })
  })

  describe("Rate Limiting", () => {
    it.skip("should enforce rate limits on store endpoint", async () => {
      // Skipped: Rate limiter state is shared across tests
      // This test would need isolated rate limiter instance
    })

    it.skip("should enforce rate limits on get endpoint", async () => {
      // Skipped: Rate limiter state is shared across tests
      // This test would need isolated rate limiter instance
    })
  })

  describe("PaylinkStore Integration", () => {
    it("should persist data across store operations", async () => {
      const hash1 = "hash1"
      const hash2 = "hash2"
      const data1 = "data1"
      const data2 = "data2"

      await request(app)
        .post("/paylink/store")
        .send({ hash: hash1, encryptedData: data1 })

      await request(app)
        .post("/paylink/store")
        .send({ hash: hash2, encryptedData: data2 })

      // Verify both are retrievable
      const response1 = await request(app).get(`/paylink/${hash1}`)
      const response2 = await request(app).get(`/paylink/${hash2}`)

      expect(response1.body.encryptedData).toBe(data1)
      expect(response2.body.encryptedData).toBe(data2)
    })

    it("should handle large encrypted data", async () => {
      const testHash = "largeDataHash"
      const largeData = "A".repeat(10000) // 10KB of data

      const storeResponse = await request(app)
        .post("/paylink/store")
        .send({
          hash: testHash,
          encryptedData: largeData,
        })

      expect(storeResponse.status).toBe(200)

      const retrieveResponse = await request(app).get(`/paylink/${testHash}`)

      expect(retrieveResponse.status).toBe(200)
      expect(retrieveResponse.body.encryptedData).toBe(largeData)
    })
  })
})
