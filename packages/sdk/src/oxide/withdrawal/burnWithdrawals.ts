// Read-side primitives for oxide L2->L1 withdrawals. A burn tx attests the message hash of each withdrawal it makes
// in its DA, so anyone with the tx hash derives the `withdrawalId` an L1 finalizer (and the client's finalization
// watcher) key on. The withdrawal's own values are private: its owner recovers them from the tx's recovery events.
//
// Narrow subpath imports only — the `@oxide/oxide-client` and `@oxide/oxide-lib` barrels re-export
// node/backend-only modules that break browser bundles.
import type { Buffer32 } from "@aztec-labs/foundation/buffer"
import type { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import type { TxHash } from "@aztec-labs/stdlib/tx"
import type { PrivateEventFilter, Wallet } from "@aztec-labs/aztec.js/wallet"
import { createLogger } from "@aztec-labs/foundation/log"
import type { Hex } from "viem"

import { extractWithdrawalMessageHashes } from "@oxide/oxide-lib/da_extractors.js"
import { computeWithdrawalId } from "@oxide/oxide-lib/hash.js"
import type { PortalDomain } from "@oxide/oxide-lib/types.js"
import {
  recoverWithdrawals,
  type RecoveredWithdrawal,
  type WithdrawalRecoveryFailure,
} from "@oxide/oxide-client/withdrawal_recovery.js"
import type { VerifiedWithdrawalInTx } from "@oxide/oxide-client/withdrawal_in_tx.js"
import { OxideTokenContract } from "@obsidion/contracts"

export { computeWithdrawalId }

const log = createLogger("wallet-sdk:burn-withdrawals")

/** A withdrawal of a burn tx, in the order the tx attests them. */
export interface BurnWithdrawalId {
  messageHash: Fr
  withdrawalId: Buffer32
}

/**
 * The withdrawals a burn tx attests, with their ids. Throws while the burn's tx effect is not indexed yet; the watcher
 * treats that as retryable.
 */
export async function fetchWithdrawalIds(
  node: Pick<AztecNode, "getTxEffect">,
  txHash: TxHash,
  l2Token: AztecAddress,
): Promise<BurnWithdrawalId[]> {
  const effect = await node.getTxEffect(txHash)
  if (!effect) throw new Error(`Tx effect not found for hash ${txHash}`)
  const messageHashes = await extractWithdrawalMessageHashes(effect.data, l2Token)
  return messageHashes.map((messageHash) => ({
    messageHash,
    withdrawalId: computeWithdrawalId(txHash, messageHash),
  }))
}

/**
 * `owner`'s withdrawals in the burn tx, from the tx's recovery events, each verified against the tx. The token must be
 * registered with its immutables, and the wallet synced past the burn.
 */
export async function recoverBurnWithdrawals(args: {
  wallet: Pick<Wallet, "getPrivateEvents">
  node: Pick<AztecNode, "getTxEffect">
  portal: PortalDomain
  owner: AztecAddress
  txHash: TxHash
}): Promise<VerifiedWithdrawalInTx[]> {
  const { withdrawals, failures } = await recoverWithdrawals({
    wallet: args.wallet,
    chain: args.node,
    portal: args.portal,
    owner: args.owner,
    recoveryEventMetadata: OxideTokenContract.events.WithdrawalRecoveryChunk,
    filter: { txHash: args.txHash },
  })
  if (failures.length > 0) throw new Error(`Burn ${args.txHash}: ${failures[0]!.reason}`)
  return withdrawals
}

/** A burn whose recovery failed. */
export interface BurnRecoveryFailure extends WithdrawalRecoveryFailure {
  /** The node returned the burn's effect once recovery had failed. */
  indexed: boolean
  /** What the node threw when asked for that effect. */
  nodeError?: unknown
  /**
   * The burn's indexed effect attests no withdrawal of the token, so no later read can recover one.
   * Any other failure can clear: the node had not indexed the burn or did not answer, or the PXE has
   * yet to find one of its recovery events. A record short of an event can also fail as a mismatch,
   * so a mismatch is not evidence.
   */
  permanent: boolean
}

export interface RecoveredBurns {
  /** Each verified against its burn. That a burn's list is complete is for `attested` to say. */
  withdrawals: RecoveredWithdrawal[]
  failures: BurnRecoveryFailure[]
  /** The ID of every withdrawal each recovered burn attests, by tx hash. */
  attested: ReadonlyMap<string, readonly Hex[]>
}

/** `owner`'s withdrawals in the burns `filter` names, and each burn that did not read. */
export async function recoverBurns(args: {
  wallet: Pick<Wallet, "getPrivateEvents">
  node: Pick<AztecNode, "getTxEffect">
  portal: PortalDomain
  owner: AztecAddress
  filter: Pick<PrivateEventFilter, "fromBlock" | "toBlock" | "txHash">
}): Promise<RecoveredBurns> {
  const node = heldEffects(args.node)
  const attestedBy = async (txHash: TxHash) =>
    (await fetchWithdrawalIds(node, txHash, args.portal.l2Token)).map(
      ({ withdrawalId }): Hex => withdrawalId.toString(),
    )
  const recovered = await recoverWithdrawals({
    wallet: args.wallet,
    chain: node,
    portal: args.portal,
    owner: args.owner,
    recoveryEventMetadata: OxideTokenContract.events.WithdrawalRecoveryChunk,
    filter: args.filter,
  })
  const attested = new Map<string, readonly Hex[]>()
  for (const { txHash } of recovered.withdrawals)
    if (!attested.has(txHash.toString())) attested.set(txHash.toString(), await attestedBy(txHash))
  const failures: BurnRecoveryFailure[] = []
  for (const failure of recovered.failures) {
    const asked = await node.getTxEffect(failure.txHash).then(
      (effect) => ({ indexed: !!effect }),
      (nodeError: unknown) => ({ indexed: false, nodeError }),
    )
    const ids = asked.indexed ? await attestedBy(failure.txHash).catch(() => undefined) : undefined
    const permanent = ids?.length === 0
    log.warn(`burn ${failure.txHash} ${permanent ? "never reads" : "is unread"}: ${failure.reason}`)
    failures.push({ ...failure, ...asked, permanent })
  }
  return { withdrawals: recovered.withdrawals, failures, attested }
}

/** `node`, keeping each effect it returns, so recovery and the attested IDs share one read. */
function heldEffects(node: Pick<AztecNode, "getTxEffect">): Pick<AztecNode, "getTxEffect"> {
  const held = new Map<string, Awaited<ReturnType<AztecNode["getTxEffect"]>>>()
  return {
    async getTxEffect(txHash) {
      const key = txHash.toString()
      const effect = held.get(key) ?? (await node.getTxEffect(txHash))
      if (effect) held.set(key, effect)
      return effect
    },
  }
}
