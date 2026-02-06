import { computePartialAddress, ContractClassWithId, ContractInstanceWithAddress, getContractClassFromArtifact, getContractInstanceFromInstantiationParams, PartialAddress } from "@aztec/stdlib/contract"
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
import { BatchCall, DeployOptions, SendInteractionOptions, SentTx } from "@aztec/aztec.js/contracts"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { getMessageHashFromIntent } from "@aztec/aztec.js/authorization"
import { FieldLike } from "@aztec/aztec.js/abi"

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
    asset: PayToEmailAsset,
    from_claimable: number,
    until_claimable: number,
    options?: MethodOptions,
  ): Promise<PayToEmailCreateTransactionResult> {
    if (email.length > this.MAX_EMAIL_LENGTH) {
      throw new Error("Email is too long")
    }

    this.emitInit()

    try {
      // Generate random secret for pay to email account
      // const secret = Fr.random()
      // const secretStr = secret.toString()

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

      // Derive public keys for pay to email account
      // const payToEmailPublicKeys = (await deriveKeys(secret)).publicKeys
      // const payToEmailArtifact = await this.contractService.getArtifactForContract(
      //   DEFAULT_CONTRACTS.sendToEmail as ContractName,
      // )

      // Initialize the deployment method
      // const deployMethod = SendToEmailContract.deployWithPublicKeys(
      //   payToEmailPublicKeys,
      //   this.wallet,
      //   payToEmailArtifact,
      //   sendAmount,
      //   emailHash,
      //   AztecAddress.fromString(asset.address),
      //   this.emailRegistryAddress,
      //   from_claimable,
      //   until_claimable,
      // )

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



      // const salt = Fr.random();

      // // Register the not-yet-deployed contract
      // const deployOptions: DeployOptions = {
      //   from: this.sender.getAddress(),
      //   skipClassPublication: false,
      //   skipInstancePublication: false,
      //   skipInitialization: false,
      //   contractAddressSalt: salt,
      // }
      // const instance = await deployMethod.getInstance(deployOptions)
      const payToEmailContract = await this.wallet.registerContract(instance, payToEmailArtifact, secret);
      const payToEmailAddress = payToEmailContract.address
      const payToEmailPartialAddress = await computePartialAddress(instance)

      if (!payToEmailPartialAddress) {
        throw new Error("Pay to email partial address is undefined")
      }



      const partialAddressStr = payToEmailPartialAddress.toString()

      // Initialize token contract
      console.log("asset.tokenType: ", asset.symbol)
      const tokenArtifact = await this.contractService.getArtifactForContract(
        asset.symbol as ContractName,
      )
      const tokenInstance = await this.contractService.getContractWithArtifactAndAddress(
        AztecAddress.fromString(asset.address),
        this.wallet,
        tokenArtifact,
      )

      // Create the transfer call
      const tokenTransferCall = tokenInstance.methods.transfer_private_to_private(
        this.sender.getAddress(),
        payToEmailAddress,
        sendAmount,
        0,
      )

      // i am not convinced by this
      const authwit = await this.wallet.createAuthWit(this.sender.getAddress(), { caller: payToEmailAddress, call: await tokenTransferCall.getFunctionCall() });

      this.emitProveAndSend()

      console.log('sendtoemail address: ', payToEmailAddress.toString())
      console.log('sender address: ', this.sender.getAddress().toString())

      // const executionPayload = await deployMethod.request(deployOptions);
      // executionPayload.authWitnesses = [authwit];
      // const tx = new SentTx(this.wallet, async () => this.wallet.sendTx(executionPayload, {
      //   from: this.sender.getAddress(),
      // }))
      const pte = SendToEmailContract.at(instance.address, payToEmailArtifact, this.wallet)

      // simulate
      const sim = await pte.methods.constructor(constructorParams.amount, constructorParams.emailhash, constructorParams.token, constructorParams.email_registry_address, constructorParams.from_claimable, constructorParams.until_claimable).simulate({ from: this.sender.getAddress(), authWitnesses: [authwit] })


      const prof = this.profileInteraction(pte.methods.constructor(constructorParams.amount, constructorParams.emailhash, constructorParams.token, constructorParams.email_registry_address, constructorParams.from_claimable, constructorParams.until_claimable), { from: this.sender.getAddress(), authWitnesses: [authwit] })
      console.log("prof: ", prof)

      console.log("sim: ", sim)

      const tx = pte.methods.constructor(constructorParams.amount, constructorParams.emailhash, constructorParams.token, constructorParams.email_registry_address, constructorParams.from_claimable, constructorParams.until_claimable).send({ from: this.sender.getAddress(), authWitnesses: [authwit] })


      const txHash = (await tx.getTxHash()).toString()
      const senderAddress = this.sender.getAddress().toString()

      // Return immediately with pay to email data + a promise for completion
      return {
        txPromise: tx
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
    jwt: JwtInput,
    recipient: Account,
    options?: MethodOptions,
  ): Promise<PayToEmailClaimTransactionResult> {
    this.emitInit()

    const secret = Fr.fromString(payToEmailSecretStr)
    const paddy: PartialAddress = Fr.fromString(partialAddressStr)
    const sender = AztecAddress.fromString(senderAddressStr)

    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.sendToEmail,
    )
    const payToEmailAddress = await this.getPayToEmailContractData(secret, sender, paddy, artifact)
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

  public async initializePayToEmailAccount(
    admin: Account,
    options?: MethodOptions,
  ) {
    try {
      const secret = Fr.random()
      const pubKeys = (await deriveKeys(secret)).publicKeys
      const emailHash = Fr.random()
      const randomAddress = await AztecAddress.random()
      let amount = 0

      const artifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.sendToEmail,
      )

      const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)

      // Create the deployment method with clearly defined parameters
      // Contract expects Unix timestamps in seconds, not milliseconds
      // Note: ALLOWED_TIME in contract is 100 seconds, so window must be <= 100 seconds
      const nowSeconds = Math.floor(Date.now() / 1000)
      const claimWindowSeconds = 90 // 90 seconds, within the 100 second limit
      const payToEmail = SendToEmailContract.deployWithOpts(
        {
          publicKeys: pubKeys,
          wallet: this.wallet,
          artifact: artifact,
          method: "deploy_constructor",
        }
      )


      console.log("Registering pay to email contract...")

        const instance = await payToEmail.getInstance()
      const partialAddress = await payToEmail.partialAddress

      if (!partialAddress) {
        throw new Error("Partial address is undefined")
      }

      console.log("Registering contract instance...")
      await this.wallet.pxe.registerContract({
        instance: instance,
        artifact: artifact,
      })

      console.log("Registering account with secret...")
      await this.wallet.pxe.registerAccount(secret, partialAddress)

      console.log("Sending deployment transaction...")

      // Profile if requested
      if (options?.profile) {
        await this.profileInteraction(payToEmail, { from: admin.getAddress() })
      }

      const deployOptions: SendInteractionOptions = {
        from: admin.getAddress(),
        fee: sendOptions.fee,
      }
      // TEST : simulate the deployment
      // await payToEmail.simulate({from: admin.getAddress()})

      await payToEmail.send(deployOptions).wait()
      console.log("PayToEmail account initialized successfully")
    } catch (error) {
      console.error("Error initializing PayToEmail account:", error)
      throw error
    }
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
    senderAddress: AztecAddress,
    partialAddress: PartialAddress,
    artifact: ContractArtifact,
  ) {
    const registerAccount = await this.wallet.pxe.registerAccount(payToEmailSecret, partialAddress)
    const registerSender = await this.wallet.pxe.registerSender(senderAddress)

    const payToEmailPublicKeys = (await deriveKeys(payToEmailSecret)).publicKeys
    const payToEmailAddress = await computeAddress(payToEmailPublicKeys, partialAddress)

    // Register both contract instances and artifacts in a more concise way
    await this.registerPayToEmailContractData(payToEmailAddress, artifact)

    console.log("registerAccount: ", registerAccount)
    console.log("registerSender: ", registerSender)
    assert(registerAccount, "failed to register the account in the pxe")
    assert(registerSender, "failed to register the sender in the pxe")

    return payToEmailAddress
  }

  /**
   * Helper method to register contract artifacts and instances
   */
  private async registerPayToEmailContractData(
    contractAddress: AztecAddress,
    artifact: ContractArtifact,
  ) {
    // Get contract metadata
    let metadata = await this.wallet.pxe.getContractMetadata(contractAddress)
    console.log("Contract metadata for", contractAddress.toString(), ":", metadata)

    // Fetch contract instance if not found
    // TODO: this is going to have to change, if it is not deployed
    console.log("metadata: ", metadata)
    if (!metadata.contractInstance) {
      metadata.contractInstance = await this.wallet.node.getContract(contractAddress)
      console.log("Fetched contract instance:", metadata.contractInstance)
      console.log("Contract instance class ID:", metadata.contractInstance?.currentContractClassId)
    }

    if (!metadata.contractInstance) {
      throw new Error(`Contract instance not found for address ${contractAddress.toString()}`)
    }

    // Register contract class and instance
    await this.wallet.pxe.registerContractClass(artifact)
    await this.wallet.pxe.registerContract({
      instance: metadata.contractInstance,
      artifact,
    })

    console.log("Registered contract at address:", contractAddress.toString())
  }
}
