import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "../../ServiceBase.js"
import type { ClaimService, ClaimSubmitContext, ZkProofClaimInput } from "../types.js"
import { submitPaylinkClaim } from "../paylinkClaimSubmit.js"
import { Account } from "@aztec/aztec.js/account"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { ContractBase } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import assert from "assert"

/**
 * Claim service for email paylinks (zkJWT-verified). Builds the noir
 * `claim(...)` call with the zkProof inputs and defers to {@link submitPaylinkClaim}
 * to drive the oxide outerCall pipeline.
 */
export class PaylinkEmailClaimService extends ServiceBase implements ClaimService {
  private sender: Account

  constructor(wallet: ObsidionWallet, sender: Account) {
    super(wallet)
    this.sender = sender
  }

  public async claimPayment(
    contractInstance: ContractBase,
    proof: ZkProofClaimInput,
    recipient: Account,
    submitContext: ClaimSubmitContext,
    options?: MethodOptions,
  ): Promise<{
    txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
    txHash: Promise<string>
  }> {
    this.emitInit()

    assert(proof.zkProof, "zkProof is required")
    const { vkey, proof: proofFields, public_inputs } = proof.zkProof
    const [caller, emailHash, preEmailHash, audHash, iat, jwkId] = public_inputs.map((hex: string) =>
      Fr.fromHexString(hex),
    )

    const interaction = contractInstance.methods.claim!(
      vkey,
      proofFields,
      caller,
      emailHash,
      preEmailHash,
      audHash,
      iat,
      jwkId,
    )

    return submitPaylinkClaim({
      wallet: this.wallet,
      interaction,
      recipient,
      submitContext,
      options,
    })
  }
}
