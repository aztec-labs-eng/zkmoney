import { computePartialAddress, ContractClassWithId, ContractInstance, ContractInstanceWithAddress, getContractClassFromArtifact, getContractInstanceFromInstantiationParams, PartialAddress } from "@aztec/stdlib/contract"
import { computeAddress, deriveKeys } from "@aztec/stdlib/keys"
import { SendToEmailContract } from "../artifacts/SendToEmail.js"
import {
  bytesToFields,
  EMAIL_LEN,
  stringToFixedByteArray,
  JwtInput,
  encodeJwtInput,
} from "../email/utils.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { TESTNET_TIMEOUT, WALLET_URL } from "../utils/constants.js"
import {
  PayToEmailSendTransactionResult,
  PayToEmailCreateTransactionResult,
  PayToEmailClaimTransactionResult,
  PayToEmailRefundTransactionResult,
} from "../utils/types.js"
import { assert } from "ts-essentials"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { ContractName, ContractService, DEFAULT_CONTRACTS } from "./contractService/index.js"
import { TokenService } from "./TokenService.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { FieldLike } from "@aztec/aztec.js/abi"
import { GasSettings } from "@aztec/stdlib/gas"
import { ProvenTx } from "../obsidion/ObsidionWalletTest.js"
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec/constants"

//THERE MAY BE A BIT OF DUPLICATION HERE WITH THE CONTRACT SERVICE
//Since the pay to email information is not in the contract service, this should be ok for now

const CLASS_ID = new Fr(0x27eed5689bd1f8a0bf6a5984ce6a4fef95987f3ce4030de2a42a8f60c712e0een)

