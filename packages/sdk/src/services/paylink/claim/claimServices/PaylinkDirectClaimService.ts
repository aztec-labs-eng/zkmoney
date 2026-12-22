import { emptyTransferMeta } from "@obsidion/core/constants"
import type { ObsidionWallet } from "../../../../obsidion/ObsidionWallet.js"
import { type MethodOptions, ServiceBase } from "../../../ServiceBase.js"
import type { ClaimService, ClaimSubmitContext, ClaimTransactionResult } from "../../types.js"
import { preparePaylinkClaimSubmit } from "../paylinkClaimSubmit.js"
import type { Account } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractBase } from "@aztec-labs/aztec.js/contracts"
import assert from "assert"

export class PaylinkDirectClaimService extends ServiceBase implements ClaimService {
  public contractAddress?: AztecAddress

  constructor(wallet: ObsidionWallet, _sender: Account) {
    super(wallet)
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

    const interaction = contractInstance.methods.claim!(
      recipient.getAddress(),
      new Fr(0),
      submitContext.transferMeta ?? emptyTransferMeta(),
      ...(submitContext.claimTerms ?? []),
    )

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
    })
  }
}
