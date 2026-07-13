import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "../../ServiceBase.js"
import type { ClaimService, ClaimSubmitContext, ZkProofClaimInput } from "../types.js"
import { preparePaylinkClaimSubmit } from "../paylinkClaimSubmit.js"
import { Account } from "@aztec/aztec.js/account"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { ContractBase } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import assert from "assert"

/**
 * Claim service for email paylinks (zkJWT proof verified on-chain). Builds the
 * `claim(vkey, proof, caller, ...emailFields)` interaction with the leaf-
 * specific zkJWT verifier args and routes through the shared
 * `preparePaylinkClaimSubmit` helper for TEE-aware preparation.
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
    const [caller, emailHash, preEmailHash, audHash, iat, jwkId, hIss] = public_inputs.map(
      (hex: string) => Fr.fromHexString(hex),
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
      hIss,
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
      // Forward the cancel predicate to the wallet's pre-sign guard so a
      // confirm→sign-window cancel aborts before the passkey sheet.
      isCancelled: options?.isCancelled,
    })
  }
}
