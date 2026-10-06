/**
 * A Sky savings move after its burn. The move's escrow deposits into the destination portal under a commitment this
 * account derived from the move's nonce, and the account claims that deposit on L2 as it claims a swept SIPA deposit.
 * Fronts keep their own move records and run this step from their sync.
 */
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import type { Fr } from "@aztec/aztec.js/fields"
import type { TokenService } from "@obsidion/sdk"
import { OxidePortalAbi } from "@oxide/l1-contracts"
import type { Address, Hex, PublicClient } from "viem"
import { deriveSkyEscrowSalts } from "./oxideAccountKeys"

export interface SavingsMove {
  direction: "in" | "out"
  /** The burn's withdrawal record. */
  withdrawalLocalId: string
  escrow: Address
  nonce: Hex
  recipientCommitment: Hex
  /** What was burned, in the source token's base units: DAI moving in, sUSDS shares moving out. */
  amount: string
  /** The DAI the release pays the relayer, beyond the withdrawal subsidy. */
  releaseTip: string
  /** The DAI the escrow pays whoever runs it. */
  escrowTip: string
  /** The DAI a move into Savings paid for an early proof. */
  proverTip?: string
  /** The destination portal's deposit once the escrow has run, and whether this account claimed it. */
  deposit?: { inboxIndex: string; amount: string; claimed: boolean }
  /** Where the escrow's funds were sent when it never ran. */
  recovered?: { to: Address; txHashes: Hex[] }
}

/** Where a move's deposit lands, and the token service that claims it there. */
export interface SavingsMoveDestination {
  portal: Address
  /** The portal's deployment block, where the search for the deposit starts. */
  fromBlock?: bigint
  claimer: () => Promise<Pick<TokenService, "claimSweptDeposit">>
}

export interface SavingsMoveSettleDeps {
  publicClient: Pick<PublicClient, "getContractEvents">
  masterSecret: Fr
  recipient: AztecAddress
  /** Persist the discovered deposit before asking the PXE to store it. Rejection aborts the claim. */
  onDeposit?: (move: SavingsMove) => Promise<void>
  /** A move out lands on Main's deployment, a move in on Savings'. */
  main: SavingsMoveDestination
  savings: SavingsMoveDestination
}

export const isSavingsMovePending = (move: SavingsMove) => !move.recovered && !move.deposit?.claimed

/**
 * Finds the move's deposit and claims it. A claim that fails, usually because the deposit's message has not reached L2
 * yet, leaves the move unclaimed for the next sync and comes back as `claimError`.
 */
export async function settleSavingsMove(
  move: SavingsMove,
  deps: SavingsMoveSettleDeps,
): Promise<{ move: SavingsMove; claimError?: unknown }> {
  if (!isSavingsMovePending(move)) return { move }
  const destination = move.direction === "in" ? deps.savings : deps.main
  let deposit = move.deposit
  if (!deposit) {
    const [log] = await deps.publicClient.getContractEvents({
      address: destination.portal,
      abi: OxidePortalAbi,
      eventName: "Deposit",
      args: { recipientCommitment: move.recipientCommitment },
      fromBlock: destination.fromBlock ?? 0n,
    })
    if (!log) return { move }
    deposit = {
      inboxIndex: log.args.index!.toString(),
      amount: log.args.amount!.toString(),
      claimed: false,
    }
  }
  if (!move.deposit) await deps.onDeposit?.({ ...move, deposit })
  try {
    const claimer = await destination.claimer()
    await claimer.claimSweptDeposit({
      inboxIndex: BigInt(deposit.inboxIndex),
      amount: BigInt(deposit.amount),
      recipient: deps.recipient,
      sharedSecretSalt: deriveSkyEscrowSalts(deps.masterSecret, move.nonce).recipient,
    })
    return { move: { ...move, deposit: { ...deposit, claimed: true } } }
  } catch (claimError) {
    return { move: { ...move, deposit }, claimError }
  }
}
