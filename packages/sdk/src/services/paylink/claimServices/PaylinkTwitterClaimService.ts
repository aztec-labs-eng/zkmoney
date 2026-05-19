import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "../../ServiceBase.js"
import type { ClaimService, ClaimSubmitContext } from "../types.js"
import { submitPaylinkClaim } from "../paylinkClaimSubmit.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ParsedHashingData } from "../../../twitter/att_verifier_parsing/src/types.js"
import { ContractBase } from "@aztec/aztec.js/contracts"
import { TxReceipt } from "@aztec/aztec.js/tx"
import assert from "assert"

export interface PaylinkTwitterClaimTransactionResult {
  txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
  txHash: Promise<string>
}

export class PaylinkTwitterClaimService extends ServiceBase implements ClaimService {
  private sender: Account
  public contractAddress?: AztecAddress

  constructor(wallet: ObsidionWallet, sender: Account) {
    super(wallet)
    this.sender = sender
  }

  /** Claim a payment using Twitter zkTLS attestation. */
  public async claimPayment(
    contractInstance: ContractBase,
    attestation: ParsedHashingData,
    recipient: Account,
    submitContext: ClaimSubmitContext,
    options?: MethodOptions,
  ): Promise<PaylinkTwitterClaimTransactionResult> {
    this.emitInit()

    assert(contractInstance, "Contract instance does not have a claim method")

    const interaction = contractInstance.methods.claim!(
      attestation.publicKeyX,
      attestation.publicKeyY,
      attestation.hash,
      attestation.signature,
      attestation.requestUrls[0] as (number | bigint)[],
      attestation.allowedUrls[0] as (number | bigint)[],
      attestation.dataHashes[0] as (number | bigint)[],
      attestation.plainJsonResponses[0] as (number | bigint)[],
      attestation.id as number | bigint,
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
