import { vi } from "vitest";
// Mock @aztec/aztec.js subpath exports
vi.mock("@aztec/aztec.js/keys", async () => {
    return {
        deriveKeys: vi.fn().mockResolvedValue({ publicKeys: "mockedPublicKeys" }),
    };
});
vi.mock("@aztec/aztec.js/fields", async () => {
    return {
        Fr: { fromString: vi.fn((str) => `Fr(${str})`), random: vi.fn(() => "Fr(random)") },
    };
});
vi.mock("@aztec/aztec.js/tx", async () => {
    return {
        TxHash: { fromString: vi.fn((str) => ({ toString: () => str })) },
        TxStatus: {
            SUCCESS: "success",
            PENDING: "pending",
            FAILED: "failed",
            MINED: "mined",
            DROPPED: "dropped",
        },
    };
});
vi.mock("@aztec/aztec.js/node", async () => {
    return {
        createAztecNodeClient: vi.fn(),
        AztecNode: {},
    };
});
vi.mock("@aztec/aztec.js/addresses", async () => {
    return {
        AztecAddress: {
            fromString: vi.fn((str) => ({ toString: () => str })),
        },
    };
});
// Mock environment variables
process.env.MAILGUN_API_KEY = "test-api-key";
process.env.AZTEC_NODE_URL = "http://localhost:8080";
// Mock Aztec Node client
vi.mock("@aztec/aztec-node", () => {
    return {
        createAztecNodeRpcClient: vi.fn().mockReturnValue({
            getTxReceipt: vi.fn(),
            getContract: vi.fn(),
        }),
        TxStatus: {
            MINED: "mined",
            FAILED: "failed",
            PENDING: "pending",
            DROPPED: "dropped",
        },
        toTxHash: (hash) => hash,
    };
});
//# sourceMappingURL=mail.js.map