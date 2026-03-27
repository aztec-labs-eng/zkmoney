import { EncodedJwtInput } from "../../../email/utils.js"
import {
  PayToEmailSendTransactionResult,
  PayToEmailClaimTransactionResult,
} from "../../../utils/types.js"
import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "../../ServiceBase.js"
import type { ClaimService } from "../types.js"
import { ContractName, ContractService } from "../../contractService/index.js"
import { TokenService } from "../../TokenService.js"
import { Account } from "@aztec/aztec.js/account"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractBase } from "@aztec/aztec.js/contracts"
import assert from "assert"

export type PaylinkEmailAsset = {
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

/** @deprecated Use PaylinkEmailAsset instead */
export type PayToEmailAsset = PaylinkEmailAsset

export class PaylinkEmailClaimService extends ServiceBase implements ClaimService {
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
  // NOTE: this looks misplaced. has nothing to do with claiming.
  // also paylink service can't call this as this method is not in claim service interface.
  // Idea: create PaylinkEmailSendService that extends ServiceBase and implements this method.
  // usePayToEmail simply instantiates it upon the discovery of regsitered email and calls this method.
  public async sendDirectToAddress(
    recipientAddress: string,
    amount: string,
    asset: PaylinkEmailAsset,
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

    const initFn = async () => {
      const interaction = tokenContract.methods.transfer_private_to_private(
        this.sender.getAddress(),
        AztecAddress.fromString(recipientAddress),
        sendAmount,
        0, // nonce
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
   * Transfers tokens on L2 via the claim method.
   */
  public async claimPayment(
    contractInstance: ContractBase,
    proof: EncodedJwtInput,
    recipient: Account,
    options?: MethodOptions,
  ): Promise<PayToEmailClaimTransactionResult> {
    this.emitInit()

    assert(contractInstance, "Contract instance does not have a claim method")

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)

    const initFn = async () => {
      const interaction = contractInstance.methods.claim!(proof)
      return { interaction }
    }

    const buildResult = ({ txHash, receipt }: Record<string, unknown>) => ({
      txHash: txHash as string,
      receipt: receipt as TxReceipt,
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: {
        ...sendOptions,
        from: recipient.getAddress(),
        additionalScopes: [contractInstance.address],
      },
      profile: options?.profile,
    })
  }
}
