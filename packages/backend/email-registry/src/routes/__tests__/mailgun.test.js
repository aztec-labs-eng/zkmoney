import { describe, it, expect, vi, beforeEach } from "vitest";
import EscrowStore from "../../escrowStore";
import router from "../mailgun";
import { clearRateLimitStore } from "../../utils/mailHelper";
import express from "express";
import request from "supertest";
const EXPECTED_ESCROW_CLASS_ID = "0x0ddf1c242bff5569ca9b18f6614a72695f4dae166cda4ad9b61b64af8b80ff28";
const EXPECTED_TOKEN_CLASS_ID = "0x1d7e0214484f375fd04f15478f20c9274d7ac7d9c3e6ce4efa690743e31cf258";
// Valid test transaction hash (66 characters)
const VALID_TX_HASH = "0x" + "1".repeat(64);
const VALID_SENDER_ADDRESS = "0x" + "1".repeat(64);
const VALID_TOKEN_ADDRESS = "0x" + "2".repeat(64);
// Mock the Aztec Node client
const mockAztecNode = {
    getTxReceipt: vi.fn(),
    getContract: vi.fn(),
};
// Mock the PayToEmailService
vi.mock("@aztec/aztec.js", () => ({
    createAztecNodeClient: () => mockAztecNode,
    TxStatus: {
        SUCCESS: "success",
        PENDING: "pending",
        FAILED: "failed",
    },
    Fr: {
        fromString: (str) => str,
    },
    TxHash: {
        fromString: (str) => ({ toString: () => str }),
    },
    deriveKeys: vi.fn().mockResolvedValue({
        publicKeys: {
            hash: vi.fn().mockReturnValue("mockedPublicKeysHash"),
        },
    }),
    AztecAddress: {
        fromString: (str) => ({ toString: () => str }),
    },
}));
// Mock @aztec/stdlib/keys
vi.mock("@aztec/stdlib/keys", () => ({
    computeAddress: vi.fn().mockResolvedValue("mockedEscrowAddress"),
}));
// Mock the EscrowStore
vi.mock("../../escrowStore", () => ({
    default: {
        hasContractAddress: vi.fn(),
        getEscrowRecord: vi.fn(),
        addEscrowRecord: vi.fn(),
    },
}));
// Mock Mailgun
const mockMailgunClient = {
    messages: {
        create: vi.fn().mockResolvedValue({ id: "test-email-id" }),
    },
};
vi.mock("mailgun.js", () => ({
    default: vi.fn().mockImplementation(() => ({
        client: vi.fn().mockReturnValue(mockMailgunClient),
    })),
}));
// Helper function to clear rate limits
const clearRateLimits = () => {
    clearRateLimitStore();
};
describe("Mailgun Route Security Tests", () => {
    let app;
    beforeEach(() => {
        vi.clearAllMocks();
        clearRateLimits();
        app = express();
        app.use(express.json());
        app.use("/api/mailgun", router);
    });
    it("should reject invalid paylink URL format", async () => {
        const response = await request(app).post("/api/mailgun/send-paylink").send({
            email: "test@example.com",
            paylink: "invalid-url",
            txHash: VALID_TX_HASH,
        });
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "Invalid paylink URL or domain not allowed" });
        expect(mockMailgunClient.messages.create).not.toHaveBeenCalled();
    });
    it("should reject missing paylink parameters", async () => {
        const response = await request(app).post("/api/mailgun/send-paylink").send({
            email: "test@example.com",
            paylink: "https://obsidion.xyz/email_payments",
            txHash: VALID_TX_HASH,
        });
        expect(response.status).toBe(400);
        expect(response.body).toEqual({
            error: "Paylink missing required parameters (secret, partial, sender, token)",
        });
        expect(mockMailgunClient.messages.create).not.toHaveBeenCalled();
    });
    it("should reject failed transactions", async () => {
        mockAztecNode.getTxReceipt.mockResolvedValue({
            status: "failed",
        });
        const response = await request(app)
            .post("/api/mailgun/send-paylink")
            .send({
            email: "test@example.com",
            paylink: `https://obsidion.xyz/email_payments?secret=123&partial=456&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
            txHash: VALID_TX_HASH,
        });
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "Transaction not successful, not sending email" });
        expect(mockMailgunClient.messages.create).not.toHaveBeenCalled();
    });
    it("should reject invalid contract class ID", async () => {
        mockAztecNode.getTxReceipt.mockResolvedValue({
            status: "success",
        });
        // Mock all contracts to return valid contracts first (for sender/token validation)
        mockAztecNode.getContract.mockImplementation((address) => {
            const addressStr = address.toString();
            if (addressStr === VALID_SENDER_ADDRESS) {
                return Promise.resolve({
                    currentContractClassId: "0xinvalid", // Invalid sender class ID
                });
            }
            else if (addressStr === VALID_TOKEN_ADDRESS) {
                return Promise.resolve({
                    currentContractClassId: EXPECTED_TOKEN_CLASS_ID,
                });
            }
            else {
                // Escrow contract
                return Promise.resolve({
                    currentContractClassId: "0xinvalid",
                });
            }
        });
        const response = await request(app)
            .post("/api/mailgun/send-paylink")
            .send({
            email: "test@example.com",
            paylink: `https://obsidion.xyz/email_payments?secret=123&partial=456&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
            txHash: VALID_TX_HASH,
        });
        expect(response.status).toBe(400);
        // Should fail on escrow contract validation (happens after sender/token validation)
        expect(response.body.error).toBe("Contract class ID does not match expected class ID");
        expect(mockMailgunClient.messages.create).not.toHaveBeenCalled();
    });
    it("should reject reused contract addresses", async () => {
        mockAztecNode.getTxReceipt.mockResolvedValue({
            status: "success",
        });
        mockAztecNode.getContract.mockImplementation((address) => {
            const addressStr = address.toString();
            if (addressStr === VALID_SENDER_ADDRESS) {
                return Promise.resolve({
                    currentContractClassId: "0xsenderclassid",
                });
            }
            else if (addressStr === VALID_TOKEN_ADDRESS) {
                return Promise.resolve({
                    currentContractClassId: EXPECTED_TOKEN_CLASS_ID,
                });
            }
            else {
                // Escrow contract
                return Promise.resolve({
                    currentContractClassId: EXPECTED_ESCROW_CLASS_ID,
                });
            }
        });
        // Mock EscrowStore to indicate the contract address has been used
        vi.mocked(EscrowStore.hasContractAddress).mockReturnValue(true);
        vi.mocked(EscrowStore.getEscrowRecord).mockReturnValue({
            contractAddress: "0x123",
            txHash: "0x456",
            timestamp: Date.now(),
        });
        const response = await request(app)
            .post("/api/mailgun/send-paylink")
            .send({
            email: "test@example.com",
            paylink: `https://obsidion.xyz/email_payments?secret=123&partial=456&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
            txHash: VALID_TX_HASH,
        });
        expect(response.status).toBe(400);
        expect(response.body).toEqual({
            error: "Contract address already used",
            details: "This contract address was already used in transaction 0x456",
        });
        expect(mockMailgunClient.messages.create).not.toHaveBeenCalled();
    });
    it("should accept valid new contract addresses and send email", async () => {
        mockAztecNode.getTxReceipt.mockResolvedValue({
            status: "success",
        });
        mockAztecNode.getContract.mockImplementation((address) => {
            const addressStr = address.toString();
            if (addressStr === VALID_SENDER_ADDRESS) {
                return Promise.resolve({
                    currentContractClassId: "0xsenderclassid",
                });
            }
            else if (addressStr === VALID_TOKEN_ADDRESS) {
                return Promise.resolve({
                    currentContractClassId: EXPECTED_TOKEN_CLASS_ID,
                });
            }
            else {
                // Escrow contract
                return Promise.resolve({
                    currentContractClassId: EXPECTED_ESCROW_CLASS_ID,
                });
            }
        });
        // Mock EscrowStore to indicate the contract address hasn't been used
        vi.mocked(EscrowStore.hasContractAddress).mockReturnValue(false);
        const response = await request(app)
            .post("/api/mailgun/send-paylink")
            .send({
            email: "test@example.com",
            paylink: `https://obsidion.xyz/email_payments?secret=123&partial=456&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
            txHash: VALID_TX_HASH,
        });
        // Should proceed to send email
        expect(EscrowStore.addEscrowRecord).toHaveBeenCalled();
        expect(mockMailgunClient.messages.create).toHaveBeenCalledWith("mg.obsidion.xyz", expect.objectContaining({
            from: "Obsidion Wallet <postmaster@mg.obsidion.xyz>",
            to: ["test@example.com"],
            subject: "Obsidion Paylink",
        }));
        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            success: true,
            message: "Email sent successfully",
            data: { id: "test-email-id" },
        });
    });
    it("should handle Mailgun API errors gracefully", async () => {
        mockAztecNode.getTxReceipt.mockResolvedValue({
            status: "success",
        });
        mockAztecNode.getContract.mockImplementation((address) => {
            const addressStr = address.toString();
            if (addressStr === VALID_SENDER_ADDRESS) {
                return Promise.resolve({
                    currentContractClassId: "0xsenderclassid",
                });
            }
            else if (addressStr === VALID_TOKEN_ADDRESS) {
                return Promise.resolve({
                    currentContractClassId: EXPECTED_TOKEN_CLASS_ID,
                });
            }
            else {
                // Escrow contract
                return Promise.resolve({
                    currentContractClassId: EXPECTED_ESCROW_CLASS_ID,
                });
            }
        });
        vi.mocked(EscrowStore.hasContractAddress).mockReturnValue(false);
        // Mock Mailgun API error
        mockMailgunClient.messages.create.mockRejectedValueOnce(new Error("Mailgun API error"));
        const response = await request(app)
            .post("/api/mailgun/send-paylink")
            .send({
            email: "test@example.com",
            paylink: `https://obsidion.xyz/email_payments?secret=123&partial=456&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
            txHash: VALID_TX_HASH,
        });
        expect(response.status).toBe(500);
        expect(response.body).toEqual({
            error: "Failed to send email",
            details: {},
        });
    });
});
describe("Mailgun Route Additional Security Tests", () => {
    let app;
    beforeEach(() => {
        vi.clearAllMocks();
        clearRateLimits();
        app = express();
        app.use(express.json());
        app.use("/api/mailgun", router);
    });
    describe("Input Validation Edge Cases", () => {
        it("should reject invalid email formats", async () => {
            // Test clearly invalid emails that should definitely fail validation
            const clearlyInvalidEmails = [
                "",
                null,
                undefined,
                123,
                {},
                [],
                "not-an-email",
                "@domain.com",
                "user@",
                // Note: "user@domain" might be considered valid by some regex patterns
            ];
            for (const email of clearlyInvalidEmails) {
                const response = await request(app)
                    .post("/api/mailgun/send-paylink")
                    .send({
                    email,
                    paylink: `https://obsidion.xyz/email_payments?secret=${"a".repeat(64)}&partial=${"b".repeat(64)}&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                    txHash: VALID_TX_HASH,
                });
                expect(response.status).toBe(400);
                // The actual error message depends on which validation fails first
                expect(["Email, paylink, and txHash are required", "Invalid email format"]).toContain(response.body.error);
            }
            // Clear rate limits before testing injection emails
            clearRateLimits();
            // Test emails with injection attempts
            const injectionEmails = [
                "test@example.com\nBcc: attacker@evil.com",
                "test@example.com\r\nTo: victim@target.com",
            ];
            for (const email of injectionEmails) {
                const response = await request(app)
                    .post("/api/mailgun/send-paylink")
                    .send({
                    email,
                    paylink: `https://obsidion.xyz/email_payments?secret=${"a".repeat(64)}&partial=${"b".repeat(64)}&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                    txHash: VALID_TX_HASH,
                });
                expect(response.status).toBe(400);
                expect(response.body.error).toBe("Invalid email format");
            }
        });
        it("should reject malformed transaction hashes", async () => {
            const invalidTxHashes = [
                "invalid-hash",
                "0x", // too short
                "0x" + "a".repeat(65), // too long
                "not-hex",
                "",
                null,
                undefined,
                123,
                {},
                [],
            ];
            mockAztecNode.getTxReceipt.mockRejectedValue(new Error("Invalid transaction hash"));
            for (const txHash of invalidTxHashes) {
                const response = await request(app)
                    .post("/api/mailgun/send-paylink")
                    .send({
                    email: "test@obsidion.xyz",
                    paylink: `https://obsidion.xyz/email_payments?secret=123&partial=456&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                    txHash,
                });
                expect(response.status).toBe(400);
                // Should fail on transaction hash validation first
                expect([
                    "Email, paylink, and txHash are required",
                    "Invalid transaction hash format",
                ]).toContain(response.body.error);
            }
        });
        it("should reject oversized payloads", async () => {
            const largeString = "a".repeat(10000);
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: largeString + "@example.com",
                paylink: "https://example.com/email_payments?secret=" + largeString + "&partial=456",
                txHash: "0x123",
            });
            expect(response.status).toBe(400);
        });
        it("should reject paylinks with malicious URLs", async () => {
            const maliciousUrls = [
                "javascript:alert('xss')",
                "data:text/html,<script>alert('xss')</script>",
                "file:///etc/passwd",
                "ftp://malicious.com/payload",
                "https://malicious.com/phishing?secret=123&partial=456",
            ];
            for (const paylink of maliciousUrls) {
                const response = await request(app).post("/api/mailgun/send-paylink").send({
                    email: "test@example.com",
                    paylink,
                    txHash: "0x123",
                });
                // Should either reject invalid URL format or validate domain
                expect([400, 500]).toContain(response.status);
            }
        });
    });
    describe("Transaction Security Edge Cases", () => {
        it("should handle PENDING transactions securely", async () => {
            mockAztecNode.getTxReceipt.mockResolvedValue({
                status: "pending",
            });
            mockAztecNode.getContract.mockImplementation((address) => {
                const addressStr = address.toString();
                if (addressStr === VALID_SENDER_ADDRESS) {
                    return Promise.resolve({
                        currentContractClassId: "0xsenderclassid",
                    });
                }
                else if (addressStr === VALID_TOKEN_ADDRESS) {
                    return Promise.resolve({
                        currentContractClassId: EXPECTED_TOKEN_CLASS_ID,
                    });
                }
                else {
                    // Escrow contract
                    return Promise.resolve({
                        currentContractClassId: EXPECTED_ESCROW_CLASS_ID,
                    });
                }
            });
            vi.mocked(EscrowStore.hasContractAddress).mockReturnValue(false);
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=${"a".repeat(64)}&partial=${"b".repeat(64)}&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            // Should accept PENDING transactions but maybe with different handling
            expect(response.status).toBe(200);
        });
        it("should prevent transaction hash reuse across different requests", async () => {
            mockAztecNode.getTxReceipt.mockResolvedValue({
                status: "success",
            });
            mockAztecNode.getContract.mockImplementation((address) => {
                const addressStr = address.toString();
                if (addressStr === VALID_SENDER_ADDRESS) {
                    return Promise.resolve({
                        currentContractClassId: "0xsenderclassid",
                    });
                }
                else if (addressStr === VALID_TOKEN_ADDRESS) {
                    return Promise.resolve({
                        currentContractClassId: EXPECTED_TOKEN_CLASS_ID,
                    });
                }
                else {
                    // Escrow contract
                    return Promise.resolve({
                        currentContractClassId: EXPECTED_ESCROW_CLASS_ID,
                    });
                }
            });
            vi.mocked(EscrowStore.hasContractAddress).mockReturnValue(false);
            // First request
            const response1 = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test1@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=${"a".repeat(64)}&partial=${"b".repeat(64)}&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            expect(response1.status).toBe(200);
            // Second request with same txHash but different email/paylink
            vi.mocked(EscrowStore.hasContractAddress).mockReturnValue(true);
            vi.mocked(EscrowStore.getEscrowRecord).mockReturnValue({
                contractAddress: "mockedEscrowAddress",
                txHash: VALID_TX_HASH,
                timestamp: Date.now(),
            });
            const response2 = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test2@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=${"c".repeat(64)}&partial=${"d".repeat(64)}&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            expect(response2.status).toBe(400);
            expect(response2.body.error).toBe("Contract address already used");
        });
        it("should handle node connection failures gracefully", async () => {
            mockAztecNode.getTxReceipt.mockRejectedValue(new Error("Node connection failed"));
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=${"a".repeat(64)}&partial=${"b".repeat(64)}&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Invalid transaction hash or transaction not found");
        });
        it("should handle contract not found scenarios", async () => {
            mockAztecNode.getTxReceipt.mockResolvedValue({
                status: "success",
            });
            mockAztecNode.getContract.mockResolvedValue(null);
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=${"a".repeat(64)}&partial=${"b".repeat(64)}&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Sender contract not found");
        });
    });
    describe("Parameter Manipulation Edge Cases", () => {
        it("should reject paylinks with missing secret parameter", async () => {
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?partial=456&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Paylink missing required parameters (secret, partial, sender, token)");
        });
        it("should reject paylinks with missing partial parameter", async () => {
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=123&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Paylink missing required parameters (secret, partial, sender, token)");
        });
        it("should reject paylinks with missing sender parameter", async () => {
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=123&partial=456&token=${VALID_TOKEN_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Paylink missing required parameters (secret, partial, sender, token)");
        });
        it("should reject paylinks with missing token parameter", async () => {
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=123&partial=456&sender=${VALID_SENDER_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Paylink missing required parameters (secret, partial, sender, token)");
        });
        it("should reject paylinks with empty parameters", async () => {
            const response = await request(app).post("/api/mailgun/send-paylink").send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=&partial=&sender=&token=`,
                txHash: VALID_TX_HASH,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Paylink missing required parameters (secret, partial, sender, token)");
        });
        it("should reject invalid sender address format", async () => {
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=${"a".repeat(64)}&partial=${"b".repeat(64)}&sender=invalid&token=${VALID_TOKEN_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Invalid sender address format");
        });
        it("should reject invalid token address format", async () => {
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=${"a".repeat(64)}&partial=${"b".repeat(64)}&sender=${VALID_SENDER_ADDRESS}&token=invalid`,
                txHash: VALID_TX_HASH,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Invalid token address format");
        });
        it("should reject non-existent sender contract", async () => {
            mockAztecNode.getTxReceipt.mockResolvedValue({
                status: "success",
            });
            // Mock sender contract not found
            mockAztecNode.getContract.mockImplementation((address) => {
                const addressStr = address.toString();
                if (addressStr === VALID_SENDER_ADDRESS) {
                    return Promise.resolve(null);
                }
                else if (addressStr === VALID_TOKEN_ADDRESS) {
                    return Promise.resolve({
                        currentContractClassId: EXPECTED_TOKEN_CLASS_ID,
                    });
                }
                else {
                    // Escrow contract
                    return Promise.resolve({
                        currentContractClassId: EXPECTED_ESCROW_CLASS_ID,
                    });
                }
            });
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=${"a".repeat(64)}&partial=${"b".repeat(64)}&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Sender contract not found");
        });
        it("should reject non-existent token contract", async () => {
            mockAztecNode.getTxReceipt.mockResolvedValue({
                status: "success",
            });
            // Mock token contract not found
            mockAztecNode.getContract.mockImplementation((address) => {
                const addressStr = address.toString();
                if (addressStr === VALID_SENDER_ADDRESS) {
                    return Promise.resolve({
                        currentContractClassId: "0xsenderclassid",
                    });
                }
                else if (addressStr === VALID_TOKEN_ADDRESS) {
                    return Promise.resolve(null);
                }
                else {
                    // Escrow contract
                    return Promise.resolve({
                        currentContractClassId: EXPECTED_ESCROW_CLASS_ID,
                    });
                }
            });
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=${"a".repeat(64)}&partial=${"b".repeat(64)}&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Token contract not found");
        });
        it("should handle invalid secret/partial parameter formats", async () => {
            mockAztecNode.getTxReceipt.mockResolvedValue({
                status: "success",
            });
            mockAztecNode.getContract.mockImplementation((address) => {
                const addressStr = address.toString();
                if (addressStr === VALID_SENDER_ADDRESS) {
                    return Promise.resolve({
                        currentContractClassId: "0xsenderclassid",
                    });
                }
                else if (addressStr === VALID_TOKEN_ADDRESS) {
                    return Promise.resolve({
                        currentContractClassId: EXPECTED_TOKEN_CLASS_ID,
                    });
                }
                else {
                    // Escrow contract
                    return Promise.resolve({
                        currentContractClassId: EXPECTED_ESCROW_CLASS_ID,
                    });
                }
            });
            const response = await request(app)
                .post("/api/mailgun/send-paylink")
                .send({
                email: "test@obsidion.xyz",
                paylink: `https://obsidion.xyz/email_payments?secret=invalid&partial=invalid&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                txHash: VALID_TX_HASH,
            });
            expect(response.status).toBe(400);
            expect(response.body.error).toBe("Invalid parameter format in paylink");
        });
    });
    describe("Race Condition and Concurrency Tests", () => {
        it("should handle concurrent requests with same contract address", async () => {
            mockAztecNode.getTxReceipt.mockResolvedValue({
                status: "success",
            });
            mockAztecNode.getContract.mockImplementation((address) => {
                const addressStr = address.toString();
                if (addressStr === VALID_SENDER_ADDRESS) {
                    return Promise.resolve({
                        currentContractClassId: "0xsenderclassid",
                    });
                }
                else if (addressStr === VALID_TOKEN_ADDRESS) {
                    return Promise.resolve({
                        currentContractClassId: EXPECTED_TOKEN_CLASS_ID,
                    });
                }
                else {
                    // Escrow contract
                    return Promise.resolve({
                        currentContractClassId: EXPECTED_ESCROW_CLASS_ID,
                    });
                }
            });
            // First call returns false, second call returns true (simulating race condition)
            vi.mocked(EscrowStore.hasContractAddress).mockReturnValueOnce(false).mockReturnValueOnce(true);
            vi.mocked(EscrowStore.getEscrowRecord).mockReturnValue({
                contractAddress: "mockedEscrowAddress",
                txHash: "0x456",
                timestamp: Date.now(),
            });
            // Make concurrent requests
            const promises = [
                request(app)
                    .post("/api/mailgun/send-paylink")
                    .send({
                    email: "test1@obsidion.xyz",
                    paylink: `https://obsidion.xyz/email_payments?secret=${"a".repeat(64)}&partial=${"b".repeat(64)}&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                    txHash: VALID_TX_HASH,
                }),
                request(app)
                    .post("/api/mailgun/send-paylink")
                    .send({
                    email: "test2@obsidion.xyz",
                    paylink: `https://obsidion.xyz/email_payments?secret=${"c".repeat(64)}&partial=${"d".repeat(64)}&sender=${VALID_SENDER_ADDRESS}&token=${VALID_TOKEN_ADDRESS}`,
                    txHash: VALID_TX_HASH,
                }),
            ];
            const responses = await Promise.all(promises);
            // One should succeed, one should fail
            const statuses = responses.map((r) => r.status);
            expect(statuses).toContain(200);
            expect(statuses).toContain(400);
        });
    });
    describe("Email Security Tests", () => {
        it("should prevent email injection attacks", async () => {
            const maliciousEmails = [
                "test@example.com\nBcc: attacker@evil.com",
                "test@example.com\r\nTo: victim@target.com",
                "test@example.com%0ABcc:attacker@evil.com",
                "test@example.com\nSubject: Malicious Subject",
            ];
            mockAztecNode.getTxReceipt.mockResolvedValue({
                status: "success",
            });
            mockAztecNode.getContract.mockResolvedValue({
                currentContractClassId: EXPECTED_ESCROW_CLASS_ID,
            });
            vi.mocked(EscrowStore.hasContractAddress).mockReturnValue(false);
            for (const email of maliciousEmails) {
                const response = await request(app).post("/api/mailgun/send-paylink").send({
                    email,
                    paylink: "https://example.com/email_payments?secret=123&partial=456",
                    txHash: "0x123",
                });
                // Should either reject the email or sanitize it
                // The current implementation might be vulnerable to this
                if (response.status === 200) {
                    // If it passes, verify that Mailgun was called with sanitized email
                    expect(mockMailgunClient.messages.create).toHaveBeenCalledWith("mg.obsidion.xyz", expect.objectContaining({
                        to: expect.not.arrayContaining([expect.stringContaining("\n")]),
                    }));
                }
            }
        });
    });
});
//# sourceMappingURL=mailgun.test.js.map