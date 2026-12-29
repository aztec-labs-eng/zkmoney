/**
 * The user's two exits from a withdrawal's escrow (a swap or a bridge-out) nobody is relaying, over
 * an injected L1 submission channel (any EOA can submit; the connected wallet pays gas):
 *
 *   - run it themselves: the factory's `deployAndExecute(args)`, which pays them the tip;
 *   - recover what it holds: the recovery account signs the escrow's `recoverERC20` through
 *     ERC-1271, failing closed unless the account and salt open the committed
 *     `recoveryCommitment`, and the token goes to `target` — deploying the clone first when it has
 *     no code, in the same transaction. The signature carries a short deadline: it is submitted at once, and past the
 *     deadline it can no longer divert DAI that reaches the escrow later. The refund of an executor's bridge-out waits
 *     in a `RecoveryEscrow`, which has no run: its factory's `recover` deploys and empties it in one call, and its
 *     signature covers no nonce.
 *
 * Both write the record on confirmation, from what their tx logged: a run that logged no run writes
 * nothing, and a recovery that a run after the release beat leaves the record the run's. Pure over
 * injected collaborators so the sequence is testable without a wallet or RPC.
 */

import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { Address, Hex } from "viem"
import { escrowERC20RecoveryDigest } from "@obsidion/l1-contracts/escrow.js"
import {
  encodeRecoveryEscrowRecover,
  recoveryEscrowDigest,
} from "@obsidion/l1-contracts/recovery_escrow.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import {
  loggedBefore,
  type SwapEscrowCall,
  type SwapEscrowReader,
  type SwapEscrowRecovery,
  type SwapRecovery,
  type WithdrawalFinalizationReader,
} from "@obsidion/sdk"
import { logger } from "../utils/logger"
import { WalletError } from "../engine/errors"

import {
  escrowHeldToken,
  escrowLeg,
  escrowRecoverCall,
  escrowRelease,
  escrowRunCall,
  isBridgeRefund,
  refundEscrow,
  type EscrowLeg,
  type RefundEscrow,
} from "../core/services/bridge/escrowLeg"
import type { WithdrawalRecord } from "../core/services/bridge/types"
import type { Withdrawals } from "../engine/withdrawals/withdrawals"

/** How long a recovery signature stays valid after signing, in chain seconds. */
export const SWAP_ESCROW_RECOVERY_DEADLINE_S = 60n * 60n

/** Who the transaction pays and how it reaches L1. */
export interface SwapEscrowExitChannel {
  sendTransaction: (to: Address, data: Hex) => Promise<Hex>
  /** False on a reverted transaction. */
  waitForReceipt: (hash: Hex) => Promise<boolean>
}

export interface SwapEscrowExitDeps {
  record: WithdrawalRecord
  channel: SwapEscrowExitChannel
  reader: Pick<SwapEscrowReader, "tokenBalance" | "isDeployed" | "executedLog" | "logsIn">
  /** Reads where the release logged when the record does not keep it yet. */
  finalization?: Pick<WithdrawalFinalizationReader, "releaseIn">
  store: Pick<Withdrawals, "apply">
}

export interface SwapEscrowRecoveryDeps extends SwapEscrowExitDeps {
  /** The account and salt the escrow's `recoveryCommitment` must open to. */
  recovery: SwapRecovery
  /** The recovery account's ERC-1271 signature over `digest`. */
  signAccount: (account: Address, digest: Hex) => Promise<Hex>
  /** Where the recovered token goes. */
  target: Address
  /** The withdrawn token (`tuple.token`). */
  dai: Address
  chainId: number
  /** Injectable for tests; defaults to crypto.getRandomValues. */
  makeNonce?: () => Uint8Array
  /** Latest L1 block timestamp in seconds: the escrow checks the deadline against `block.timestamp`. */
  chainNow: () => Promise<bigint>
}

/** The record's escrow leg; a record that cannot rebuild it is refused. */
function requireLeg(record: WithdrawalRecord) {
  const leg = escrowLeg(record)
  if (!leg) throw new WalletError("withdraw.escrowUnstored", recordKey(record))
  return leg
}

/**
 * Guard against an escrow that holds no more than `floor` of `token`: `deployAndExecute` no-ops on
 * a balance its tip uses up and `recoverERC20` reverts on none, either way costing the user a wallet
 * prompt for nothing.
 */
export async function requireFunded(
  deps: { reader: Pick<SwapEscrowReader, "tokenBalance"> },
  escrow: Address,
  token: Address,
  ran = "This swap has already completed. The record will update shortly.",
  floor = 0n,
): Promise<void> {
  if ((await deps.reader.tokenBalance(token, escrow)) <= floor)
    throw new WalletError("withdraw.escrowRan", ran)
}

