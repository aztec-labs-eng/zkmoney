import { describe, it, expect } from "vitest"
import {
  verifyFundTransfer,
  buildAztecFundTransfer,
  type VerifiableTransaction,
  type BuildAztecFundTransferArgs,
} from "../../src/xmtp/index.js"

function content(overrides: Partial<BuildAztecFundTransferArgs> = {}) {
  return buildAztecFundTransfer({
    senderTag: "alice",
    noteHash: "0xabcdef0123456789",
    token: {
      address: "0x0000000000000000000000000000000000000000000000000000000000000beef",
      symbol: "USDC",
      decimals: 6,
    },
    amountAtomic: "1000000",
    networkId: "aztec-sandbox",
    ...overrides,
  })
}

function tx(overrides: Partial<VerifiableTransaction> = {}): VerifiableTransaction {
  return {
    txHash: "0xabcdef0123456789",
    type: "received",
    tokenAddress: "0x0000000000000000000000000000000000000000000000000000000000000beef",
    amountAtomic: "1000000",
    ...overrides,
  }
}

describe("verifyFundTransfer — verified", () => {
  it("returns verified when txHash, token, and amount all match a received tx", () => {
    const result = verifyFundTransfer(content(), { incomingTransactions: [tx()] })
    expect(result.status).toBe("verified")
    expect(result.reason).toBeUndefined()
  })

  it("matches tx hash case-insensitively — PXE-side uppercase, content-side lowercase", () => {
    const result = verifyFundTransfer(content(), {
      incomingTransactions: [tx({ txHash: "0xABCDEF0123456789" })],
    })
    expect(result.status).toBe("verified")
  })

  it("matches token address case-insensitively — PXE-side uppercase", () => {
    const result = verifyFundTransfer(content(), {
      incomingTransactions: [
        tx({
          tokenAddress:
            "0x0000000000000000000000000000000000000000000000000000000000000BEEF",
        }),
      ],
    })
    expect(result.status).toBe("verified")
  })

  it("picks the matching tx even when the PXE has other transactions", () => {
    const result = verifyFundTransfer(content(), {
      incomingTransactions: [
        tx({ txHash: "0xdeadbeef" }),
        tx({ txHash: "0xcafef00d", amountAtomic: "500000" }),
        tx(), // the one that matches
      ],
    })
    expect(result.status).toBe("verified")
  })
})

describe("verifyFundTransfer — unverified", () => {
  it("returns unverified when the referenced tx is not in the PXE", () => {
    const result = verifyFundTransfer(content({ noteHash: "0x1111111111111111" }), {
      incomingTransactions: [tx()],
    })
    expect(result.status).toBe("unverified")
    expect(result.reason).toMatch(/tx not seen/i)
  })

  it("returns unverified when the matching tx is outgoing, not incoming", () => {
    const result = verifyFundTransfer(content(), {
      incomingTransactions: [tx({ type: "sent" })],
    })
    expect(result.status).toBe("unverified")
    expect(result.reason).toMatch(/not incoming/i)
  })

  it("returns unverified on token mismatch", () => {
    const result = verifyFundTransfer(content(), {
      incomingTransactions: [
        tx({ tokenAddress: "0x0000000000000000000000000000000000000000000000000000000000000dead" }),
      ],
    })
    expect(result.status).toBe("unverified")
    expect(result.reason).toMatch(/token mismatch/i)
  })

  it("returns unverified on amount mismatch", () => {
    const result = verifyFundTransfer(content({ amountAtomic: "1000000" }), {
      incomingTransactions: [tx({ amountAtomic: "999999" })],
    })
    expect(result.status).toBe("unverified")
    expect(result.reason).toMatch(/amount mismatch/i)
  })

  it("returns unverified when the PXE transaction list is empty", () => {
    const result = verifyFundTransfer(content(), { incomingTransactions: [] })
    expect(result.status).toBe("unverified")
  })
})
