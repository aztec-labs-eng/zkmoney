/**
 * A swap between two of the account's bridges: one burn from the source bridge through its `MultiStepExecutor`,
 * which swaps on L1 and deposits into the destination portal under a commitment this account derived from the swap's
 * nonce. The account claims that deposit on L2 as it claims a Savings move's.
 */
import { EthAddress, type AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { TokenService, WithdrawalOptions } from "@obsidion/sdk"
import { buildBridgeSwap } from "@oxide/oxide-client/executors/bridge_swap.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import type { Address, Hex } from "viem"
import { isAlreadyClaimedError } from "../../../oxide/depositClaimErrors"
import { deriveSwapSalts, type FieldLike } from "../../../oxide/oxideAccountKeys"
import {
  findDeposit,
  type SavingsMove,
  type SavingsMoveSettleDeps,
} from "../../../oxide/savingsMoves"
import { swapAsset, type BridgeSwaps } from "./swapDeployment"
import type { SwapQuote } from "./swapQuote"

export interface SwapMove {
  /** The burn's withdrawal record. */
  withdrawalLocalId: string
  from: string
  to: string
  nonce: Hex
  recipientCommitment: Hex
  destinationPortal: Address
  /** Source units burned. */
  amount: string
  /** Destination units the quote expected and the least the swap may land with. */
  expectedOut: string
  minOut: string
  startTime: number
  depositScanFrom?: string
  depositScanFloor?: string
  /** The destination portal's deposit once the swap ran on L1, and whether this account claimed it. */
  deposit?: SavingsMove["deposit"]
}

export const isSwapPending = (move: SwapMove) => !move.deposit?.claimed

export interface SwapBuildDeps {
  swaps: BridgeSwaps
  masterSecret: FieldLike
  /** The account that claims the destination deposit and burns from the source. */
  recipient: AztecAddress
  /** The L1 account whose signature recovers a swap that cannot run: this wallet's OxideAccount. */
  recoveryAccount: Address
}

export interface SwapBuild {
  nonce: Hex
  recipientCommitment: Hex
  destinationPortal: Address
  /** What the burn's sdk options carry. */
  multiStep: NonNullable<WithdrawalOptions["multiStep"]>
}

/** The burn for a quoted swap. A fresh nonce keeps each swap's deposit unlinkable to the account's others. */
export async function buildSwap(deps: SwapBuildDeps, quote: SwapQuote): Promise<SwapBuild> {
  const source = swapAsset(deps.swaps, quote.from)
  const destination = swapAsset(deps.swaps, quote.to)
  const nonce = Fr.random().toString() as Hex
  const salts = deriveSwapSalts(deps.masterSecret, nonce)
  const recipientCommitment = (
    await computeRecipientCommitment(salts.recipient, deps.recipient)
  ).toString() as Hex
  const built = buildBridgeSwap({
    from: deps.recipient,
    executor: { address: EthAddress.fromString(source.executor), fee: quote.withdrawalFee },
    amount: quote.amount,
    proverTip: 0n,
    relayerTip: quote.relayerTip,
    recoveryAccount: EthAddress.fromString(deps.recoveryAccount),
    walletSecret: salts.recovery,
    adapters: {
      uniswapV3: EthAddress.fromString(deps.swaps.adapters.uniswapV3),
      portalDeposit: EthAddress.fromString(deps.swaps.adapters.portalDeposit),
    },
    path: {
      tokens: [EthAddress.fromString(source.token), EthAddress.fromString(destination.token)],
      fees: [deps.swaps.poolFee],
    },
    destinationPortal: EthAddress.fromString(destination.portal),
    recipientCommitment,
    minOut: quote.minOut,
    ...(quote.walletFeeRecipient
      ? { feeTransfer: { amount: quote.walletFee, recipient: quote.walletFeeRecipient } }
      : {}),
  })
  return {
    nonce,
    recipientCommitment,
    destinationPortal: destination.portal,
    multiStep: {
      executor: source.executor,
      userPayload: built.operation.userPayload,
      withdrawalFee: quote.withdrawalFee,
    },
  }
}

export interface SwapSettleDeps {
  publicClient: SavingsMoveSettleDeps["publicClient"]
  masterSecret: FieldLike
  recipient: AztecAddress
  /** The token service that claims a deposit in `portal`, and the portal's first block. */
  destination: (portal: Address) => Promise<{
    fromBlock?: bigint
    claimer: Pick<TokenService, "claimSweptDeposit">
  }>
}

/**
 * Finds the swap's deposit and claims it. A claim that fails, usually because the deposit's message has not reached
 * L2 yet, leaves the swap unclaimed for the next sync and comes back as `claimError`. A claim the token refuses as
 * already made counts as claimed; only a claim stored now comes back `stored`.
 */
export async function settleSwap(
  move: SwapMove,
  deps: SwapSettleDeps,
): Promise<{ move: SwapMove; claimError?: unknown; stored?: boolean }> {
  if (!isSwapPending(move)) return { move }
  const destination = await deps.destination(move.destinationPortal)
  let deposit = move.deposit
  if (!deposit) {
    const found = await findDeposit(
      move,
      { portal: move.destinationPortal, fromBlock: destination.fromBlock },
      deps.publicClient,
      move.startTime,
    )
    const range = { depositScanFrom: found.scanFrom, depositScanFloor: found.scanFloor }
    if (!found.deposit) {
      return found.scanFrom === move.depositScanFrom && found.scanFloor === move.depositScanFloor
        ? { move }
        : { move: { ...move, ...range } }
    }
    deposit = found.deposit
    move = { ...move, ...range }
  }
  const settled = (claimed: boolean): SwapMove => ({ ...move, deposit: { ...deposit, claimed } })
  try {
    await destination.claimer.claimSweptDeposit({
      inboxIndex: BigInt(deposit.inboxIndex),
      amount: BigInt(deposit.amount),
      recipient: deps.recipient,
      sharedSecretSalt: deriveSwapSalts(deps.masterSecret, move.nonce).recipient,
    })
    return { move: settled(true), stored: true }
  } catch (claimError) {
    if (isAlreadyClaimedError(claimError)) return { move: settled(true) }
    return { move: settled(false), claimError }
  }
}
