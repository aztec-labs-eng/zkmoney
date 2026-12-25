/**
 * The exit of a swapped payout whose swap cannot pay: the payout's recovery account signs the stablecoin
 * withdrawal executor's `recover`, which releases the withdrawal itself and pays its DAI to `target`. Any account can
 * submit it; the connected wallet pays the gas. The signature carries a short deadline, since it is submitted at once.
 */
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { WithdrawArgs } from "@oxide/l1-contracts/oxide_portal.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { decodeStablecoinWithdrawalPayload } from "@obsidion/l1-contracts/stablecoin_withdrawal_executor.js"
import { buildStablecoinWithdrawalRecoverCall, type SwapRecovery } from "@obsidion/sdk"
import { hexToBytes, type Address, type Hex } from "viem"
import { logger } from "../utils/logger"
import { WalletError } from "../engine/errors"
import type { Database } from "../engine/store/database"
import type { WithdrawalRecord } from "../core/services/bridge/types"
import { withdrawalMessageFacts } from "../engine/withdrawals/withdrawalMessage"
import { burnSeen } from "../engine/withdrawals/withdrawalMessageEvents"
import type { Withdrawals } from "../engine/withdrawals/withdrawals"
import { SWAP_ESCROW_RECOVERY_DEADLINE_S, type SwapEscrowExitChannel } from "./swapEscrowRecovery"

export interface StablecoinPayoutRecoveryDeps {
  record: WithdrawalRecord
  /** The burn's release arguments, from its recovery data. */
  release: () => Promise<WithdrawArgs>
  /** The account and salt the payout's `recoveryCommitment` must open to. */
  recovery: SwapRecovery
  /** The recovery account's signature over `digest`. */
  signAccount: (account: Address, digest: Hex) => Promise<Hex>
  /** Where the DAI goes. */
  target: Address
  chainId: number
  /** Latest L1 block timestamp in seconds: the executor checks the deadline against `block.timestamp`. */
  chainNow: () => Promise<bigint>
  channel: SwapEscrowExitChannel
  /** The database `store` is in. */
  db: Database
  store: Pick<Withdrawals, "apply">
}

/** Send the payout's DAI to `target`, signed by its recovery account. */
export async function runStablecoinPayoutRecovery(
  deps: StablecoinPayoutRecoveryDeps,
): Promise<Hex> {
  const { record, recovery } = deps
  const executor = record.deployment?.executor
  if (!record.stablecoinPayout || !executor) {
    throw new WalletError("invariant", `${record.localId} is not a stablecoin payout`)
  }
  const release = await deps.release()
  const { recoveryCommitment } = decodeStablecoinWithdrawalPayload(
    Buffer.from(hexToBytes(release.userPayload)),
  )
  const opens = deriveRecoveryCommitment(recovery.salt, EthAddress.fromString(recovery.account))
  if (opens.toString().toLowerCase() !== recoveryCommitment.toLowerCase()) {
    throw new WalletError("withdraw.recoveryAccountMismatch", record.localId)
  }
  const call = await buildStablecoinWithdrawalRecoverCall({
    executor: executor as Address,
    chainId: BigInt(deps.chainId),
    release,
    recoverySalt: recovery.salt.toString() as Hex,
    account: recovery.account,
    sign: (digest) => deps.signAccount(recovery.account, digest),
    recipient: deps.target,
    deadline: (await deps.chainNow()) + SWAP_ESCROW_RECOVERY_DEADLINE_S,
  })
  logger.log(`[stablecoinPayout] recovering ${record.localId} → ${deps.target.slice(0, 10)}…`)
  const hash = await deps.channel.sendTransaction(call.to, call.data)
  if (!(await deps.channel.waitForReceipt(hash))) {
    throw new WalletError("tx.failed", `recovery transaction ${hash} reverted`)
  }
  const key = record.l2TxHash ?? record.localId
  const { withdrawalId } = withdrawalMessageFacts(record)
  const released = { type: "messageReleased", withdrawalId, ...burnSeen(record) } as const
  const fields = {
    phase: "recovered",
    recoveryTxHash: hash,
    recoveryTarget: deps.target,
    reorgEpoch: record.reorgEpoch,
  } as const
  // The receipt says both, so they commit together. Only a record settled meanwhile refuses the
  // second, and its message is released already.
  await deps.db.write(async (w) => {
    if (await deps.store.apply(key, released, w))
      await deps.store.apply(key, { type: "patch", fields }, w)
  })
  return hash
}
