import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type {
  ClaimSponsorContext,
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
  PaylinkParams,
  PaylinkService,
  RegisteredTeeSigner,
  TokenService,
  TxHashCallback,
} from "@obsidion/sdk"
import { canCancelAt, linkMadeBy } from "../core/services/paylink/creatorLinkAction"
import type { PaylinkRecovery } from "../core/services/paylink/paylinkRowView"
import { PaylinkWindowClosedError } from "../core/services/paylink/refundRevert"
import { trackSubmission, TxInFlightError } from "../core/services/transactions/trackSubmission"
import { latestChainSeconds } from "../core/services/chain/chainClock"
import { linkClaimBlock, type LinkViewDeps } from "../core/services/paylink/linkView"
import { bestEffort, WalletError } from "./errors"
import {
  creatorLinkFor,
  linkSummary,
  markLinkRefunded,
  payout,
  saveRefundSubmitted,
  type LinkStores,
} from "./linkRecords"
import type { OperationEvent } from "./operationTransition"
import type { PaylinkRecord } from "./paylinkTransition"
import type { ProvingProgress } from "./prover"
import type { ReadonlyStore } from "./store"

/** A retired deployment's token service and TEE signer, for a link that escrows its token. */
export interface HistoricRefund {
  tuple: OxideEnvTuple
  tokenService: TokenService
  teeSigner: RegisteredTeeSigner
}

/**
 * What a creator's refund runs with: the account that made the link, the live deployment's
 * services, the stores its writes go to, and what each front plugs in for itself.
 */
export interface LinkRecoveryDeps {
  wallet: ObsidionWallet
  /** The escrow pays its creator alone, so this is the account that made the link. */
  account: ObsidionAccount
  tokenService: TokenService
  contractService: ContractService
  teeSigner: RegisteredTeeSigner
  links: LinkStores
  /** The page prover's stages, which tell a refund that reached the node from one that did not. */
  progress: ReadonlyStore<ProvingProgress>
  /** The paylink service a refund proves through, over the live services or a retired deployment's. */
  paylinks(deps: RefundServices): Pick<PaylinkService, "refundSponsoredPaylink">
  /** The ClaimFPC rail that pays the refund's fee, on the deployment `tuple` names, else the live one. */
  sponsor(tuple?: OxideEnvTuple): Promise<ClaimSponsorContext>
  /** The refund on `sponsor` landed: the front's own bookkeeping, such as a subscription it carried. */
  landed(sponsor: ClaimSponsorContext): void
  /** The retired deployment that holds `tokenAddress`, or undefined when none is listed. */
  historic(tokenAddress: string): Promise<HistoricRefund | undefined>
}

/** The services a refund runs through. */
export type RefundServices = Pick<
  LinkRecoveryDeps,
  "wallet" | "account" | "tokenService" | "contractService" | "teeSigner"
>

/** What the refund does with the operation it runs as. */
export interface RecoveryOperation {
  operationId: string
  /** Renames the operation once the flow has read the link's amount. */
  describe(summary: string): void
  /** Saves what the refund's row shows: the operation is the transfer's record. */
  transfer(transfer: Extract<OperationEvent, { type: "transfer" }>["transfer"]): Promise<void>
}

export interface RecoveryHooks {
  onStage?: (stage: "building" | "proving" | "submitting") => void
  /** Runs at the submit boundary before the rows learn the hash; a throw aborts the send. */
  onTxHash?: TxHashCallback
  /** The refund succeeded; `amount` is the one the creator's row shows. */
  onRefunded?: (amount: number | undefined) => void
}

/** What a refund offer reads: the link's spend, and the node's checkpoint and chain time. */
export interface LinkSpendReads {
  node: AztecNode
  /** The block the link's note was spent in, read now; undefined while it is unspent. */
  claimBlock(fragment: string): Promise<number | undefined>
}

/** The link view's spend reads, which need no account: they run before unlock. */
export function linkSpendReads(
  deps: Pick<LinkViewDeps, "wallet" | "contractService" | "account">,
): LinkSpendReads {
  return { node: deps.wallet.node, claimBlock: (fragment) => linkClaimBlock(deps, fragment) }
}

/**
 * Whether the creator can take the link back now, only once it expires, or not at all because its
 * escrow is spent: `spending` until an L1 checkpoint holds the spend, since a reorg can reopen the
 * link. Read from the chain, as `recoverSponsoredLinkFlow` decides the same.
 */
