import { EncodedJwtInput } from "../email/utils.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractBase } from "@aztec/aztec.js/contracts"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { TokenService } from "./TokenService.js"
import assert from "assert"
import { EthAddress } from "@aztec/aztec.js/addresses"

export interface L1EmailBridgeParams {
  tokenBridgeAddress: AztecAddress
  l1ChainId: bigint
  l1Recipient: EthAddress
  portal: EthAddress
}

export class L1PayToEmailService extends ServiceBase {
  private sender: Account
  private tokenService: TokenService
  private emailRegistryAddress: AztecAddress
  private bridgeParams: L1EmailBridgeParams
  public contractAddress?: AztecAddress

  constructor(
    wallet: ObsidionWallet,
    sender: Account,
    tokenService: TokenService,
    emailRegistryAddress: AztecAddress,
    bridgeParams: L1EmailBridgeParams,
  ) {
    super(wallet)
    this.sender = sender
    this.tokenService = tokenService
    this.emailRegistryAddress = emailRegistryAddress
    this.bridgeParams = bridgeParams
  }

  /**
   * Claim a payment using email verification with L1 bridge parameters
   */
  public async claimPayment(
    contractInstance: ContractBase,
    tokenAddress: AztecAddress,
    proof: EncodedJwtInput,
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
        proof,
        tokenAddress,
        this.emailRegistryAddress,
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
