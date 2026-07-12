import { PaylinkZKPNameClaimTransactionResult } from "../../../utils/types.js"
import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "../../ServiceBase.js"
import type { ClaimService, ClaimSubmitContext } from "../types.js"
import { preparePaylinkClaimSubmit } from "../paylinkClaimSubmit.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { OuterCircuitInputs } from "../../../identity/OuterCircuitInputsHelper.js"
import { ContractBase } from "@aztec/aztec.js/contracts"
import assert from "assert"

/**
 * Claim service for ZKP-name paylinks (zkPassport name proof verified
 * on-chain via `verify_subproofs`). Builds the `claim(proof)` interaction
 * with the leaf-specific zkPassport verifier arg and routes through the
 * shared `preparePaylinkClaimSubmit` helper for TEE-aware preparation.
 */
export class PaylinkZKPNameClaimService extends ServiceBase implements ClaimService {
  private sender: Account
  public contractAddress?: AztecAddress // Stored after claim registration

  constructor(wallet: ObsidionWallet, sender: Account) {
    super(wallet)
    this.sender = sender
  }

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

    const { initFn, buildResult, sendOptions } = await preparePaylinkClaimSubmit({
      wallet: this.wallet,
      node: this.wallet.node,
      interaction,
      batchSender: recipient.getAddress(),
      submitContext,
      options,
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
      operationId: options?.operationId,
      kind: options?.kind,
      // Forward the cancel predicate to the wallet's pre-sign guard so a
      // confirm→sign-window cancel aborts before the passkey sheet.
      isCancelled: options?.isCancelled,
    })
  }
}
