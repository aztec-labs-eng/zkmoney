import { EncodedJwtInput } from "../email/utils.js"
import {
  PayToEmailSendTransactionResult,
  PayToEmailClaimTransactionResult,
} from "../utils/types.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { ContractName, ContractService } from "./contractService/index.js"
import { TokenService } from "./TokenService.js"
import { Account } from "@aztec/aztec.js/account"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractBase } from "@aztec/aztec.js/contracts"
import assert from "assert"

export interface L1BridgeParams {
  tokenBridgeAddress: AztecAddress
  l1ChainId: bigint
  l1Recipient: EthAddress
  portal: EthAddress
}

//THERE MAY BE A BIT OF DUPLICATION HERE WITH THE CONTRACT SERVICE
//Since the pay to email information is not in the contract service, this should be ok for now

export type PayToEmailAsset = {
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

export class PayToEmailService extends ServiceBase {
  private contractService: ContractService = ContractService.getInstance()
  private sender: Account
  private tokenService: TokenService
  private emailRegistryAddress: AztecAddress
  public contractAddress?: AztecAddress // Stored after claim registration

  private MAX_EMAIL_LENGTH = 64

  constructor(
    wallet: ObsidionWallet,
    sender: Account,
    tokenService: TokenService,
    emailRegistryAddress: AztecAddress,
  ) {
    super(wallet)
    this.sender = sender
    this.tokenService = tokenService
    this.emailRegistryAddress = emailRegistryAddress
  }

  /**
   * Send tokens directly to a wallet address in a non-blocking way
   */
  public async sendDirectToAddress(
    recipientAddress: string,
    amount: string,
    asset: PayToEmailAsset,
    options?: MethodOptions<{
      email?: string
    }>,
  ): Promise<PayToEmailSendTransactionResult> {
    this.emitInit()

    const floatAmount = parseFloat(amount)
    if (isNaN(floatAmount) || floatAmount <= 0) {
      throw new Error("Invalid amount")
    }
    const sendAmount = BigInt(Math.floor(floatAmount * 10 ** asset.decimals))

    const artifact = await this.contractService.getArtifactForContract(asset.symbol as ContractName)
    const tokenContract = await this.contractService.getContractWithArtifactAndAddress(
      AztecAddress.fromString(asset.address),
      this.wallet,
      artifact,
    )

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)

    const email = options?.email

    // TODO: Would this not use the token service?

    const initFn = async () => {
      const interaction = tokenContract.methods.transfer_private_to_private(
        this.sender.getAddress(),
        AztecAddress.fromString(recipientAddress),
        sendAmount,
        0,
      )
      return { interaction, email }
    }

    const buildResult = ({ txHash, email }: Record<string, unknown>) => ({
      txHash: txHash as string,
      email: (email as string | undefined) || null,
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }
  /**
   * Claim a payment using email verification.
   * When bridgeParams is provided, uses claim_l1 to exit tokens to L1 via bridge.
   * Otherwise, uses claim_l2 (or legacy claim) to transfer tokens on L2.
   */
  public async claimPayment(
    contractInstance: ContractBase,
    tokenAddress: AztecAddress,
    proof: EncodedJwtInput,
    recipient: Account,
    options?: MethodOptions,
    bridgeParams?: L1BridgeParams,
  ): Promise<PayToEmailClaimTransactionResult> {
    this.emitInit()

    assert(contractInstance, "Contract instance does not have a claim method")

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)

    const initFn = async () => {
      let interaction
      if (bridgeParams) {
        // L1 exit path: claim_l1 with bridge params
        interaction = contractInstance.methods.claim_l1!(
          proof,
          tokenAddress,
          this.emailRegistryAddress,
          bridgeParams.tokenBridgeAddress,
          new Fr(bridgeParams.l1ChainId),
          bridgeParams.l1Recipient,
          bridgeParams.portal,
        )
      } else if (contractInstance.methods.claim_l2) {
        // New PaylinkEmail contract: claim_l2
        interaction = contractInstance.methods.claim_l2!(
          proof,
          tokenAddress,
          this.emailRegistryAddress,
        )
      } else {
        // Legacy SendToEmail contract: claim
        interaction = contractInstance.methods.claim!(
          proof,
          tokenAddress,
          this.emailRegistryAddress,
        )
      }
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
