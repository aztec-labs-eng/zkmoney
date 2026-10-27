import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { encodeMultiStepPayload } from "@oxide/l1-contracts/multi_step_executor.js"
import { assertWalletWithdrawals, type WithdrawOperation } from "../../src/oxide/plainWithdrawal.js"

const executor = EthAddress.fromString(`0x${"5f".repeat(20)}`)
const recipient = `0x${"77".repeat(20)}` as const

function multiStepWithdrawal(relayerTip: bigint, transfer: bigint): WithdrawOperation {
  return {
    kind: "withdraw",
    from: AztecAddress.fromBigIntUnsafe(1n),
    executor,
    userPayload: encodeMultiStepPayload({
      relayerTip,
      recoveryCommitment: `0x${"01".repeat(32)}`,
      remainderRecipient: recipient,
      transfers: transfer ? [{ amount: transfer, recipient }] : [],
      steps: [],
    }),
    amount: 100n,
    proverTip: 0n,
    finalizationRequestBroadcastParams: {} as never,
  }
}

describe("assertWalletWithdrawals", () => {
  it("reads a multi-step executor's payload, and refuses a tip and transfers the release cannot pay", () => {
    const context = { executor, fee: 10n, multiStep: true }

    expect(() => assertWalletWithdrawals([multiStepWithdrawal(40n, 50n)], context)).not.toThrow()
    expect(() => assertWalletWithdrawals([multiStepWithdrawal(40n, 51n)], context)).toThrow()
  })
})