export async function linkRefundable(
  reads: LinkSpendReads,
  row: Pick<PaylinkRecord, "untilClaimable" | "refundableUntil"> | null,
  fragment: string,
): Promise<"now" | "later" | "spending" | "spent"> {
  const spentAt = await reads.claimBlock(fragment)
  if (spentAt !== undefined)
    return spentAt <= (await reads.node.getBlockNumber("checkpointed")) ? "spent" : "spending"
  const now = await latestChainSeconds(reads.node)
  if (row?.untilClaimable != null && now > row.untilClaimable) return "now"
  return row?.refundableUntil != null && canCancelAt(row.refundableUntil, now) ? "now" : "later"
}

/**
 * The escrow refunds the token baked into its note. For a link created on a retired deployment
 * that is the historic l2Token, so the refund runs through that generation's token service, TEE
 * signer and ClaimFPC; a row without a token, on the current token, or on a delisted one keeps the
 * live deps.
 */
export async function refundDepsForRow(
  deps: LinkRecoveryDeps,
  row: Pick<PaylinkRecord, "tokenAddress"> | null,
): Promise<{ deps: LinkRecoveryDeps; tuple?: OxideEnvTuple }> {
  const tokenAddress = row?.tokenAddress
  const current = deps.tokenService.tokenAddressOrNull?.toString()
  if (!tokenAddress || !current || tokenAddress.toLowerCase() === current.toLowerCase()) {
    return { deps }
  }
  const historic = await deps.historic(tokenAddress)
  if (!historic) {
    throw new WalletError(
      "config.invalid",
      `The refund token ${tokenAddress} has no available deployment`,
    )
  }
  const { tuple, ...context } = historic
  return { deps: { ...deps, ...context }, tuple }
}

/**
 * Sponsored recovery of an unclaimed link by its creator: cancel inside the refund window, or
 * reclaim after expiry. Both flavors share the sender-authorized refund; the escrow consumes the
 * creator's authwit, pays the note's bound sender, and decides the branch from chain time.
 * Recorded as a refund since the funds come back.
 */
export async function recoverSponsoredLinkFlow(
  op: RecoveryOperation,
  liveDeps: LinkRecoveryDeps,
  fragment: string,
  params: PaylinkParams,
  { onStage, onTxHash, onRefunded }: RecoveryHooks = {},
): Promise<string> {
  onStage?.("building")
  // The offer was made from a polled tip that may be seconds old; the refund tx expires at
  // `refundable_until` unless the link is already past expiry. Re-read once before anything is
  // proven or recorded.
  const stores = liveDeps.links
  const row = await creatorLinkFor(stores, fragment)
  const now = await latestChainSeconds(liveDeps.wallet.node)
  // The escrow pays only its creator: another account's refund would fail after proving.
  if (row && !linkMadeBy(row, liveDeps.account.getAddress().toString())) {
    throw new WalletError("invariant", "Only the account that made this link can take it back")
  }
  const { deps, tuple } = await refundDepsForRow(liveDeps, row)
  const svc = deps.paylinks(deps)
  const sponsor = await deps.sponsor(tuple)
  const expired = row?.untilClaimable != null && now > row.untilClaimable
  const refundKind: PaylinkRecovery = expired ? "reclaim" : "cancel"
  if (!expired && row?.refundableUntil != null && !canCancelAt(row.refundableUntil, now)) {
    throw new PaylinkWindowClosedError()
  }
  // The link carries no amount; the create row does.
  const rowAmount = row?.token?.amount
  op.describe(linkSummary(rowAmount))
  const { operationId } = op
  // The row's amount, and the token a retired deployment refunds.
  await op.transfer(
    await payout(
      deps,
      "paylink-refund",
      params,
      row && rowAmount !== undefined ? { atomic: row.amountAtomic, human: rowAmount } : undefined,
    ),
  )
  onStage?.("proving")
  const account = deps.account.getAddress().toString()
  const submission = trackSubmission(liveDeps.progress, operationId)
  let txHash: string
  try {
    txHash = await svc.refundSponsoredPaylink(params, sponsor, {
      operationId,
      // The creator row learns of the refund before submit too: after a reload the claim
      // reconciler would otherwise read the spent note as a recipient's claim.
      onTxHash: async (hash, tx) => {
        await onTxHash?.(hash, tx)
        await saveRefundSubmitted(stores, operationId, params, account, hash, refundKind)
      },
    })
    deps.landed(sponsor)
    onStage?.("submitting")
    await bestEffort("unknown", markLinkRefunded(stores, params, account, txHash, refundKind))
  } catch (e) {
    const inFlight = await submission.survived(deps.wallet.node)
    throw inFlight ? new TxInFlightError(inFlight, e) : e
  } finally {
    submission.stop()
  }
  onRefunded?.(rowAmount)
  return txHash
}