/**
 * The first run after the record's release, which took what the release paid: what came later is
 * someone else's. The release's place is the record's, else read from its release tx. Without it,
 * the first run in the window counts, so an exit refuses rather than write over a run.
 */
async function releasedRun(
  deps: Pick<SwapEscrowExitDeps, "reader" | "finalization">,
  leg: EscrowLeg,
  record: WithdrawalRecord,
) {
  const { l1TxHash, withdrawalId } = record
  const release =
    escrowRelease(record) ??
    (l1TxHash && withdrawalId
      ? await deps.finalization?.releaseIn?.(l1TxHash, withdrawalId)
      : undefined)
  return deps.reader.executedLog(leg.factory, leg.escrow, release)
}

/** Refuses an escrow that ran after the record's release, before any wallet prompt. */
async function requireUnrun(
  deps: Pick<SwapEscrowExitDeps, "reader" | "finalization">,
  leg: EscrowLeg,
  record: WithdrawalRecord,
): Promise<void> {
  if (await releasedRun(deps, leg, record))
    throw new WalletError("withdraw.escrowRan", recordKey(record))
}

function recordKey(record: WithdrawalRecord): string {
  return record.l2TxHash ?? record.localId
}

/**
 * Run the escrow as the relayer: `factory.deployAndExecute(args)`, tip to the submitter. A
 * bridge-out's run then waits on its bridge's fill.
 */
export async function runSwapEscrowExecute(
  deps: SwapEscrowExitDeps & { dai: Address },
): Promise<Hex> {
  const { record } = deps
  const leg = requireLeg(record)
  await requireFunded(deps, leg.escrow, deps.dai, undefined, leg.relayerTip)
  await requireUnrun(deps, leg, record)
  const call = escrowRunCall(leg)

  logger.log(`[swapEscrow] executing ${leg.escrow.slice(0, 10)}… (awaiting wallet signature)`)
  const hash = await deps.channel.sendTransaction(call.to, call.data)
  logger.log(`[swapEscrow] execute tx ${hash} sent — awaiting receipt`)
  if (!(await deps.channel.waitForReceipt(hash))) {
    throw new WalletError("tx.failed", `swap transaction ${hash} reverted`)
  }
  // A run that finds no more than its tip logs nothing, and one that another run beat took DAI
  // that came later: either way the record is not this tx's.
  const { executed } = await deps.reader.logsIn(hash, leg.factory, leg.escrow)
  const first = executed && (await releasedRun(deps, leg, record))
  if (!executed || (first && first.txHash.toLowerCase() !== executed.txHash.toLowerCase()))
    throw new WalletError("withdraw.escrowRan", recordKey(record))
  await deps.store.apply(recordKey(record), {
    type: "patch",
    fields: {
      phase: leg.kind === "bridge" ? "bridging" : "done",
      swapExecuteTxHash: hash,
      reorgEpoch: record.reorgEpoch,
    },
  })
  logger.log(`[swapEscrow] executed ${leg.escrow.slice(0, 10)}… in tx ${hash}`)
  return hash
}

/** What an escrow recovery is signed with: everything in `SwapEscrowRecoveryDeps` but the record. */
export type EscrowRecoverySigning = Omit<SwapEscrowRecoveryDeps, "record" | "store">

/**
 * The recovery account's signature over the escrow's `recoverERC20` of its `token` to
 * `deps.target`, with the nonce and deadline it covers. Fails closed when the account and salt do
 * not open `recoveryCommitment` (a guaranteed revert) or the escrow holds none of `token`.
 */
export async function signEscrowRecovery(
  deps: Omit<EscrowRecoverySigning, "channel" | "dai" | "reader"> & {
    reader: Pick<SwapEscrowReader, "tokenBalance">
  },
  escrow: Address,
  recoveryCommitment: Hex,
  token: Address,
  /** What the escrow is for, as the refusals name it, and what is said once it has run. */
  copy: { owner: string; ran?: string } = { owner: "withdrawal" },
): Promise<{ signature: Hex; nonce: Hex; deadline: bigint }> {
  const { recovery } = deps
  requireOpens(recovery, recoveryCommitment, escrow, copy.owner)
  await requireFunded(deps, escrow, token, copy.ran)
  const nonceBytes = deps.makeNonce?.() ?? crypto.getRandomValues(new Uint8Array(32))
  const nonce = `0x${Buffer.from(nonceBytes).toString("hex")}` as Hex
  const deadline = (await deps.chainNow()) + SWAP_ESCROW_RECOVERY_DEADLINE_S
  const digest = escrowERC20RecoveryDigest(
    escrow,
    BigInt(deps.chainId),
    deps.target,
    token,
    nonce,
    deadline,
  )
  return { signature: await deps.signAccount(recovery.account, digest), nonce, deadline }
}

