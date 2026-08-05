import { vi } from "vitest"
import { AZTEC_NODE_URL } from "@obsidion/core/constants"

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
process.env.AZTEC_NODE_URL = AZTEC_NODE_URL
