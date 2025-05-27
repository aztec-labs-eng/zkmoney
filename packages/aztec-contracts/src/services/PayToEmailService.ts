import {
  AccountWallet,
  AztecAddress,
  Fr,
  SendMethodOptions,
  Wallet,
  BatchCall,
  deriveKeys,
  PXE,
  DeployOptions,
  ContractArtifact,
  TxStatus,
  loadContractArtifact,
  NoirCompiledContract,
} from "@aztec/aztec.js"
import { PartialAddress } from "@aztec/stdlib/contract"
import { computeAddress } from "@aztec/stdlib/keys"
import { EventEmitter } from "eventemitter3"
import { AccountEscrowContract } from "../artifacts/AccountEscrow.js"
import { bytesToFields, EMAIL_LEN, stringToFixedByteArray, JwtInput } from "../email/utils.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { TESTNET_TIMEOUT } from "../utils/constants.js"
import { createAsyncTransaction } from "../utils/helper.js"
import {
  PayToEmailSendTransactionResult,
  PayToEmailCreateTransactionResult,
  PayToEmailClaimTransactionResult,
  PayToEmailRefundTransactionResult,
} from "../utils/types.js"
import { simulatePublicCall } from "../utils/simulatePublic.js"
import { KernelAccountWalletWithKey } from "../kernel/KernelAccountWalletWithKey.js"
import { AztecNode } from "@aztec/stdlib/interfaces/client"
import assert from "assert"
import { TokenTransactionService } from "./TokenTransactionService.js"
import { ContractName, ContractService } from "./ContractService.js"

//THERE MAY BE A BIT OF DUPLICATION HERE WITH THE CONTRACT SERVICE
//Since the escrow information is not in the contract service, this should be ok for now

