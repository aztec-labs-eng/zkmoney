import type { FieldLike } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { type ContractName, DEFAULT_CONTRACTS } from "@obsidion/contracts"
import type { CommitmentInput, ClaimInput } from "../../types.js"
import type { RawPaylinkNote } from "../../escrow/paylinkNoteData.js"
import {
  BasePaylinkProcessor,
  commonDepositNote,
  type DepositArg,
  type PaylinkConstructorArgs,
} from "./BasePaylinkProcessor.js"

export class DirectPaylinkProcessor extends BasePaylinkProcessor {
  async computeCommitmentHash(_input?: CommitmentInput): Promise<FieldLike> {
    return 0n
  }

  getContractName(): ContractName {
    return DEFAULT_CONTRACTS.paylinkDirect
  }

  getConstructorArgs(args: PaylinkConstructorArgs): DepositArg[] {
    if (!args.sender) throw new Error("direct paylink deposit requires the funding sender")
    return [
      args.amount,
      args.window.fromClaimable,
      args.window.untilClaimable,
      args.window.refundableUntil,
      args.token,
      args.sender,
      args.meta,
    ]
  }

  async depositNote(args: PaylinkConstructorArgs): Promise<RawPaylinkNote> {
    return {
      ...(await commonDepositNote(args)),
      hash: Fr.ZERO,
      oidc_key_registry: AztecAddress.ZERO,
      vkey_hash: Fr.ZERO,
    }
  }

  async prepareClaimInputs(_proof: ClaimInput): Promise<null> {
    return null
  }
}
