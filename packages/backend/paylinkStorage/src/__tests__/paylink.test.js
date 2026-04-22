import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import paylinkRouter from "../routes/paylink.js";
import PaylinkStore from "../paylinkStore.js";
import * as fs from "fs";
import * as path from "path";
describe("Paylink Storage API Tests", () => {
    let app;
    const testDataDir = path.join(process.cwd(), "test-data");
    beforeEach(() => {
        vi.clearAllMocks();
        // Clear all paylinks before each test
        PaylinkStore.clearAll();
        // Setup test data directory
        if (fs.existsSync(testDataDir)) {
            fs.rmSync(testDataDir, { recursive: true });
        }
        fs.mkdirSync(testDataDir, { recursive: true });
        app = express();
        app.use(express.json());
        app.use("/paylink", paylinkRouter);
    });
    afterEach(() => {
        // Clear all paylinks after each test
        PaylinkStore.clearAll();
        // Cleanup test data directory
        if (fs.existsSync(testDataDir)) {
            fs.rmSync(testDataDir, { recursive: true });
        }
    });
    describe("POST /paylink/store", () => {
        it("should store encrypted paylink data successfully", async () => {
            const testHash = "a1b2c3d4e5f6789012345678abcd";
            const testEncryptedData = Buffer.from("A".repeat(50)).toString("base64");
            const response = await request(app).post("/paylink/store").send({
                hash: testHash,
                encryptedData: testEncryptedData,
            });
            expect(response.status).toBe(200);
            expect(response.body).toEqual({
                success: true,
                hash: testHash,
                message: "Paylink stored successfully",
            });
        });
        it("should reject request with missing hash", async () => {
            const testEncryptedData = Buffer.from("A".repeat(50)).toString("base64");
            const response = await request(app).post("/paylink/store").send({
                encryptedData: testEncryptedData,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
            expect(response.body.details).toBeDefined();
            expect(response.body.details.some((d) => d.field === "hash")).toBe(true);
        });
        it("should reject request with missing encryptedData", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: "a1b2c3d4e5f6789012345678abcd",
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
            expect(response.body.details).toBeDefined();
            expect(response.body.details.some((d) => d.field === "encryptedData")).toBe(true);
        });
        it("should reject request with invalid data types", async () => {
            const response = await request(app)
                .post("/paylink/store")
                .send({
                hash: 123,
                encryptedData: { invalid: "object" },
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
            expect(response.body.details).toBeDefined();
        });
        it("should allow overwriting existing hash", async () => {
            const testHash = "a1b2c3d4e5f6789012345678abcd";
            const firstData = Buffer.from("first".repeat(10)).toString("base64");
            const secondData = Buffer.from("second".repeat(10)).toString("base64");
            // Store first
            await request(app).post("/paylink/store").send({
                hash: testHash,
                encryptedData: firstData,
            });
            // Store second with same hash
            const response = await request(app).post("/paylink/store").send({
                hash: testHash,
                encryptedData: secondData,
            });
            expect(response.status).toBe(200);
            // Verify the latest data is stored
            const retrieveResponse = await request(app).get(`/paylink/${testHash}`);
            expect(retrieveResponse.body.encryptedData).toBe(secondData);
        });
    });
    describe("GET /paylink/:hash", () => {
        it("should retrieve stored paylink data successfully", async () => {
            const testHash = "b1c2d3e4f5a6789012345678bcde";
            const testEncryptedData = Buffer.from("test".repeat(10)).toString("base64");
            // First store the data
            await request(app).post("/paylink/store").send({
                hash: testHash,
                encryptedData: testEncryptedData,
            });
            // Then retrieve it
            const response = await request(app).get(`/paylink/${testHash}`);
            expect(response.status).toBe(200);
            expect(response.body).toEqual({
                success: true,
                encryptedData: testEncryptedData,
            });
        });
        it("should return 404 for non-existent hash", async () => {
            const response = await request(app).get("/paylink/c1d2e3f4a5b6789012345678cdef");
            expect(response.status).toBe(404);
            expect(response.body.error).toBe("Paylink not found");
            expect(response.body.message).toBe("No paylink exists with the provided hash");
        });
        it("should return 400 for missing hash parameter", async () => {
            const response = await request(app).get("/paylink/");
            expect(response.status).toBe(404); // Express returns 404 for missing route params
        });
        it("should reject hash with special characters", async () => {
            const testHash = "hash-with-special_chars@123";
            const response = await request(app).get(`/paylink/${testHash}`);
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
        });
    });
    describe("PaylinkStore Integration", () => {
        it("should persist data across store operations", async () => {
            const hash1 = "d1e2f3a4b5c6789012345678def1";
            const hash2 = "e1f2a3b4c5d6789012345678efa2";
            const data1 = Buffer.from("data1".repeat(10)).toString("base64");
            const data2 = Buffer.from("data2".repeat(10)).toString("base64");
            await request(app).post("/paylink/store").send({ hash: hash1, encryptedData: data1 });
            await request(app).post("/paylink/store").send({ hash: hash2, encryptedData: data2 });
            // Verify both are retrievable
            const response1 = await request(app).get(`/paylink/${hash1}`);
            const response2 = await request(app).get(`/paylink/${hash2}`);
            expect(response1.body.encryptedData).toBe(data1);
            expect(response2.body.encryptedData).toBe(data2);
        });
        it("should handle large encrypted data", async () => {
            const testHash = "f1a2b3c4d5e6789012345678fab3";
            const largeData = Buffer.from("A".repeat(10000)).toString("base64"); // 10KB of data as base64
            const storeResponse = await request(app).post("/paylink/store").send({
                hash: testHash,
                encryptedData: largeData,
            });
            expect(storeResponse.status).toBe(200);
            const retrieveResponse = await request(app).get(`/paylink/${testHash}`);
            expect(retrieveResponse.status).toBe(200);
            expect(retrieveResponse.body.encryptedData).toBe(largeData);
        });
    });
});
//# sourceMappingURL=paylink.test.js.map