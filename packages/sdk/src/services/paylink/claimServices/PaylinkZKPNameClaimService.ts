import { PaylinkZKPNameClaimTransactionResult } from "../../../utils/types.js"
import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "../../ServiceBase.js"
import type { ClaimService, ClaimSubmitContext } from "../types.js"
import { submitPaylinkClaim } from "../paylinkClaimSubmit.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { OuterCircuitInputs } from "../../../identity/OuterCircuitInputsHelper.js"
import { ContractBase } from "@aztec/aztec.js/contracts"
import assert from "assert"

export class PaylinkZKPNameClaimService extends ServiceBase implements ClaimService {
  private sender: Account
  public contractAddress?: AztecAddress

  constructor(wallet: ObsidionWallet, sender: Account) {
    super(wallet)
    this.sender = sender
  }

  /** Claim a payment using zkPassport name proof. */
  public async claimPayment(
    contractInstance: ContractBase,
    proof: OuterCircuitInputs,
    recipient: Account,
    submitContext: ClaimSubmitContext,
    options?: MethodOptions,
  ): Promise<PaylinkZKPNameClaimTransactionResult> {
    this.emitInit()

    assert(contractInstance, "Contract instance does not have a claim method")

    const interaction = contractInstance.methods.claim!(proof)

    return submitPaylinkClaim({
      wallet: this.wallet,
      interaction,
      recipient,
      submitContext,
      options,
    })
  }
}