export type PayLinkAsset = {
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

export type ConstructorParams = {
  amount: bigint
  emailhash: FieldLike
  token: AztecAddress
  email_registry_address: AztecAddress
  from_claimable: bigint
  until_claimable: bigint
}

export class PTENoDeployService extends ServiceBase {
  private contractService: ContractService = ContractService.getInstance()
  private sender: Account
  private tokenService: TokenService
  private emailRegistryAddress: AztecAddress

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
    asset: PayLinkAsset,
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

  public async getContractInstance(args: ConstructorParams): Promise<{instance: ContractInstanceWithAddress, secret: Fr, artifact: ContractArtifact}> {
    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.sendToEmail as ContractName,
    )
    const secret = Fr.random()
    const instance = await getContractInstanceFromInstantiationParams(
      artifact,
      {
        constructorArgs: [args.amount, args.emailhash, args.token, args.email_registry_address, args.from_claimable, args.until_claimable],
        salt: new Fr(0n),
        publicKeys: (await deriveKeys(secret)).publicKeys,
        // TODO: include salt in here
      }
    )
    // const contractClass = await getContractClassFromArtifact(artifact

    return { instance, secret, artifact }
  }

  /**
   * Create a Pay-to-Email contract in a non-blocking way
   * Try to do this without deploying the contract,
   * how can we do this with calling the constructor
   */
  public async createPayToEmail(
    email: string,
    amount: string,
    asset: PayLinkAsset,
    from_claimable: number,
    until_claimable: number,
    options?: MethodOptions,
  ): Promise<PayToEmailCreateTransactionResult> {
    if (email.length > this.MAX_EMAIL_LENGTH) {
      throw new Error("Email is too long")
    }

    this.emitInit()

    try {
      // Hash the email
      const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
      const emailFields = bytesToFields(emailBytes)
      const emailHash = poseidon2Hash(emailFields)

      // Convert amount
      const floatAmount = parseFloat(amount)
      if (isNaN(floatAmount) || floatAmount <= 0) {
        throw new Error("Invalid amount")
      }
      const amountWithDecimals = floatAmount * 10 ** asset.decimals
      const sendAmount = BigInt(Math.floor(amountWithDecimals))

      const constructorParams: ConstructorParams = {
        amount: sendAmount,
        emailhash: emailHash,
        token: AztecAddress.fromString(asset.address),
        email_registry_address: this.emailRegistryAddress,
        from_claimable: BigInt(from_claimable),
        until_claimable: BigInt(until_claimable),
      }

      // TODO: how to do this without deploying the contract
      const { instance, secret, artifact: payToEmailArtifact } = await this.getContractInstance(
        constructorParams
      )
      const payToEmailContract = await this.wallet.registerContract(instance, payToEmailArtifact, secret);
      const payToEmailAddress = payToEmailContract.address
      const payToEmailPartialAddress = await computePartialAddress(instance)

      if (!payToEmailPartialAddress) {
        throw new Error("Pay to email partial address is undefined")
      }

      const partialAddressStr = payToEmailPartialAddress.toString()

      // Initialize token contract
      console.log("asset.tokenType: ", asset.symbol)
      const authwit = await this.tokenService.constructTransferCallAuthwit(
        asset,
        sendAmount,
        this.sender.getAddress(),
        payToEmailAddress,
      )

      this.emitProveAndSend()

      console.log('sendtoemail address: ', payToEmailAddress.toString())
      console.log('sender address: ', this.sender.getAddress().toString())

      // const executionPayload = await deployMethod.request(deployOptions);
      // executionPayload.authWitnesses = [authwit];
      // const tx = new SentTx(this.wallet, async () => this.wallet.sendTx(executionPayload, {
      //   from: this.sender.getAddress(),
      // }))
      const pte = SendToEmailContract.at(instance.address, payToEmailArtifact, this.wallet)

      const interaction = pte.methods.constructor(constructorParams.amount, constructorParams.emailhash, constructorParams.token, constructorParams.email_registry_address, constructorParams.from_claimable, constructorParams.until_claimable)

      const executionPayload = await interaction.request({ authWitnesses: [authwit] })

      // const chainInfo = await this.wallet.getChainInfo()
      const gasSettings = GasSettings.default({
        maxFeesPerGas: await this.wallet.node.getCurrentBaseFees()
      });

      const txRequest = await this.sender.createTxExecutionRequest(
        executionPayload,
        gasSettings,
        {
          txNonce: Fr.random(),
          cancellable: false,
          feePaymentMethodOptions: AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE,
        },
      );

      const txProvingResult = await this.wallet.pxe.proveTx(txRequest);
      const provenTx = new ProvenTx(
        this.wallet.node,
        await txProvingResult.toTx(),
        txProvingResult.getOffchainEffects(),
        txProvingResult.stats,
      );

      const offchainEffects = provenTx.offchainEffects

      console.log("offchainEffects: ", offchainEffects)

      // Lets see what we can do with these offchain effects.

      if (offchainEffects.length === 0) {
        throw new Error("No offchain effects found")
      }

      const firstEffect = offchainEffects[0]!
      const ciphertext = firstEffect.data.slice(2, PRIVATE_LOG_CIPHERTEXT_LEN)
      // const ciphertext = firstEffect.data
      console.log("ciphertext: ", ciphertext)
      console.log("firstEffect.data: ", firstEffect.data)




      const sentTx = provenTx.send()


      const txHash = (await sentTx.getTxHash()).toString()
      const senderAddress = this.sender.getAddress().toString()

      // now we dont deploy, we need to include the initialisation params
      const initHash = instance.initializationHash
      const classID = instance.currentContractClassId // This will be known

      // Return immediately with pay to email data + a promise for completion
      return {
        txPromise: sentTx
          .wait({ timeout: TESTNET_TIMEOUT })
          .then(() => {
            this.emitSuccess(txHash)
            return {
              txHash,
              payToEmailSecret: secret.toString(),
              senderAddress,
              partialAddress: partialAddressStr,
              email,
              tokenAddress: asset.address,
              initHash: initHash.toString(),
              classID: classID.toString(),
              ciphertext: ciphertext,
            }
          })
          .catch((error) => {
            console.error("Pay-to-email creation failed during wait:", error)
            this.emitFailed(txHash)
            throw error
          }),
        txHash: Promise.resolve(txHash),
        payToEmailSecret: secret.toString(),
        senderAddress,
        partialAddress: partialAddressStr,
        email,
        tokenAddress: asset.address,
        initHash: initHash.toString(),
        classID: classID.toString(),
        ciphertext: ciphertext,
      }
    } catch (error) {
      console.error("Pay-to-email creation failed:", error)
      this.emitFailed(undefined)
      throw error
    }
  }
  /**
   * Claim a payment using email verification
   */
  public async claimPayment(
    payToEmailSecretStr: string,
    senderAddressStr: string,
    partialAddressStr: string,
    tokenAddressStr: string,
    initHashStr: string,
    classIDStr: string,
    jwt: JwtInput,
    recipient: Account,
    options?: MethodOptions,
  ): Promise<PayToEmailClaimTransactionResult> {
    this.emitInit()

    const secret = Fr.fromString(payToEmailSecretStr)
    const paddy: PartialAddress = Fr.fromString(partialAddressStr)
    const initHash = Fr.fromString(initHashStr)
    const classID = Fr.fromString(classIDStr)

    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.sendToEmail,
    )
    const payToEmailAddress = await this.getPayToEmailContractData(secret, paddy, initHash, classID, artifact)
    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.sendToEmail, payToEmailAddress)
    await this.tokenService.fetchTokenInformation(tokenAddressStr)

    console.log("payToEmailAddress: ", payToEmailAddress.toString())

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)

    const payToEmailInstance = SendToEmailContract.at(payToEmailAddress, artifact, this.wallet)

    const interaction = payToEmailInstance.methods.claim(encodeJwtInput(jwt))

    const sim = await interaction.simulate({ from: recipient.getAddress() })
    console.log("sim: ", sim)

    const initFn = async () => {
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

  /**
   * Generate a payment link for sharing
   */
  public generatePaymentLink(
    payToEmailSecret: string,
    senderAddress: string,
    partialAddress: string,
    tokenAddress: string,
  ): string {
    // Create base URL with origin only
    const baseUrl = typeof window !== "undefined" ? window.location.origin : WALLET_URL
    if (!baseUrl) {
      throw new Error("Cannot generate payment link: window.location.origin is not available")
    }

    // Create URL parameters
    const params = new URLSearchParams()
    params.append("secret", payToEmailSecret)
    params.append("sender", senderAddress)
    params.append("partial", partialAddress)
    params.append("token", tokenAddress)
    const queryString = params.toString()

    // Generate URL
    return `${baseUrl}/email_payments?${queryString}`
  }

  private async getPayToEmailContractData(
    payToEmailSecret: Fr,
    partialAddress: PartialAddress,
    initHash: Fr,
    classID: Fr,
    artifact: ContractArtifact,
  ) {
    const registerAccount = await this.wallet.pxe.registerAccount(payToEmailSecret, partialAddress)

    // Register both contract instances and artifacts in a more concise way
    const instance = await this.registerPayToEmailContractData(payToEmailSecret, partialAddress, artifact, initHash, classID)

    console.log("registerAccount: ", registerAccount)
    // console.log("registerSender: ", registerSender)
    assert(registerAccount, "failed to register the account in the pxe")
    // assert(registerSender, "failed to register the sender in the pxe")

    return instance.address
  }

  /**
   * Helper method to register contract artifacts and instances
   */
  private async registerPayToEmailContractData(
    secret: Fr,
    partialAddress: PartialAddress,
    artifact: ContractArtifact,
    initHash: Fr,
    classID: Fr,
  ): Promise<ContractInstanceWithAddress> {
    // Get contract metadata
    const payToEmailPublicKeys = (await deriveKeys(secret)).publicKeys
    const payToEmailAddress = await computeAddress(payToEmailPublicKeys, partialAddress)

    // let metadata = await this.wallet.pxe.getContractMetadata(payToEmailAddress)
    // console.log("Contract metadata for", payToEmailAddress.toString(), ":", metadata)

    // reconstruct the instance
    const instance : ContractInstanceWithAddress = {
      currentContractClassId: classID,
      originalContractClassId: classID,
      initializationHash: initHash,
      publicKeys: payToEmailPublicKeys,
      salt: new Fr(0n),
      deployer: AztecAddress.ZERO,
      version: 1,
      address: payToEmailAddress,
    }

    // Fetch contract instance if not found
    // TODO: this is going to have to change, if it is not deployed
    // console.log("metadata: ", metadata)
    // if (!metadata.contractInstance) {
    //   metadata.contractInstance = await this.wallet.node.getContract(contractAddress)
    //   console.log("Fetched contract instance:", metadata.contractInstance)
    //   console.log("Contract instance class ID:", metadata.contractInstance?.currentContractClassId)
    // }
    await this.wallet.registerContract(instance, artifact, secret);

    return instance
  }
}