export type Asset = {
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

export class PayToEmailService extends EventEmitter {
  private sender: AccountWallet
  private pxe: PXE
  private node: AztecNode
  private escrowContract?: AccountEscrowContract
  private tokenService: TokenTransactionService
  private contractService: ContractService

  private MAX_EMAIL_LENGTH = 64

  constructor(
    sender: AccountWallet,
    node: AztecNode,
    pxe: PXE,
    tokenType: string,
    tokenService: TokenTransactionService,
    escrowContract?: AccountEscrowContract,
    emailRegistryAddress?: AztecAddress,
  ) {
    super()
    this.sender = sender
    this.pxe = pxe
    this.node = node
    this.escrowContract = escrowContract
    this.tokenService = tokenService
    // Initialize ContractService and TokenService
    this.contractService = ContractService.getInstance(node, pxe, "sandbox")
  }

  /**
   * Send tokens directly to a wallet address in a non-blocking way
   */
  public async sendDirectToAddress(
    recipientAddress: string,
    amount: string,
    asset: Asset,
    email?: string,
    options?: SendMethodOptions,
  ): Promise<PayToEmailSendTransactionResult> {
    // Emit initial status
    this.emit("status", "initializing", 10)

    // Validate and convert amount
    let sendAmount: bigint
    try {
      const floatAmount = parseFloat(amount)
      if (isNaN(floatAmount) || floatAmount <= 0) {
        throw new Error("Invalid amount")
      }
      const amountWithDecimals = floatAmount * 10 ** asset.decimals
      sendAmount = BigInt(Math.floor(amountWithDecimals))
    } catch (amountError) {
      throw new Error("Invalid amount format")
    }

    const artifact = await this.contractService.getArtifactForContract(asset.symbol as ContractName)
    const tokenContract = await this.contractService.getContractWithArtifactAndAddress(
      AztecAddress.fromString(asset.address),
      this.sender,
      artifact,
    )

    return createAsyncTransaction(
      // Initialization function
      async () => {
        try {
          // Initialize token contract
          const tokenInstance = await tokenContract.at(
            AztecAddress.fromString(asset.address),
            this.sender as Wallet,
          )

          this.emit("status", "simulating", 20)

          // Create transfer method
          const transferMethod = tokenInstance.methods.transfer_private_to_private(
            this.sender.getAddress(),
            AztecAddress.fromString(recipientAddress),
            sendAmount,
            0,
          )

          this.emit("status", "proving and sending", 50)

          // Send transaction but don't await yet
          const tx = await transferMethod.send({ ...options })

          // Get tx hash immediately
          const txHash = await tx.getTxHash()

          return { tx, txHash: txHash.toString() }
        } catch (error) {
          console.error("Direct transfer initialization failed:", error)
          this.emit("status", "failed", 100, undefined)
          throw error
        }
      },
      // Wait function
      async ({ tx, txHash }) => {
        try {
          this.emit("status", "mining", 80)

          // This is the part that will happen in the background

          const receipt = await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })

          assert(receipt, "failed to get the receipt")

          // Check transaction status
          if (receipt.status !== TxStatus.SUCCESS) {
            this.emit("status", "failed", 100, txHash)
            throw new Error("Transaction failed")
          }

          this.emit("status", "success", 100, txHash)

          return {
            txHash,
            email: email || null,
          }
        } catch (error) {
          console.error("Direct transfer failed during wait:", error)
          this.emit("status", "failed", 100, txHash)
          throw error
        }
      },
    )
  }

  private async createPayToEmailTransaction<T extends { tx: any }>(
    initFn: () => Promise<
      T & {
        txHash: string
        escrowSecret: string
        senderAddress: string
        partialAddress: string
        email: string
        tokenAddress: string
      }
    >,
    waitFn: (result: T & { txHash: string }) => Promise<{
      txHash: string
      escrowSecret: string
      senderAddress: string
      partialAddress: string
      email: string
      tokenAddress: string
    }>,
  ): Promise<PayToEmailCreateTransactionResult> {
    // Execute initialization once and store result
    const initResult = await initFn()

    // Chain the promises for the full result
    const txPromise = waitFn(initResult)

    // Return both promises and the additional fields
    return {
      txPromise,
      txHash: Promise.resolve(initResult.txHash),
      escrowSecret: initResult.escrowSecret,
      senderAddress: initResult.senderAddress,
      partialAddress: initResult.partialAddress,
      email: initResult.email,
      tokenAddress: initResult.tokenAddress,
    }
  }

  /**
   * Create a Pay-to-Email escrow in a non-blocking way
   */
  public async createPayToEmail(
    email: string,
    amount: string,
    asset: Asset,
    options?: SendMethodOptions,
  ): Promise<PayToEmailCreateTransactionResult> {
    if (email.length > this.MAX_EMAIL_LENGTH) {
      throw new Error("Email is too long")
    }

    this.emit("status", "initializing", 10)

    return this.createPayToEmailTransaction(
      // Initialization function
      async () => {
        try {
          // Generate random secret for escrow account
          const secret = Fr.random()
          const secretStr = secret.toString()

          // Hash the email
          const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
          const emailFields = bytesToFields(emailBytes)
          const emailHash = poseidon2Hash(emailFields)

          // Convert amount
          let sendAmount: bigint
          try {
            const floatAmount = parseFloat(amount)
            if (isNaN(floatAmount) || floatAmount <= 0) {
              throw new Error("Invalid amount")
            }
            const amountWithDecimals = floatAmount * 10 ** asset.decimals
            sendAmount = BigInt(Math.floor(amountWithDecimals))
          } catch (amountError) {
            throw new Error("Invalid amount format")
          }

          // Derive public keys for escrow account
          const escrowPublicKeys = (await deriveKeys(secret)).publicKeys

          // const preartifact = await import(
          //   "../../contracts/account_escrow/target/account_escrow-AccountEscrow.json"
          // )
          // const artifacta = loadContractArtifact(preartifact as unknown as NoirCompiledContract)
          const artifacta = await this.contractService.getArtifactForContract(
            "AccountEscrow" as ContractName,
          )

          // Set the artifact on the AccountEscrowContract class
          AccountEscrowContract.artifact = artifacta

          // Initialize the deployment method
          const deployMethod = AccountEscrowContract.deployWithPublicKeys(
            escrowPublicKeys,
            this.sender,
            sendAmount,
            emailHash,
            AztecAddress.fromString(asset.address),
            artifacta,
          )
          const deployOptions: DeployOptions = {
            skipClassRegistration: false,
            skipPublicDeployment: false,
            skipInitialization: false,
          }
          // Register the not-yet-deployed contract
          const escrowContract = await deployMethod.register(deployOptions)

          // Get the address that the contract will have once deployed
          const escrowAddress = escrowContract.address
          const escrowPartialAddress = await escrowContract.partialAddress
          const partialAddressStr = escrowPartialAddress.toString()

          // Register the contract account with PXE
          await this.pxe.registerAccount(secret, escrowPartialAddress)

          // Initialize token contract
          console.log("asset.tokenType: ", asset.symbol)
          const artifact = await this.contractService.getArtifactForContract(
            asset.symbol as ContractName,
          )
          const tokenInstance = await this.contractService.getContractWithArtifactAndAddress(
            AztecAddress.fromString(asset.address),
            this.sender,
            artifact,
          )

          this.emit("status", "constructing", 20)

          // Create the transfer call
          const transferMethod = tokenInstance
            .withWallet(this.sender)
            .methods.transfer_private_to_private(
              this.sender.getAddress(),
              escrowAddress,
              sendAmount,
              0,
            )

          // Batch the deployment and transfer together
          try {
            const deployTx = new BatchCall(this.sender, [deployMethod, transferMethod])

            this.emit("status", "proving and sending", 40)

            const deployTxSend = deployTx.send({ ...options })

            // Get the transaction hash immediately
            const txHash = (await deployTxSend.getTxHash()).toString()

            return {
              tx: deployTxSend,
              txHash,
              escrowSecret: secretStr,
              senderAddress: this.sender.getAddress().toString(),
              partialAddress: partialAddressStr,
              email: email,
              tokenAddress: asset.address,
            }
          } catch (batchError) {
            console.error("Batch execution failed:", batchError)
            this.emit("status", "failed", 100, undefined)
            throw batchError
          }
        } catch (error) {
          console.error("Pay-to-email creation failed:", error)
          this.emit("status", "failed", 100, undefined)
          throw error
        }
      },
      // Wait function
      async ({ tx, txHash, escrowSecret, senderAddress, partialAddress, email, tokenAddress }) => {
        try {
          this.emit("status", "mining", 80)

          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })

          this.emit("status", "success", 100, txHash)

          // Return all the important details
          return {
            txHash,
            escrowSecret,
            senderAddress,
            partialAddress,
            email,
            tokenAddress,
          }
        } catch (error) {
          console.error("Pay-to-email creation failed during wait:", error)
          this.emit("status", "failed", 100, txHash)
          throw error
        }
      },
    )
  }

  /**
   * Claim a payment using email verification
   */
  public async claimPayment(
    escrowSecretStr: string,
    senderAddressStr: string,
    partialAddressStr: string,
    tokenAddressStr: string,
    jwt: JwtInput,
    emailRegistryAddress: AztecAddress,
    recipient: KernelAccountWalletWithKey | AccountWallet,
    options?: SendMethodOptions,
  ): Promise<PayToEmailClaimTransactionResult> {
    this.emit("status", "initializing", 10)

    return createAsyncTransaction(
      // Initialization function
      async () => {
        try {
          const secret = Fr.fromString(escrowSecretStr)
          const paddy: PartialAddress = Fr.fromString(partialAddressStr)
          const sender = AztecAddress.fromString(senderAddressStr)
          const tokenAddress = AztecAddress.fromString(tokenAddressStr)
          this.emit("status", "signing", 20)

          console.log("emailRegistryAddress: ", emailRegistryAddress.toString())

          // const preartifact = await import(
          //   "../../contracts/account_escrow/target/account_escrow-AccountEscrow.json"
          // )
          // const artifact = loadContractArtifact(preartifact as unknown as NoirCompiledContract)
          const artifact = await this.contractService.getArtifactForContract(
            "AccountEscrow" as ContractName,
          )

          AccountEscrowContract.artifact = artifact

          // Register account and sender with PXE
          const escrowAddress = await this.getEscrowContractData(
            secret,
            sender,
            paddy,
            tokenAddress,
            artifact,
          )
          await this.tokenService.importTokenContract(tokenAddress)

          console.log("escrowAddress: ", escrowAddress.toString())

          // Initialize the escrow contract
          const escrowInstance = await AccountEscrowContract.at(escrowAddress, recipient, artifact)
          this.emit("status", "proving and sending", 40)

          // Prepare the claim transaction
          const claimTx = escrowInstance.methods.claim(jwt as any, emailRegistryAddress)

          // Execute the transaction
          const claimTxSend = claimTx.send({ ...options })

          // Get the transaction hash immediately
          const txHash = (await claimTxSend.getTxHash()).toString()

          return { tx: claimTxSend, txHash }
        } catch (executionError: any) {
          // Check for specific error messages
          if (executionError.message?.includes("No notes to claim for this email hash")) {
            throw new Error(
              "No funds available to claim. This payment may have already been claimed, refunded, or for another email.",
            )
          } else if (executionError.message?.includes("unable to be added to state")) {
            throw new Error(
              "Transaction simulation failed. This could be because the funds have already been claimed.",
            )
          }

          console.error("Claim execution failed:", executionError)
          this.emit("status", "failed", 100, undefined)
          throw executionError
        }
      },
      // Wait function
      async ({ tx, txHash }) => {
        try {
          this.emit("status", "mining", 80)

          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })

          this.emit("status", "success", 100, txHash)

          return { txHash }
        } catch (error) {
          console.error("Payment claim failed during wait:", error)
          this.emit("status", "failed", 100, txHash)
          throw error
        }
      },
    )
  }

  /**
   * Refund a payment back to the sender
   */
  public async refundPayment(
    escrowSecretStr: string,
    partialAddressStr: string,
    emailHash: string,
    account: KernelAccountWalletWithKey,
    options?: SendMethodOptions,
  ): Promise<PayToEmailRefundTransactionResult> {
    this.emit("status", "initializing", 10)

    return createAsyncTransaction(
      // Initialization function
      async () => {
        try {
          // Process email hash
          const emailHashField = this.processEmailHash(emailHash)

          // Create the secret Fr from stored string
          const secret = Fr.fromString(escrowSecretStr)
          const paddy: PartialAddress = Fr.fromString(partialAddressStr)

          this.emit("status", "signing", 20)

          // Register the escrow account with PXE
          await this.pxe.registerAccount(secret, paddy)

          // Initialize the escrow contract instance
          const escrowPublicKeys = (await deriveKeys(secret)).publicKeys
          const escrowAddress = await computeAddress(escrowPublicKeys, paddy)
          // const preartifact = await import(
          //   "../../contracts/account_escrow/target/account_escrow-AccountEscrow.json"
          // )
          // const artifact = loadContractArtifact(preartifact as unknown as NoirCompiledContract)
          const artifact = await this.contractService.getArtifactForContract(
            "AccountEscrow" as ContractName,
          )

          // Set the artifact on the AccountEscrowContract class
          AccountEscrowContract.artifact = artifact

          const escrowContract = await AccountEscrowContract.at(
            escrowAddress,
            this.sender,
            artifact,
          )

          try {
            // Check if the waiting period has passed
            this.emit("status", "checking", 30)
            // const timestampCheck = await escrowContract.methods.check_timestamp().simulate()

            // const preartifacta = await import(
            //   "../../contracts/account_escrow/target/account_escrow-AccountEscrow.json"
            // )
            // const artifacta = loadContractArtifact(preartifacta as unknown as NoirCompiledContract)
            const artifact = await this.contractService.getArtifactForContract(
              "AccountEscrow" as ContractName,
            )

            //TODO: Turn this into a publicsimulation call directly with the account
            const functionSignature = "check_timestamp()"
            await simulatePublicCall(account, artifact, functionSignature, escrowAddress, [])

            // If we get here, timestamp check passed, proceed with refund
            this.emit("status", "constructing", 40)

            // Call the refund_deposit method
            const refundTx = escrowContract.methods.refund_deposit(emailHashField)

            this.emit("status", "proving and sending", 60)

            const refundTxSend = refundTx.send({ ...options })

            // Get the transaction hash immediately
            const txHash = (await refundTxSend.getTxHash()).toString()

            return { tx: refundTxSend, txHash }
          } catch (timeStampError: any) {
            // Handle timestamp error (waiting period not passed)
            if (
              timeStampError.message?.includes("Refund is not allowed yet") ||
              (typeof timeStampError.message === "string" &&
                timeStampError.message.includes("invalid_type") &&
                timeStampError.message.includes("functionSelector"))
            ) {
              // Provide a friendly message about waiting period
              throw new Error(
                `This payment cannot be refunded yet. Refunds are only available after a waiting period.`,
              )
            }

            // Forward other errors
            throw timeStampError
          }
        } catch (error) {
          console.error("Payment refund failed:", error)
          this.emit("status", "failed", 100, undefined)
          throw error
        }
      },
      // Wait function
      async ({ tx, txHash }) => {
        try {
          this.emit("status", "mining", 80)

          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })

          this.emit("status", "success", 100, txHash)

          return { txHash }
        } catch (error) {
          console.error("Payment refund failed during wait:", error)
          this.emit("status", "failed", 100, txHash)
          throw error
        }
      },
    )
  }

  public async initializeBurnerAccount(
    admin: AccountWallet,
    pxe: PXE,
    options?: SendMethodOptions,
  ) {
    try {
      const secret = Fr.random()
      const pubKeys = (await deriveKeys(secret)).publicKeys
      const emailHash = Fr.random()
      let amount = 0

      // const preartifact = await import(
      //   "../../contracts/account_escrow/target/account_escrow-AccountEscrow.json"
      // )
      // const artifact = loadContractArtifact(preartifact as unknown as NoirCompiledContract)
      const artifact = await this.contractService.getArtifactForContract(
        "AccountEscrow" as ContractName,
      )

      // Set the artifact on the AccountEscrowContract class
      AccountEscrowContract.artifact = artifact

      // Create the deployment method with clearly defined parameters
      const escrow = AccountEscrowContract.deployWithPublicKeys(
        pubKeys,
        admin as Wallet,
        amount,
        emailHash,
        admin.getAddress(),
        artifact,
      )

      console.log("Registering escrow contract...")

      // Register the contract class first
      await escrow.register({ skipClassRegistration: false })

      const instance = await escrow.getInstance()
      const partialAddress = await escrow.partialAddress

      if (!partialAddress) {
        throw new Error("Partial address is undefined")
      }

      console.log("Registering contract instance...")
      await pxe.registerContract({
        instance: instance,
        artifact: artifact, // Use the loaded artifact directly
      })

      console.log("Registering account with secret...")
      await pxe.registerAccount(secret, partialAddress)

      const deployOptions: SendMethodOptions = {
        nonce: options?.nonce,
        fee: options?.fee
          ? {
              gasSettings: options.fee.gasSettings,
            }
          : undefined,
      }
      await escrow.send(deployOptions).wait()
      console.log("Burner account initialized successfully")
    } catch (error) {
      console.error("Error initializing burner account:", error)
      throw error
    }
  }

  /**
   * Helper method to check if a string is an email hash or address and process accordingly
   */
  private processEmailHash(email: string): Fr {
    // If the email looks like a hash (starts with 0x and is the right length), use it directly
    if (email.startsWith("0x") && email.length === 66) {
      return Fr.fromString(email)
    }

    // If it looks like an email address, hash it
    if (email.includes("@")) {
      // Hash the email using the same process as in the Pay To Email component
      try {
        const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
        const emailFields = bytesToFields(emailBytes)
        const hash = poseidon2Hash(emailFields)
        return Fr.fromString(hash.toString())
      } catch (error) {
        console.error("Error hashing email:", error)
        // Fall back to using the email as a string if hashing fails
        return Fr.fromString(email)
      }
    }

    // Default case
    return Fr.fromString(email)
  }

  /**
   * Generate a payment link for sharing
   */
  public generatePaymentLink(
    escrowSecret: string,
    senderAddress: string,
    partialAddress: string,
    tokenAddress: string,
  ): string {
    // Create base URL with origin only
    const baseUrl = typeof window !== "undefined" ? window.location.origin : ""
    if (!baseUrl) {
      throw new Error("Cannot generate payment link: window.location.origin is not available")
    }

    // Create URL parameters
    const params = new URLSearchParams()
    params.append("secret", escrowSecret)
    params.append("sender", senderAddress)
    params.append("partial", partialAddress)
    params.append("token", tokenAddress)
    const queryString = params.toString()

    // Generate URL
    return `${baseUrl}/email_payments?${queryString}`
  }

  private async getEscrowContractData(
    escrowSecret: Fr,
    senderAddress: AztecAddress,
    partialAddress: PartialAddress,
    tokenAddress: AztecAddress,
    artifact: ContractArtifact,
  ) {
    const registerAccount = await this.pxe.registerAccount(escrowSecret, partialAddress)
    const registerSender = await this.pxe.registerSender(senderAddress)

    const escrowPublicKeys = (await deriveKeys(escrowSecret)).publicKeys
    const escrowAddress = await computeAddress(escrowPublicKeys, partialAddress)

    // Register both contract instances and artifacts in a more concise way
    await this.registerEscrowContractData(escrowAddress, artifact)
    await this.tokenService.importTokenContract(tokenAddress)

    console.log("registerAccount: ", registerAccount)
    console.log("registerSender: ", registerSender)
    assert(registerAccount, "failed to register the account in the pxe")
    assert(registerSender, "failed to register the sender in the pxe")

    return escrowAddress
  }

  /**
   * Helper method to register contract artifacts and instances
   */
  private async registerEscrowContractData(
    contractAddress: AztecAddress,
    artifact: ContractArtifact,
  ) {
    // Get contract metadata
    let metadata = await this.pxe.getContractMetadata(contractAddress)
    console.log("Contract metadata for", contractAddress.toString(), ":", metadata)

    // Fetch contract instance if not found
    if (!metadata.contractInstance) {
      metadata.contractInstance = await this.node.getContract(contractAddress)
      console.log("Fetched contract instance:", metadata.contractInstance)
    }

    if (!metadata.contractInstance) {
      throw new Error(`Contract instance not found for address ${contractAddress.toString()}`)
    }

    // Register contract class and instance
    await this.pxe.registerContractClass(artifact)
    await this.pxe.registerContract({
      instance: metadata.contractInstance,
      artifact,
    })

    console.log("Registered contract at address:", contractAddress.toString())
  }
}
