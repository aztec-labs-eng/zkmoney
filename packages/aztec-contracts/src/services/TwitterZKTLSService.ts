import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import type { ClaimService } from "./paylink/types.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FieldLike } from "@aztec/aztec.js/abi"
import { ParsedHashingData } from "../twitter/att_verifier_parsing/src/types.js"
import { ContractBase } from "@aztec/aztec.js/contracts"
import { TxReceipt } from "@aztec/aztec.js/tx"
import assert from "assert"

export type TwitterZKTLSAsset = {
  name: string
  symbol: string
  address: string
  decimals: number
  balance?: number
  publicBalance?: number
  privateBalance?: number
  price?: number
  change?: number
  changeAmount?: number
  logo?: string
}

/**
 * Twitter zkTLS attestation data structure
 * Matches the output from parseHashingData in twitter/att_verifier_parsing
 */
export interface TwitterAttestationData {
  publicKeyX: FieldLike
  publicKeyY: FieldLike
  hash: FieldLike
  signature: FieldLike
  requestUrl: FieldLike[]
  allowedUrl: FieldLike[]
  dataHash: FieldLike
  plainJsonResponse: FieldLike[]
  id: FieldLike
}

export interface TwitterZKTLSClaimTransactionResult {
  txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
  txHash: Promise<string>
}

export class TwitterZKTLSService extends ServiceBase implements ClaimService {
  private sender: Account
  private tokenAddress: AztecAddress
  public contractAddress?: AztecAddress // Stored after claim registration

  constructor(wallet: ObsidionWallet, sender: Account, tokenAddress: AztecAddress) {
    super(wallet)
    this.sender = sender
    this.tokenAddress = tokenAddress
  }

  /**
   * Claim a payment using Twitter zkTLS attestation
   */
  public async claimPayment(
    contractInstance: ContractBase,
    attestation: ParsedHashingData,
    recipient: Account,
    options?: MethodOptions,
  ): Promise<TwitterZKTLSClaimTransactionResult> {
    this.emitInit()

    assert(contractInstance, "Contract instance does not have a claim method")

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)

    const initFn = async () => {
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
        this.tokenAddress,
      )
      return { interaction }
    }

    const buildResult = ({ txHash, receipt }: Record<string, unknown>) => ({
      txHash: txHash as string,
      receipt: receipt as TxReceipt,
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: { ...sendOptions, from: recipient.getAddress() },
      profile: options?.profile,
    })
  }
}
