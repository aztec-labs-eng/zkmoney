/**
 * The two exits from a stake escrow nobody is running: run it yourself (`factory.deployAndExecute`, the tip comes back
 * to you) or recover the DAI (`recoverERC20`, to an address you name), signed by the wallet's Oxide account.
 */
import type { Address, Hex } from "viem"
import { buildStakeEscrowRecoverCall, buildStakeEscrowRunCall } from "@obsidion/sdk"
import { logger } from "src/utils/logger"
import { stakeEscrowArgsOf } from "../core/services/bridge/swapEscrowArgs"
import type { WithdrawalRecord } from "../core/services/bridge/types"
import {
  requireFunded,
  signEscrowRecovery,
  type SwapEscrowExitDeps,
  type SwapEscrowRecoveryDeps,
} from "./swapEscrowRecovery"

const ALREADY_RAN = "This stake has already run. The record will update shortly."

function requireStake(record: WithdrawalRecord) {
  if (!record.stakeMove) throw new Error("This withdrawal is not a stake.")
  return { stake: record.stakeMove, args: stakeEscrowArgsOf(record.stakeMove) }
}

async function sendAndConfirm(
  deps: Pick<SwapEscrowExitDeps, "channel">,
  to: Address,
  data: Hex,
  what: string,
) {
  const hash = await deps.channel.sendTransaction(to, data)
  logger.log(`[stakeEscrow] ${what} tx ${hash} sent — awaiting receipt`)
  if (!(await deps.channel.waitForReceipt(hash)))
    throw new Error(`${what} transaction ${hash} reverted`)
  return hash
}

const recordKey = (record: WithdrawalRecord) => record.l2TxHash ?? record.localId

export async function runStakeEscrowExecute(deps: SwapEscrowExitDeps): Promise<Hex> {
  const { record } = deps
  const { stake, args } = requireStake(record)
  await requireFunded(deps, stake.escrow, ALREADY_RAN)
  const call = buildStakeEscrowRunCall(stake.factory, args)
  const hash = await sendAndConfirm(deps, call.to, call.data, "stake")
  await deps.store.patch(recordKey(record), {
    phase: "done",
    swapExecuteTxHash: hash,
    reorgEpoch: record.reorgEpoch,
  })
  return hash
}

export async function runStakeEscrowRecovery(deps: SwapEscrowRecoveryDeps): Promise<Hex> {
  const { record, recovery } = deps
  const { stake, args } = requireStake(record)
  const signed = await signEscrowRecovery(deps, stake.escrow, stake.recoveryCommitment, {
    owner: "stake",
    ran: ALREADY_RAN,
  })
  const call = buildStakeEscrowRecoverCall({
    deployed: await deps.reader.isDeployed(stake.escrow),
    factory: stake.factory,
    escrow: stake.escrow,
    args,
    recovery,
    target: deps.target,
    token: deps.dai,
    ...signed,
  })
  const hash = await sendAndConfirm(deps, call.to, call.data, "recovery")
  await deps.store.patch(recordKey(record), {
    phase: "recovered",
    recoveryTxHash: hash,
    recoveryTarget: deps.target,
    reorgEpoch: record.reorgEpoch,
  })
  return hash
}