/** Whether `recovery`'s account and salt open `recoveryCommitment`. */
export function opensRecoveryCommitment(
  { salt, account }: SwapRecovery,
  recoveryCommitment: Hex,
): boolean {
  const opens = deriveRecoveryCommitment(salt, EthAddress.fromString(account)).toString()
  return opens.toLowerCase() === recoveryCommitment.toLowerCase()
}

/** Refuses a recovery account and salt that do not open `recoveryCommitment`: a guaranteed revert. */
function requireOpens(
  recovery: SwapRecovery,
  recoveryCommitment: Hex,
  escrow: Address,
  owner: string,
): void {
  if (!opensRecoveryCommitment(recovery, recoveryCommitment))
    throw new WalletError("escrow.recoveryAccountMismatch", escrow, { data: { owner } })
}

/** The signed `recover` of a bridge's refund. */
async function refundRecoverCall(
  deps: SwapEscrowRecoveryDeps,
  { factory, escrow, recoveryCommitment, token }: RefundEscrow,
): Promise<SwapEscrowCall> {
  const { recovery, target } = deps
  requireOpens(recovery, recoveryCommitment, escrow, "withdrawal")
  await requireFunded(deps, escrow, token)
  const deadline = (await deps.chainNow()) + SWAP_ESCROW_RECOVERY_DEADLINE_S
  const digest = recoveryEscrowDigest({
    escrow,
    chainId: BigInt(deps.chainId),
    target,
    token,
    deadline,
  })
  const signature = await deps.signAccount(recovery.account, digest)
  const recoverySalt = recovery.salt.toString() as Hex
  const { account } = recovery
  return {
    to: factory,
    data: encodeRecoveryEscrowRecover({
      recoverySalt,
      account,
      signature,
      target,
      token,
      deadline,
    }),
  }
}

/** Sends a recovery and resolves to what the escrow logged. */
async function sendRecovery(
  deps: SwapEscrowRecoveryDeps,
  { factory, escrow }: Pick<EscrowLeg, "factory" | "escrow">,
  call: SwapEscrowCall,
): Promise<SwapEscrowRecovery> {
  const [from, to] = [escrow, deps.target].map((address) => address.slice(0, 10))
  logger.log(`[swapEscrow] recovering ${from}… → ${to}… (awaiting wallet signature)`)
  const hash = await deps.channel.sendTransaction(call.to, call.data)
  logger.log(`[swapEscrow] recovery tx ${hash} sent — awaiting receipt`)
  if (!(await deps.channel.waitForReceipt(hash))) {
    throw new WalletError("tx.failed", `recovery transaction ${hash} reverted`)
  }
  const { recovered } = await deps.reader.logsIn(hash, factory, escrow)
  if (!recovered)
    throw new WalletError("invariant", `recovery transaction ${hash} logged no recovery`)
  logger.log(`[swapEscrow] recovered ${from}… in tx ${hash}`)
  return recovered
}

async function storeRecovery(
  { store, record, target }: SwapEscrowRecoveryDeps,
  { txHash }: SwapEscrowRecovery,
): Promise<void> {
  await store.apply(recordKey(record), {
    type: "patch",
    fields: {
      phase: "recovered",
      recoveryTxHash: txHash,
      recoveryTarget: target,
      reorgEpoch: record.reorgEpoch,
    },
  })
}

/**
 * Send what the escrow holds to `target`, signed by the recovery account. Resolves to the escrow's
 * `EscrowRecovered`: what moved, and where.
 */
export async function runSwapEscrowRecovery(
  deps: SwapEscrowRecoveryDeps,
): Promise<SwapEscrowRecovery> {
  const { record, recovery } = deps
  const held = refundEscrow(record)
  if (held) {
    const recovered = await sendRecovery(deps, held, await refundRecoverCall(deps, held))
    await storeRecovery(deps, recovered)
    return recovered
  }
  const leg = requireLeg(record)
  const token = escrowHeldToken(leg, record, deps.dai)
  // Once the escrow ran, only a bridge's refund is the withdrawal's to take back.
  const refund = isBridgeRefund(record)
  if (!refund) await requireUnrun(deps, leg, record)
  const signed = await signEscrowRecovery(deps, leg.escrow, leg.recoveryCommitment, token)
  const call = escrowRecoverCall(leg, {
    deployed: await deps.reader.isDeployed(leg.escrow),
    recovery,
    target: deps.target,
    token,
    ...signed,
  })

  const recovered = await sendRecovery(deps, leg, call)
  // A run that landed first took what the release paid; this recovery took only what came after.
  const ran = refund ? undefined : await releasedRun(deps, leg, record)
  if (!ran || loggedBefore(recovered, ran)) await storeRecovery(deps, recovered)
  return recovered
}
