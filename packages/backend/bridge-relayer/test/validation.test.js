/**
 * Unit tests for Zod validation schemas and validateRequest middleware.
 *
 * Tests schemas directly (parse / safeParse) and the middleware by mounting
 * a minimal Express app and firing requests through supertest.
 */
import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import { sweepRequestSchema, withdrawRequestSchema } from "../src/validation/schemas.js";
import { validateRequest } from "../src/validation/middleware.js";
// ── Fixtures ──────────────────────────────────────────────────────────────────
const VALID_HEX = "0xdeadbeefcafebabe";
/** salt, recipientHash, stealthTag: bytes32HexSchema (0x + 64 hex chars). */
const VALID_BYTES32 = "0x" + "11".repeat(32);
const VALID_ADDRESS = "0xAbCdEf1234567890AbCdEf1234567890AbCdEf12";
const VALID_AZTEC_RECIPIENT = "0x" + "1a".repeat(32); // 32-byte Aztec address string
const validSweep = {
    salt: VALID_BYTES32,
    recipientHash: VALID_BYTES32,
    refundAddress: VALID_ADDRESS,
    recipient: VALID_AZTEC_RECIPIENT,
    /** hexStringSchema: 0x-prefixed hex (not a decimal bigint string). */
    sharedSecret: "0x" + "aa".repeat(32),
    stealthTag: VALID_BYTES32,
    nonce: "42",
};
const validWithdraw = {
    blockNumber: 100,
    amount: "1000000000000000000",
    recipient: VALID_ADDRESS,
    l2TxHash: VALID_HEX,
};
// ── Schema tests ──────────────────────────────────────────────────────────────
describe("sweepRequestSchema", () => {
    it("accepts a fully valid sweep request", () => {
        const result = sweepRequestSchema.safeParse(validSweep);
        expect(result.success).toBe(true);
    });
    it("defaults nonce to '0' when omitted", () => {
        const { nonce: _omitted, ...withoutNonce } = validSweep;
        const result = sweepRequestSchema.safeParse(withoutNonce);
        expect(result.success).toBe(true);
        if (result.success) {
            expect(result.data.nonce).toBe("0");
        }
    });
    it("strips extra fields (Zod strip mode)", () => {
        const withExtra = { ...validSweep, extraField: "should-be-removed" };
        const result = sweepRequestSchema.safeParse(withExtra);
        expect(result.success).toBe(true);
        if (result.success) {
            expect("extraField" in result.data).toBe(false);
        }
    });
    it("rejects when a required field is missing", () => {
        const { salt: _omitted, ...missingSalt } = validSweep;
        const result = sweepRequestSchema.safeParse(missingSalt);
        expect(result.success).toBe(false);
        if (!result.success) {
            const fields = result.error.issues.map((i) => i.path[0]);
            expect(fields).toContain("salt");
        }
    });
    it("rejects a hex string that is not 0x-prefixed", () => {
        const result = sweepRequestSchema.safeParse({ ...validSweep, salt: "deadbeef" });
        expect(result.success).toBe(false);
    });
    it("rejects a hex string containing non-hex characters", () => {
        const result = sweepRequestSchema.safeParse({ ...validSweep, salt: "0xGHIJKL" });
        expect(result.success).toBe(false);
    });
    it("rejects an Ethereum address that is too short", () => {
        const result = sweepRequestSchema.safeParse({
            ...validSweep,
            refundAddress: "0x1234",
        });
        expect(result.success).toBe(false);
        if (!result.success) {
            const fields = result.error.issues.map((i) => i.path[0]);
            expect(fields).toContain("refundAddress");
        }
    });
    it("rejects an Ethereum address that is too long", () => {
        const result = sweepRequestSchema.safeParse({
            ...validSweep,
            refundAddress: "0x" + "a".repeat(42),
        });
        expect(result.success).toBe(false);
    });
    it("rejects an empty recipient string", () => {
        const result = sweepRequestSchema.safeParse({ ...validSweep, recipient: "" });
        expect(result.success).toBe(false);
        if (!result.success) {
            const fields = result.error.issues.map((i) => i.path[0]);
            expect(fields).toContain("recipient");
        }
    });
    it("rejects a nonce that is not parseable to bigint", () => {
        const result = sweepRequestSchema.safeParse({ ...validSweep, nonce: "not-a-number" });
        expect(result.success).toBe(false);
        if (!result.success) {
            const fields = result.error.issues.map((i) => i.path[0]);
            expect(fields).toContain("nonce");
        }
    });
    it("accepts a 0x-prefixed hex nonce", () => {
        const result = sweepRequestSchema.safeParse({ ...validSweep, nonce: "0x1a" });
        expect(result.success).toBe(true);
    });
});
describe("withdrawRequestSchema", () => {
    it("accepts a fully valid withdraw request", () => {
        const result = withdrawRequestSchema.safeParse(validWithdraw);
        expect(result.success).toBe(true);
    });
    it("rejects when a required field is missing", () => {
        const { blockNumber: _omitted, ...missingBlockNumber } = validWithdraw;
        const result = withdrawRequestSchema.safeParse(missingBlockNumber);
        expect(result.success).toBe(false);
        if (!result.success) {
            const fields = result.error.issues.map((i) => i.path[0]);
            expect(fields).toContain("blockNumber");
        }
    });
    it("rejects a negative blockNumber", () => {
        const result = withdrawRequestSchema.safeParse({ ...validWithdraw, blockNumber: -1 });
        expect(result.success).toBe(false);
        if (!result.success) {
            const fields = result.error.issues.map((i) => i.path[0]);
            expect(fields).toContain("blockNumber");
        }
    });
    it("rejects a zero blockNumber", () => {
        const result = withdrawRequestSchema.safeParse({ ...validWithdraw, blockNumber: 0 });
        expect(result.success).toBe(false);
    });
    it("rejects a non-integer blockNumber", () => {
        const result = withdrawRequestSchema.safeParse({ ...validWithdraw, blockNumber: 1.5 });
        expect(result.success).toBe(false);
    });
    it("rejects an amount that is not parseable to bigint", () => {
        const result = withdrawRequestSchema.safeParse({ ...validWithdraw, amount: "1e18" });
        expect(result.success).toBe(false);
        if (!result.success) {
            const fields = result.error.issues.map((i) => i.path[0]);
            expect(fields).toContain("amount");
        }
    });
    it("rejects an invalid Ethereum recipient address", () => {
        const result = withdrawRequestSchema.safeParse({
            ...validWithdraw,
            recipient: "not-an-address",
        });
        expect(result.success).toBe(false);
        if (!result.success) {
            const fields = result.error.issues.map((i) => i.path[0]);
            expect(fields).toContain("recipient");
        }
    });
    it("rejects a malformed l2TxHash (no 0x prefix)", () => {
        const result = withdrawRequestSchema.safeParse({
            ...validWithdraw,
            l2TxHash: "badhash",
        });
        expect(result.success).toBe(false);
    });
    it("strips extra fields", () => {
        const withExtra = { ...validWithdraw, unexpected: true };
        const result = withdrawRequestSchema.safeParse(withExtra);
        expect(result.success).toBe(true);
        if (result.success) {
            expect("unexpected" in result.data).toBe(false);
        }
    });
});
// ── Middleware integration tests (supertest) ──────────────────────────────────
function buildTestApp(route, schema) {
    const app = express();
    app.use(express.json());
    app.post(route, validateRequest(schema), (_req, res) => {
        res.json({ ok: true, body: _req.body });
    });
    return app;
}
describe("validateRequest middleware — /sweep", () => {
    const app = buildTestApp("/sweep", sweepRequestSchema);
    it("passes a valid sweep request to the handler and returns the validated body", async () => {
        const res = await request(app).post("/sweep").send(validSweep);
        expect(res.status).toBe(200);
        expect(res.body.ok).toBe(true);
        // nonce was sent as "42" and should be unchanged
        expect(res.body.body.nonce).toBe("42");
    });
    it("returns 400 with details when a required field is missing", async () => {
        const { salt: _omitted, ...body } = validSweep;
        const res = await request(app).post("/sweep").send(body);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe("Validation failed");
        expect(Array.isArray(res.body.details)).toBe(true);
        const fields = res.body.details.map((d) => d.field);
        expect(fields).toContain("salt");
    });
    it("returns 400 for malformed hex (no 0x prefix)", async () => {
        const res = await request(app)
            .post("/sweep")
            .send({ ...validSweep, recipientHash: "badhex" });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe("Validation failed");
        const fields = res.body.details.map((d) => d.field);
        expect(fields).toContain("recipientHash");
    });
    it("returns 400 for an invalid Ethereum address", async () => {
        const res = await request(app)
            .post("/sweep")
            .send({ ...validSweep, refundAddress: "0xinvalid" });
        expect(res.status).toBe(400);
        const fields = res.body.details.map((d) => d.field);
        expect(fields).toContain("refundAddress");
    });
    it("defaults nonce to '0' and reaches the handler when nonce is omitted", async () => {
        const { nonce: _omitted, ...body } = validSweep;
        const res = await request(app).post("/sweep").send(body);
        expect(res.status).toBe(200);
        expect(res.body.body.nonce).toBe("0");
    });
});
describe("validateRequest middleware — /withdraw", () => {
    const app = buildTestApp("/withdraw", withdrawRequestSchema);
    it("passes a valid withdraw request to the handler", async () => {
        const res = await request(app).post("/withdraw").send(validWithdraw);
        expect(res.status).toBe(200);
        expect(res.body.ok).toBe(true);
    });
    it("returns 400 with details when a required field is missing", async () => {
        const { l2TxHash: _omitted, ...body } = validWithdraw;
        const res = await request(app).post("/withdraw").send(body);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe("Validation failed");
        const fields = res.body.details.map((d) => d.field);
        expect(fields).toContain("l2TxHash");
    });
    it("returns 400 for a negative blockNumber", async () => {
        const res = await request(app)
            .post("/withdraw")
            .send({ ...validWithdraw, blockNumber: -5 });
        expect(res.status).toBe(400);
        const fields = res.body.details.map((d) => d.field);
        expect(fields).toContain("blockNumber");
    });
    it("returns 400 for a malformed l2TxHash", async () => {
        const res = await request(app)
            .post("/withdraw")
            .send({ ...validWithdraw, l2TxHash: "xyz" });
        expect(res.status).toBe(400);
        const fields = res.body.details.map((d) => d.field);
        expect(fields).toContain("l2TxHash");
    });
    it("returns 400 for an invalid recipient address", async () => {
        const res = await request(app)
            .post("/withdraw")
            .send({ ...validWithdraw, recipient: "0xshort" });
        expect(res.status).toBe(400);
        const fields = res.body.details.map((d) => d.field);
        expect(fields).toContain("recipient");
    });
});
//# sourceMappingURL=validation.test.js.map