import { describe, it, expect, beforeEach, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import paylinkRouter from "../routes/paylink.js";
import PaylinkStore from "../paylinkStore.js";
// Create test app
const app = express();
app.use(express.json());
app.use("/paylink", paylinkRouter);
describe("Paylink Routes with Validation", () => {
    const validHash = "a1b2c3d4e5f6789012345678abcd";
    const validEncryptedData = Buffer.from("A".repeat(50)).toString("base64");
    beforeEach(() => {
        PaylinkStore.clearAll();
    });
    afterEach(() => {
        PaylinkStore.clearAll();
    });
    describe("POST /paylink/store", () => {
        it("should successfully store valid paylink", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: validHash,
                encryptedData: validEncryptedData,
            });
            expect(response.status).toBe(200);
            expect(response.body.success).toBe(true);
            expect(response.body.hash).toBe(validHash);
            expect(response.body.message).toBe("Paylink stored successfully");
        });
        it("should reject request with invalid hash format", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: "invalid",
                encryptedData: validEncryptedData,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
            expect(response.body.details).toBeDefined();
            expect(response.body.details[0].field).toBe("hash");
        });
        it("should reject request with hash too short", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: "a1b2c3d4e5f6789012345678abc", // 27 chars instead of 28
                encryptedData: validEncryptedData,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
            expect(response.body.details[0].message).toContain("must be exactly 28");
        });
        it("should reject request with hash too long", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: "a1b2c3d4e5f6789012345678abcd12", // 30 chars
                encryptedData: validEncryptedData,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
        });
        it("should reject request with non-hex hash", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: "g1h2i3j4k5l6m7n8o9p0q1r2stuv", // Invalid hex chars
                encryptedData: validEncryptedData,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
            expect(response.body.details[0].message).toContain("hexadecimal");
        });
        it("should reject request with invalid base64 encryptedData", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: validHash,
                encryptedData: "not-valid-base64@#$",
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
            expect(response.body.details[0].field).toBe("encryptedData");
        });
        it("should reject request with encryptedData too short", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: validHash,
                encryptedData: "AAAA", // Too short
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
        });
        it("should reject request missing hash", async () => {
            const response = await request(app).post("/paylink/store").send({
                encryptedData: validEncryptedData,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
            expect(response.body.details.some((d) => d.field === "hash")).toBe(true);
        });
        it("should reject request missing encryptedData", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: validHash,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
            expect(response.body.details.some((d) => d.field === "encryptedData")).toBe(true);
        });
        it("should reject empty request body", async () => {
            const response = await request(app).post("/paylink/store").send({});
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
            expect(response.body.details.length).toBeGreaterThanOrEqual(2);
        });
        it("should normalize hash to lowercase", async () => {
            const upperHash = "A1B2C3D4E5F6789012345678ABCD";
            const response = await request(app).post("/paylink/store").send({
                hash: upperHash,
                encryptedData: validEncryptedData,
            });
            expect(response.status).toBe(200);
            expect(response.body.hash).toBe(upperHash.toLowerCase());
        });
        it("should handle special characters in hash by rejecting", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: "a1b2c3d4e5f6789012345678@#$!",
                encryptedData: validEncryptedData,
            });
            expect(response.status).toBe(400);
        });
    });
    describe("GET /paylink/:hash", () => {
        beforeEach(async () => {
            // Store a paylink for retrieval tests
            await request(app).post("/paylink/store").send({
                hash: validHash,
                encryptedData: validEncryptedData,
            });
        });
        it("should successfully retrieve existing paylink", async () => {
            const response = await request(app).get(`/paylink/${validHash}`);
            expect(response.status).toBe(200);
            expect(response.body.success).toBe(true);
            expect(response.body.encryptedData).toBe(validEncryptedData);
        });
        it("should return 404 for non-existent paylink", async () => {
            const nonExistentHash = "b2c3d4e5f6789012345678abcdef";
            const response = await request(app).get(`/paylink/${nonExistentHash}`);
            expect(response.status).toBe(404);
            expect(response.body.error).toBe("Paylink not found");
        });
        it("should reject request with invalid hash format", async () => {
            const response = await request(app).get("/paylink/invalid");
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
            expect(response.body.details[0].field).toBe("hash");
        });
        it("should reject request with hash too short", async () => {
            const response = await request(app).get("/paylink/a1b2c3d4e5f6789012345678abc");
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
        });
        it("should reject request with hash too long", async () => {
            const response = await request(app).get("/paylink/a1b2c3d4e5f6789012345678abcd12");
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
        });
        it("should reject request with non-hex hash", async () => {
            const response = await request(app).get("/paylink/g1h2i3j4k5l6m7n8o9p0q1r2stuv");
            expect(response.status).toBe(400);
            expect(response.body.details[0].message).toContain("hexadecimal");
        });
        it("should handle uppercase hash by normalizing to lowercase", async () => {
            const upperHash = "A1B2C3D4E5F6789012345678ABCD";
            // Store with uppercase
            await request(app).post("/paylink/store").send({
                hash: upperHash,
                encryptedData: validEncryptedData,
            });
            // Retrieve with uppercase (should be normalized)
            const response = await request(app).get(`/paylink/${upperHash}`);
            expect(response.status).toBe(200);
            expect(response.body.encryptedData).toBe(validEncryptedData);
        });
    });
    describe("Security & Edge Cases", () => {
        it("should reject SQL injection attempt in hash", async () => {
            const sqlInjection = "'; DROP TABLE users; --1234";
            const response = await request(app).get(`/paylink/${sqlInjection}`);
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
        });
        it("should reject XSS attempt in encryptedData", async () => {
            const xssAttempt = "<script>alert('xss')</script>";
            const response = await request(app).post("/paylink/store").send({
                hash: validHash,
                encryptedData: xssAttempt,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Validation failed");
        });
        it("should handle very large encryptedData gracefully", async () => {
            const largeData = "A".repeat(1000001); // Exceeds 1MB limit
            const response = await request(app).post("/paylink/store").send({
                hash: validHash,
                encryptedData: largeData,
            });
            // Express body parser rejects before validation middleware runs
            expect(response.status).toBe(413); // Payload Too Large
        });
        it("should reject null values", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: null,
                encryptedData: null,
            });
            expect(response.status).toBe(400);
        });
        it("should reject undefined values", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: undefined,
                encryptedData: undefined,
            });
            expect(response.status).toBe(400);
        });
        it("should reject arrays instead of strings", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: ["array"],
                encryptedData: ["array"],
            });
            expect(response.status).toBe(400);
        });
        it("should reject objects instead of strings", async () => {
            const response = await request(app).post("/paylink/store").send({
                hash: { nested: "object" },
                encryptedData: { nested: "object" },
            });
            expect(response.status).toBe(400);
        });
    });
});
//# sourceMappingURL=routes.test.js.map