import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractBase } from "@aztec/aztec.js/contracts"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ParsedHashingData } from "../twitter/att_verifier_parsing/src/types.js"
import assert from "assert"
import { EthAddress } from "@aztec/aztec.js/addresses"

export interface L1TwitterBridgeParams {
  tokenBridgeAddress: AztecAddress
  l1ChainId: bigint
  l1Recipient: EthAddress
  portal: EthAddress
}

export class L1TwitterZKTLSService extends ServiceBase {
  private sender: Account
  private bridgeParams: L1TwitterBridgeParams
  private tokenAddress: AztecAddress
  public contractAddress?: AztecAddress

  constructor(
    wallet: ObsidionWallet,
    sender: Account,
    bridgeParams: L1TwitterBridgeParams,
    tokenAddress: AztecAddress,
  ) {
    super(wallet)
    this.sender = sender
    this.bridgeParams = bridgeParams
    this.tokenAddress = tokenAddress
  }

  /**
   * Claim a payment using Twitter zkTLS attestation with L1 bridge parameters
   */
  public async claimPayment(
    contractInstance: ContractBase,
    attestation: ParsedHashingData,
    recipient: Account,
    options?: MethodOptions,
  ): Promise<{
    txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
    txHash: Promise<string>
  }> {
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
        this.bridgeParams.tokenBridgeAddress,
        new Fr(this.bridgeParams.l1ChainId),
        this.bridgeParams.l1Recipient,
        this.bridgeParams.portal,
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
