import { describe, it, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash } from "@aztec/stdlib/tx"
import {
  verifyFundTransfer,
  buildAztecSendTransfer,
  OFFCHAIN_EVENT_CIPHERTEXT_LEN,
  type VerifiableTransaction,
  type BuildAztecSendTransferArgs,
} from "../../src/xmtp/index.js"
import type { TokenTransferEventMessage } from "../../src/services/TokenService.js"

const TOKEN = "0x0000000000000000000000000000000000000000000000000000000000000beef"
const TX = "0x00" + "ab".repeat(31)

function paddedCiphertext(): Fr[] {
  return Array.from({ length: OFFCHAIN_EVENT_CIPHERTEXT_LEN }, (_, i) => new Fr(BigInt(i + 1)))
}

function sampleEvent(
  overrides: Partial<TokenTransferEventMessage> = {},
): TokenTransferEventMessage {
  return {
    ciphertext: paddedCiphertext(),
    recipient: AztecAddress.fromString(
      "0x00000000000000000000000000000000000000000000000000000000feedface",
    ),
    contractAddress: AztecAddress.fromString(TOKEN),
    txHash: TxHash.fromString(TX),
    anchorBlockTimestamp: 1715000000n,
    blockNumber: 12345,
    ...overrides,
  }
}

function content(overrides: Partial<BuildAztecSendTransferArgs> = {}) {
  return buildAztecSendTransfer({
    senderTag: "alice",
    token: { address: TOKEN, symbol: "USDC", decimals: 6 },
    amountAtomic: "1000000",
    networkId: "aztec-sandbox",
    offchainEvent: sampleEvent(),
    ...overrides,
  })
}

function tx(overrides: Partial<VerifiableTransaction> = {}): VerifiableTransaction {
  return {
    txHash: TX,
    type: "received",
    tokenAddress: TOKEN,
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
      incomingTransactions: [tx({ txHash: TX.toUpperCase() })],
    })
    expect(result.status).toBe("verified")
  })

  it("matches token address case-insensitively — PXE-side uppercase", () => {
    const result = verifyFundTransfer(content(), {
      incomingTransactions: [tx({ tokenAddress: TOKEN.toUpperCase() })],
    })
    expect(result.status).toBe("verified")
  })

  it("picks the matching tx even when the PXE has other transactions", () => {
    const result = verifyFundTransfer(content(), {
      incomingTransactions: [
        tx({ txHash: "0x00" + "11".repeat(31) }),
        tx({ txHash: "0x00" + "22".repeat(31), amountAtomic: "500000" }),
        tx(), // the one that matches
      ],
    })
    expect(result.status).toBe("verified")
  })
})

describe("verifyFundTransfer — unverified", () => {
  it("returns unverified when the content has no offchainEvent (no txHash anchor)", () => {
    const result = verifyFundTransfer(content({ offchainEvent: undefined }), {
      incomingTransactions: [tx()],
    })
    expect(result.status).toBe("unverified")
    expect(result.reason).toMatch(/no offchain event/i)
  })

  it("returns unverified when the referenced tx is not in the PXE", () => {
    const result = verifyFundTransfer(
      content({
        offchainEvent: sampleEvent({ txHash: TxHash.fromString("0x00" + "11".repeat(31)) }),
      }),
      { incomingTransactions: [tx()] },
    )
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
        tx({
          tokenAddress: "0x0000000000000000000000000000000000000000000000000000000000000dead",
        }),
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
