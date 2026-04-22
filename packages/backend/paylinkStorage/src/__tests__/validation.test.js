import { describe, it, expect } from "vitest";
import { hashSchema, encryptedDataSchema, storePaylinkSchema, getPaylinkParamsSchema, } from "../validation/schemas.js";
import { ZodError } from "zod";
describe("Validation Schemas", () => {
    describe("hashSchema", () => {
        it("should accept valid 28-character hex hash", () => {
            const validHash = "a1b2c3d4e5f6789012345678abcd";
            const result = hashSchema.parse(validHash);
            expect(result).toBe(validHash.toLowerCase());
        });
        it("should normalize hash to lowercase", () => {
            const upperHash = "A1B2C3D4E5F6789012345678ABCD";
            const result = hashSchema.parse(upperHash);
            expect(result).toBe(upperHash.toLowerCase());
        });
        it("should reject hash that is too short", () => {
            const shortHash = "a1b2c3d4e5f67890123456";
            expect(() => hashSchema.parse(shortHash)).toThrow(ZodError);
            expect(() => hashSchema.parse(shortHash)).toThrow(/must be exactly 28/);
        });
        it("should reject hash that is too long", () => {
            const longHash = "a1b2c3d4e5f678901234567890";
            expect(() => hashSchema.parse(longHash)).toThrow(ZodError);
            expect(() => hashSchema.parse(longHash)).toThrow(/must be exactly 28/);
        });
        it("should reject hash with non-hex characters", () => {
            const invalidHash = "g1h2i3j4k5l6m7n8o9p0q1r2";
            expect(() => hashSchema.parse(invalidHash)).toThrow(ZodError);
            expect(() => hashSchema.parse(invalidHash)).toThrow(/hexadecimal/);
        });
        it("should reject hash with special characters", () => {
            const invalidHash = "a1b2c3d4e5f6789012345678@#$!";
            expect(() => hashSchema.parse(invalidHash)).toThrow(ZodError);
        });
        it("should reject empty string", () => {
            expect(() => hashSchema.parse("")).toThrow(ZodError);
        });
        it("should reject non-string values", () => {
            expect(() => hashSchema.parse(123)).toThrow(ZodError);
            expect(() => hashSchema.parse(null)).toThrow(ZodError);
            expect(() => hashSchema.parse(undefined)).toThrow(ZodError);
            expect(() => hashSchema.parse({})).toThrow(ZodError);
        });
    });
    describe("encryptedDataSchema", () => {
        // Helper to create valid base64 of specific byte length
        const createBase64 = (byteLength) => {
            return Buffer.from("A".repeat(byteLength)).toString("base64");
        };
        it("should accept valid base64 encrypted data (minimum size)", () => {
            // 17 bytes = 24 base64 chars (minimum: 16 byte IV + 1 byte ciphertext)
            const validData = createBase64(17);
            const result = encryptedDataSchema.parse(validData);
            expect(result).toBe(validData);
        });
        it("should accept valid base64 encrypted data (typical size)", () => {
            // 100 bytes of encrypted data
            const validData = createBase64(100);
            const result = encryptedDataSchema.parse(validData);
            expect(result).toBe(validData);
        });
        it("should accept base64 with padding", () => {
            const validData = createBase64(17); // 17 bytes: 16 byte IV + 1 byte ciphertext
            const result = encryptedDataSchema.parse(validData);
            expect(result).toBe(validData);
        });
        it("should reject data that is too short (less than 17 bytes)", () => {
            const tooShort = createBase64(16); // Only IV, no ciphertext
            expect(() => encryptedDataSchema.parse(tooShort)).toThrow(ZodError);
            expect(() => encryptedDataSchema.parse(tooShort)).toThrow(/too short/);
        });
        it("should reject data that exceeds 1MB", () => {
            const tooLarge = "A".repeat(1000001);
            expect(() => encryptedDataSchema.parse(tooLarge)).toThrow(ZodError);
            expect(() => encryptedDataSchema.parse(tooLarge)).toThrow(/maximum size/);
        });
        it("should reject invalid base64 characters", () => {
            const invalid = "AAAAAAAAAAAAAAAAAAA@@@##";
            expect(() => encryptedDataSchema.parse(invalid)).toThrow(ZodError);
            expect(() => encryptedDataSchema.parse(invalid)).toThrow(/valid base64/);
        });
        it("should reject base64 with invalid padding", () => {
            const invalidPadding = "AAAAAAAAAAAAAAAAAAA"; // Not multiple of 4
            expect(() => encryptedDataSchema.parse(invalidPadding)).toThrow(ZodError);
            expect(() => encryptedDataSchema.parse(invalidPadding)).toThrow(/padding/);
        });
        it("should reject empty string", () => {
            expect(() => encryptedDataSchema.parse("")).toThrow(ZodError);
        });
        it("should reject non-string values", () => {
            expect(() => encryptedDataSchema.parse(123)).toThrow(ZodError);
            expect(() => encryptedDataSchema.parse(null)).toThrow(ZodError);
            expect(() => encryptedDataSchema.parse(undefined)).toThrow(ZodError);
            expect(() => encryptedDataSchema.parse({})).toThrow(ZodError);
        });
    });
    describe("storePaylinkSchema", () => {
        const validHash = "a1b2c3d4e5f6789012345678abcd";
        const validEncryptedData = Buffer.from("A".repeat(50)).toString("base64");
        it("should accept valid store paylink request", () => {
            const validRequest = {
                hash: validHash,
                encryptedData: validEncryptedData,
            };
            const result = storePaylinkSchema.parse(validRequest);
            expect(result).toEqual({
                hash: validHash.toLowerCase(),
                encryptedData: validEncryptedData,
            });
        });
        it("should reject request with invalid hash", () => {
            const invalidRequest = {
                hash: "invalid",
                encryptedData: validEncryptedData,
            };
            expect(() => storePaylinkSchema.parse(invalidRequest)).toThrow(ZodError);
        });
        it("should reject request with invalid encryptedData", () => {
            const invalidRequest = {
                hash: validHash,
                encryptedData: "invalid",
            };
            expect(() => storePaylinkSchema.parse(invalidRequest)).toThrow(ZodError);
        });
        it("should reject request missing hash", () => {
            const invalidRequest = {
                encryptedData: validEncryptedData,
            };
            expect(() => storePaylinkSchema.parse(invalidRequest)).toThrow(ZodError);
        });
        it("should reject request missing encryptedData", () => {
            const invalidRequest = {
                hash: validHash,
            };
            expect(() => storePaylinkSchema.parse(invalidRequest)).toThrow(ZodError);
        });
        it("should reject empty request", () => {
            expect(() => storePaylinkSchema.parse({})).toThrow(ZodError);
        });
    });
    describe("getPaylinkParamsSchema", () => {
        it("should accept valid hash in params", () => {
            const validParams = {
                hash: "a1b2c3d4e5f6789012345678abcd",
            };
            const result = getPaylinkParamsSchema.parse(validParams);
            expect(result.hash).toBe(validParams.hash);
        });
        it("should reject invalid hash in params", () => {
            const invalidParams = {
                hash: "invalid",
            };
            expect(() => getPaylinkParamsSchema.parse(invalidParams)).toThrow(ZodError);
        });
        it("should reject missing hash", () => {
            expect(() => getPaylinkParamsSchema.parse({})).toThrow(ZodError);
        });
    });
});
//# sourceMappingURL=validation.test.js.map