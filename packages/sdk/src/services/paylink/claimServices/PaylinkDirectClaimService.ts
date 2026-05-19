import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "../../ServiceBase.js"
import type { ClaimService, ClaimSubmitContext, ClaimTransactionResult } from "../types.js"
import { submitPaylinkClaim } from "../paylinkClaimSubmit.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractBase } from "@aztec/aztec.js/contracts"
import assert from "assert"

/**
 * Claim service for direct paylinks — no proof needed.
 * Calls `contract.methods.claim!()` with zero arguments and defers to
 * {@link submitPaylinkClaim} for the oxide outerCall pipeline.
 */
export class PaylinkDirectClaimService extends ServiceBase implements ClaimService {
  private sender: Account
  public contractAddress?: AztecAddress

  constructor(wallet: ObsidionWallet, sender: Account) {
    super(wallet)
    this.sender = sender
  }

  public async claimPayment(
    contractInstance: ContractBase,
    _proof: unknown,
    recipient: Account,
    submitContext: ClaimSubmitContext,
    options?: MethodOptions,
  ): Promise<ClaimTransactionResult> {
    this.emitInit()
    assert(contractInstance, "Contract instance required")

    const interaction = contractInstance.methods.claim!()

    return submitPaylinkClaim({
      wallet: this.wallet,
      interaction,
      recipient,
      submitContext,
      options,
    })
  }
}
