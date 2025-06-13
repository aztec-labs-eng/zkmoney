import { vi } from "vitest"

// Mock @aztec/aztec.js with all expected exports
vi.mock("@aztec/aztec.js", async () => {
  return {
    deriveKeys: vi.fn().mockResolvedValue({ publicKeys: "mockedPublicKeys" }),
    computeAddress: vi.fn().mockResolvedValue("mockedEscrowAddress"),
    Fr: { fromString: vi.fn((str) => `Fr(${str})`), random: vi.fn(() => "Fr(random)") },
    TxHash: { fromString: vi.fn((str) => ({ toString: () => str })) },
    TxStatus: {
      SUCCESS: "success",
      PENDING: "pending",
      FAILED: "failed",
      MINED: "mined",
      DROPPED: "dropped",
    },
  }
})

// Mock environment variables
process.env.MAILGUN_API_KEY = "test-api-key"
process.env.AZTEC_NODE_URL = "http://localhost:8080"

// Mock Mailgun client
vi.mock("mailgun.js", () => {
  return {
    Mailgun: class {
      constructor() {}
      client = () => ({
        messages: {
          create: vi.fn().mockResolvedValue({ id: "test-email-id" }),
        },
      })
    },
  }
})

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
    toTxHash: (hash: string) => hash,
  }
})
