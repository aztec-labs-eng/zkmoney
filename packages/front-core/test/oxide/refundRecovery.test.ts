// The recovery of a bridge's refund from its escrow: refused before any prompt when it cannot land,
// and recorded as recovered from what the escrow logged.
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  encodeRecoveryEscrowRecover,
  recoveryEscrowDigest,
} from "@obsidion/l1-contracts/recovery_escrow.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { bridgeRefundEscrowAddress } from "@obsidion/sdk"
import { getAddress, type Hex } from "viem"
import { bridgeRefundToken } from "../../src/engine/withdrawals/refundEscrow"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { createWithdrawals } from "../../src/engine/withdrawals/withdrawals"
import { RECOVERY_DEADLINE_S } from "../../src/oxide/executorRecovery"
import { runRefundRecovery, type RefundRecoveryDeps } from "../../src/oxide/refundRecovery"

const at = (byte: string) => getAddress(`0x${byte.repeat(20)}`)
const [ACCOUNT, RECIPIENT, TARGET, FACTORY] = [at("ac"), at("0d"), at("7a"), at("fa")]
const L2TX = `0x${"2b".repeat(32)}` as Hex
const HASH = `0x${"7e".repeat(32)}` as Hex
const SIGNATURE = "0x01" as Hex
const NOW = 1_700_000_000n
const recovery = { account: ACCOUNT, salt: new Fr(11n) }

const refundEscrow = {
  factory: FACTORY,
  recoveryCommitment: deriveRecoveryCommitment(
    recovery.salt,
    EthAddress.fromString(ACCOUNT),
  ).toString() as Hex,
}
const ESCROW = bridgeRefundEscrowAddress(refundEscrow)
const bridgeOut = {
  provider: "across" as const,
  chainId: 8453,
  chainName: "Base",
  minReceived: "98000000",
  acrossFee: "250000",
  nonce: `0x${"9c".repeat(32)}` as Hex,
  relayerTip: "1",
  executor: at("e0"),
  refundTo: ESCROW,
  refundEscrow,
  refunded: true as const,
}
const TOKEN = bridgeRefundToken({ swapOutput: "USDC", bridgeOut })!
const RECOVERED = { txHash: HASH, target: TARGET, token: TOKEN, amount: 98_000_000n }

async function makeDeps(given: Partial<RefundRecoveryDeps> = {}) {
  const store = createWithdrawals({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  await store.ready
  const record = {
    localId: "w1",
    networkId: "0xnet",
    l2TxHash: L2TX,
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "98",
    tokenSymbol: "DAI",
    phase: "recoverable",
    startTime: 1_700_000_000_000,
    swapOutput: "USDC",
    bridgeOut,
  } as WithdrawalRecord & { networkId: string }
  await store.create(record)
  const deps = {
    record,
    recovery,
    signAccount: vi.fn(async () => SIGNATURE),
    reader: {
      tokenBalance: vi.fn(async () => 98_000_000n),
      recoveredIn: vi.fn(async () => RECOVERED),
    },
    target: TARGET,
    chainId: 1,
    chainNow: async () => NOW,
    channel: { sendTransaction: vi.fn(async () => HASH), waitForReceipt: vi.fn(async () => true) },
    store,
    ...given,
  } satisfies RefundRecoveryDeps
  return { store, deps, phase: async () => (await store.get("w1"))?.phase }
}

describe("runRefundRecovery", () => {
  it("sends the factory's recover to the target, and records what the escrow logged", async () => {
    const { store, deps } = await makeDeps()
    await expect(runRefundRecovery(deps)).resolves.toEqual(RECOVERED)

    const deadline = NOW + RECOVERY_DEADLINE_S
    const signed = { target: TARGET, token: TOKEN, deadline }
    expect(deps.signAccount).toHaveBeenCalledWith(
      ACCOUNT,
      recoveryEscrowDigest({ escrow: ESCROW, chainId: 1n, ...signed }),
    )
    expect(deps.channel.sendTransaction).toHaveBeenCalledWith(
      FACTORY,
      encodeRecoveryEscrowRecover({
        recoverySalt: recovery.salt.toString(),
        account: ACCOUNT,
        signature: SIGNATURE,
        ...signed,
      }),
    )
    expect(await store.get("w1")).toMatchObject({
      phase: "recovered",
      recoveryTxHash: HASH,
      recoveryTarget: TARGET,
    })
  })

  it.each<[string, Partial<RefundRecoveryDeps>, string]>([
    [
      "an account the escrow does not commit to",
      { recovery: { ...recovery, account: TARGET } },
      "withdraw.recoveryAccountMismatch",
    ],
    [
      "a salt the escrow does not commit to",
      { recovery: { ...recovery, salt: new Fr(12n) } },
      "withdraw.recoveryAccountMismatch",
    ],
    [
      "an escrow another recovery emptied",
      { reader: { tokenBalance: async () => 0n, recoveredIn: async () => undefined } },
      "withdraw.refundRecovered",
    ],
  ])("refuses %s before any signature", async (_, given, code) => {
    const { deps, phase } = await makeDeps(given)
    await expect(runRefundRecovery(deps)).rejects.toMatchObject({ code })
    expect(deps.signAccount).not.toHaveBeenCalled()
    expect(deps.channel.sendTransaction).not.toHaveBeenCalled()
    expect(await phase()).toBe("recoverable")
  })

  it("leaves the record alone when the transaction reverts", async () => {
    const channel = { sendTransaction: async () => HASH, waitForReceipt: async () => false }
    const { deps, phase } = await makeDeps({ channel })
    await expect(runRefundRecovery(deps)).rejects.toMatchObject({ code: "tx.failed" })
    expect(await phase()).toBe("recoverable")
  })
})
