import { vi } from "vitest"

// Mock @aztec/aztec.js subpath exports used by this package
vi.mock("@aztec/aztec.js/account", async () => {
  return {
    Account: class {},
    BaseAccount: class {},
    AccountWithSecretKey: class {},
  }
})

vi.mock("@aztec/aztec.js/fields", async () => {
  return {
    Fr: { fromString: vi.fn((str) => `Fr(${str})`), random: vi.fn(() => "Fr(random)") },
  }
})

vi.mock("@aztec/aztec.js/contracts", async () => {
  return {
    SendInteractionOptions: {},
    DeployOptions: {},
    NO_WAIT: Symbol("NO_WAIT"),
  }
})

vi.mock("@aztec/aztec.js/node", async () => {
  return {
    createAztecNodeClient: vi.fn(),
    AztecNode: {},
  }
})

vi.mock("@aztec/stdlib/aztec-address", async () => {
  return {
    AztecAddress: {
      fromString: vi.fn((str) => ({ toString: () => str })),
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
