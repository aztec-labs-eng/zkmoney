import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { FieldLike } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ContractName } from "@obsidion/contracts"
import type { CommitmentInput, ClaimInput, PaylinkWindow } from "../../types.js"
import { packPaylinkData, paylinkSenderHash, type RawPaylinkNote } from "../../escrow/paylinkNoteData.js"

export interface PaylinkConstructorArgs {
  amount: bigint
  hash: FieldLike
  token: AztecAddress
  window: PaylinkWindow
  registry_address?: AztecAddress
  vkey_hash?: FieldLike
  sender?: AztecAddress
  meta: FieldLike[]
}

export type DepositArg = FieldLike | FieldLike[]

export abstract class BasePaylinkProcessor {
  abstract computeCommitmentHash(input?: CommitmentInput): Promise<FieldLike>

  abstract getContractName(): ContractName

  abstract getConstructorArgs(args: PaylinkConstructorArgs): DepositArg[]

  abstract depositNote(args: PaylinkConstructorArgs): Promise<RawPaylinkNote>

  abstract prepareClaimInputs(proof: ClaimInput): Promise<unknown>
}

export async function commonDepositNote(
  args: PaylinkConstructorArgs,
): Promise<Omit<RawPaylinkNote, "hash" | "oidc_key_registry" | "vkey_hash">> {
  if (!args.sender) throw new Error("a paylink deposit requires the funding sender")
  return {
    sender_hash: await paylinkSenderHash(args.sender),
    data: packPaylinkData(args.amount, args.window.fromClaimable, args.window.untilClaimable),
    refundable_until: new Fr(args.window.refundableUntil),
    token_address: args.token,
  }
}

export function toField(value: FieldLike): Fr {
  return value instanceof Fr ? value : new Fr(BigInt(value.toString()))
}
