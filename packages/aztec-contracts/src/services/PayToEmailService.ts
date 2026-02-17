import { PartialAddress } from "@aztec/stdlib/contract"
import { computeAddress, deriveKeys } from "@aztec/stdlib/keys"
import { SendToEmailContract } from "../artifacts/SendToEmail.js"
import { EncodedJwtInput } from "../email/utils.js"
import {
  PayToEmailSendTransactionResult,
  PayToEmailClaimTransactionResult,
  PayToEmailRefundTransactionResult,
} from "../utils/types.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { ContractName, ContractService, DEFAULT_CONTRACTS } from "./contractService/index.js"
import { TokenService } from "./TokenService.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"

//THERE MAY BE A BIT OF DUPLICATION HERE WITH THE CONTRACT SERVICE
//Since the pay to email information is not in the contract service, this should be ok for now

// SendToEmail contract class ID
const SEND_TO_EMAIL_CLASS_ID = new Fr(
  0x27eed5689bd1f8a0bf6a5984ce6a4fef95987f3ce4030de2a42a8f60c712e0een,
)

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
   * Claim a payment using email verification
   */
  public async claimPayment(
    secret: Fr,
    initHash: Fr,
    tokenAddress: AztecAddress,
    proof: EncodedJwtInput,
    recipient: Account,
    options?: MethodOptions,
  ): Promise<PayToEmailClaimTransactionResult> {
    this.emitInit()

    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.sendToEmail,
    )

    const payToEmailAddress = await this.registerPaylinkContract(secret, initHash, artifact)
    this.contractAddress = payToEmailAddress

    console.log("payToEmailAddress: ", payToEmailAddress.toString())

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)
    const payToEmailInstance = await SendToEmailContract.at(
      payToEmailAddress,
      artifact,
      this.wallet,
    )

    const initFn = async () => {
      const interaction = payToEmailInstance.methods.claim(
        proof,
        tokenAddress,
        this.emailRegistryAddress,
      )
      return { interaction }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: { ...sendOptions, from: recipient.getAddress() },
      profile: options?.profile,
    })
  }

  /**
   * Refund a payment back to the sender
   */
  public async refundPayment(
    payToEmailSecretStr: string,
    partialAddressStr: string,
    account: Account,
    options?: MethodOptions,
  ): Promise<PayToEmailRefundTransactionResult> {
    this.emitInit()

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)

    const secret = Fr.fromString(payToEmailSecretStr)
    const paddy: PartialAddress = Fr.fromString(partialAddressStr)

    await this.wallet.pxe.registerAccount(secret, paddy)

    const payToEmailPublicKeys = (await deriveKeys(secret)).publicKeys
    const payToEmailAddress = await computeAddress(payToEmailPublicKeys, paddy)
    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.sendToEmail as ContractName,
    )

    const payToEmailInstance = SendToEmailContract.at(payToEmailAddress, artifact, this.wallet)

    // Check if the waiting period has passed
    // try {
    //   const call = await payToEmailInstance.methods.check_timestamp().getFunctionCall()
    //   await this.wallet.simulatePublicCall(call)
    // } catch (timeStampError: any) {
    //   if (
    //     timeStampError.message?.includes("Refund is not allowed yet") ||
    //     (typeof timeStampError.message === "string" &&
    //       timeStampError.message.includes("invalid_type") &&
    //       timeStampError.message.includes("functionSelector"))
    //   ) {
    //     throw new Error(
    //       `This payment cannot be refunded yet. Refunds are only available after a waiting period.`,
    //     )
    //   }
    //   throw timeStampError
    // }

    const initFn = async () => {
      const interaction = payToEmailInstance.methods.refund_deposit()
      return { interaction }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: { ...sendOptions, from: this.sender.getAddress() },
      profile: options?.profile,
    })
  }
}
