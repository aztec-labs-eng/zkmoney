import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import { planSwapOnWithdraw } from "@obsidion/sdk"
import {
  encodeSwapNonceIndex,
  decodeSwapNonceIndex,
  swapEscrowTarget,
} from "../../../src/core/services/bridge/swapEscrowArgs"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { deriveSwapEscrowRecoveryKey, type FieldLike } from "../../../src/oxide/oxideAccountKeys"

const base: WithdrawalRecord = {
  localId: "w1",
  recipient: `0x${"b0".repeat(20)}` as Address,
  recipientProvenance: "saved-recipient",
  amount: "100",
  tokenSymbol: "DAI",
  phase: "swapping",
  startTime: 0,
  swapOutput: "ETH",
  swapEscrow: `0x${"e5".repeat(20)}` as Address,
  swapEscrowFactory: `0x${"fa".repeat(20)}` as Address,
  swapNonce: `0x${"77".repeat(32)}` as Hex,
  swapRecoveryAddress: `0x${"5a".repeat(20)}` as Address,
  swapRelayerTip: "5000000000000000000",
}

describe("swapEscrowTarget", () => {
  it("rebuilds the committed args in struct order from the record", () => {
    expect(swapEscrowTarget(base)).toEqual({
      factory: base.swapEscrowFactory,
      escrow: base.swapEscrow,
      args: {
        route: 2,
        recipient: base.recipient,
        recoveryAddress: base.swapRecoveryAddress,
        relayerTip: 5000000000000000000n,
        nonce: base.swapNonce,
      },
    })
  })

  it("is undefined for a direct withdrawal and for any missing committed value", () => {
    expect(swapEscrowTarget({ ...base, swapOutput: undefined })).toBeUndefined()
    for (const field of [
      "swapEscrow",
      "swapEscrowFactory",
      "swapNonce",
      "swapRecoveryAddress",
      "swapRelayerTip",
    ] as const) {
      expect(swapEscrowTarget({ ...base, [field]: undefined }), field).toBeUndefined()
    }
  })
})

describe("encodeSwapNonceIndex", () => {
  it("is the index left-padded to bytes32 and reads back", () => {
    expect(encodeSwapNonceIndex(0n)).toBe(`0x${"00".repeat(32)}`)
    expect(encodeSwapNonceIndex(258n)).toBe(`0x${"00".repeat(30)}0102`)
    expect(decodeSwapNonceIndex(encodeSwapNonceIndex(258n))).toBe(258n)
  })

  it("reads a random nonce as no index and refuses to encode one", () => {
    expect(decodeSwapNonceIndex(`0x${"77".repeat(32)}`)).toBeUndefined()
    expect(() => encodeSwapNonceIndex(1n << 32n)).toThrow(/out of range/)
    expect(() => encodeSwapNonceIndex(-1n)).toThrow(/out of range/)
  })
})

describe("swap escrow rederivation", () => {
  const SECRET: FieldLike = { toString: () => `0x${"11".repeat(32)}` }
  const factory = `0x${"fa".repeat(20)}` as Address
  const plan = (index: bigint) => {
    const nonce = encodeSwapNonceIndex(index)
    return planSwapOnWithdraw({
      swapEscrowFactory: factory,
      output: "USDC",
      l1Recipient: base.recipient,
      recoveryAddress: deriveSwapEscrowRecoveryKey(SECRET, nonce).address,
      amount: 100n * 10n ** 18n,
      processorTip: 0n,
      proverTip: 0n,
      fpcFundingCut: 0n,
      relayerTip: 5n * 10n ** 18n,
      nonce,
    })
  }

  it("rebuilds a lost record's escrow from the secret, the index, the recipient, and the output", () => {
    const original = plan(3n)
    const record: WithdrawalRecord = {
      ...base,
      swapOutput: "USDC",
      swapEscrow: original.escrow,
      swapEscrowFactory: factory,
      swapNonce: original.escrowArgs.nonce,
      swapRecoveryAddress: original.escrowArgs.recoveryAddress,
    }
    const rebuilt = plan(3n)
    expect(rebuilt.escrow).toBe(record.swapEscrow)
    expect(rebuilt.escrowArgs).toEqual(swapEscrowTarget(record)?.args)
    expect(plan(4n).escrow).not.toBe(record.swapEscrow)
  })
})
