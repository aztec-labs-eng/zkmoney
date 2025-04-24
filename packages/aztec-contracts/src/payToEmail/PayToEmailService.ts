import { AccountWallet, AztecAddress, Fr, SendMethodOptions, Wallet, BatchCall, deriveKeys, SentTx, PXE, TxStatus } from "@aztec/aztec.js";
import { PartialAddress } from "@aztec/stdlib/contract";
import { computeAddress } from "@aztec/stdlib/keys";
import { EventEmitter } from "eventemitter3";
import { AccountEscrowContract } from "../artifacts/AccountEscrow.js";
import { TokenContract } from "@aztec/noir-contracts.js/Token";
import { bytesToFields, EMAIL_LEN, stringToFixedByteArray, JwtInput } from "../email/utils.js";
import { poseidon2Hash } from "@zkpassport/poseidon2";
import { TESTNET_TIMEOUT } from "../utils/constants.js";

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
  private escrowContract?: AccountEscrowContract

  private MAX_EMAIL_LENGTH = 64

  constructor(sender: AccountWallet, pxe: PXE, escrowContract?: AccountEscrowContract) {
    super()
    this.sender = sender
    this.pxe = pxe
    this.escrowContract = escrowContract
  }

  /**
   * Send tokens directly to a wallet address
   */
  public async sendDirectToAddress(
    recipientAddress: string, 
    amount: string, 
    asset: Asset, 
    email?: string,
    options?: SendMethodOptions
  ) {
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

    try {
      // Initialize token contract
      const tokenInstance = await TokenContract.at(
        AztecAddress.fromString(asset.address),
        this.sender as Wallet,
      )

      this.emit("status", "simulating", 20)

      // Create transfer method
      const transferMethod = tokenInstance.methods.transfer(
        AztecAddress.fromString(recipientAddress),
        sendAmount,
      )

      this.emit("status", "sending", 50)

      // Send transaction
      const tx = await transferMethod.send({ ...options })

      this.emit("status", "mining", 70)

      // Wait for transaction to be mined
      const receipt = await tx.wait({
        timeout: TESTNET_TIMEOUT,
      })
      const txHash = receipt.txHash.toString()

      // Check transaction status
      if (receipt.status !== TxStatus.SUCCESS) {
        throw new Error("Transaction failed")
      }

      this.emit("status", "success", 100, txHash)

      return { 
        txHash, 
        email: email || null 
      }
    } catch (error) {
      console.error("Direct transfer failed:", error)
      this.emit("status", "failed", 100, undefined)
      throw error
    }
  }

  /**
   * Create a Pay-to-Email escrow
   */
  public async createPayToEmail(
    email: string, 
    amount: string, 
    asset: Asset, 
    options?: SendMethodOptions
  ) {
    if (email.length > this.MAX_EMAIL_LENGTH) {
      throw new Error("Email is too long")
    }

    this.emit("status", "initializing", 10)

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

      // Initialize the deployment method
      const deployMethod = AccountEscrowContract.deployWithPublicKeys(
        escrowPublicKeys,
        this.sender as Wallet,
        sendAmount,
        emailHash,
        AztecAddress.fromString(asset.address),
      )

      // Register the not-yet-deployed contract
      const escrowContract = await deployMethod.register({ skipClassRegistration: true })

      // Get the address that the contract will have once deployed
      const escrowAddress = escrowContract.address
      const escrowPartialAddress = await escrowContract.partialAddress
      const partialAddressStr = escrowPartialAddress.toString()

      // Register the contract account with PXE
      await this.pxe.registerAccount(secret, escrowPartialAddress)

      // Initialize token contract
      const tokenInstance = await TokenContract.at(
        AztecAddress.fromString(asset.address),
        this.sender as Wallet,
      )

      this.emit("status", "simulating", 40)

      // Create the transfer call
      const transferMethod = tokenInstance
        .withWallet(this.sender)
        .methods.transfer(escrowAddress, sendAmount)

      // Batch the deployment and transfer together
      try {
        const deployTx = await new BatchCall(this.sender, [deployMethod, transferMethod])
        
        this.emit("status", "sending", 60)
        
        const deployTxSend = await deployTx.send({ ...options })
        
        this.emit("status", "mining", 80)

        const deployTxResult = await deployTxSend.wait({
          timeout: TESTNET_TIMEOUT,
        })

        this.emit("status", "success", 100, deployTxResult.txHash.toString())

        // Return all the important details
        return {
          txHash: deployTxResult.txHash.toString(),
          escrowSecret: secretStr,
          senderAddress: this.sender.getAddress().toString(),
          partialAddress: partialAddressStr,
          email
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
  }

  /**
   * Claim a payment using email verification
   */
  public async claimPayment(
    escrowSecretStr: string,
    senderAddressStr: string,
    partialAddressStr: string,
    jwt: JwtInput,
    emailRegistryAddress: AztecAddress,
    options?: SendMethodOptions
  ) {
    this.emit("status", "initializing", 10)

    try {
      const secret = Fr.fromString(escrowSecretStr)
      const paddy: PartialAddress = Fr.fromString(partialAddressStr)
      const sender = AztecAddress.fromString(senderAddressStr)

      this.emit("status", "signing", 20)

      try {
        // Register account and sender with PXE
        await this.pxe.registerAccount(secret, paddy)
        await this.pxe.registerSender(sender)

        const escrowPublicKeys = (await deriveKeys(secret)).publicKeys
        const escrowAddress = await computeAddress(escrowPublicKeys, paddy)
        
        // Initialize the escrow contract
        const escrowInstance = await AccountEscrowContract.at(escrowAddress, this.sender as Wallet)

        this.emit("status", "simulating", 40)
        
        // Prepare the claim transaction
        const claimTx = escrowInstance.methods.claim(jwt as any, emailRegistryAddress)
        
        this.emit("status", "sending", 60)

        // Execute the transaction
        const claimTxSend = await claimTx.send({ ...options })
        
        this.emit("status", "mining", 80)
        
        const claimResult = await claimTxSend.wait({
          timeout: TESTNET_TIMEOUT,
        })

        this.emit("status", "success", 100, claimResult.txHash.toString())
        
        return {
          txHash: claimResult.txHash.toString()
        }
      } catch (executionError: any) {
        // Check for specific error messages
        if (executionError.message?.includes("No notes to claim for this email hash")) {
          throw new Error("No funds available to claim. This payment may have already been claimed, refunded, or for another email.")
        } else if (executionError.message?.includes("unable to be added to state")) {
          throw new Error("Transaction simulation failed. This could be because the funds have already been claimed.")
        }
        
        console.error("Claim execution failed:", executionError)
        this.emit("status", "failed", 100, undefined)
        throw executionError
      }
    } catch (error) {
      console.error("Payment claim failed:", error)
      this.emit("status", "failed", 100, undefined)
      throw error
    }
  }

  /**
   * Refund a payment back to the sender
   */
  public async refundPayment(
    escrowSecretStr: string,
    partialAddressStr: string,
    emailHash: string,
    options?: SendMethodOptions
  ) {
    this.emit("status", "initializing", 10)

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
      const escrowContract = await AccountEscrowContract.at(
        escrowAddress,
        this.sender
      )
      
      try {
        // Check if the waiting period has passed
        this.emit("status", "checking", 30)
        const timestampCheck = await escrowContract.methods.check_timestamp().simulate()
        
        // If we get here, timestamp check passed, proceed with refund
        this.emit("status", "simulating", 40)
        
        // Call the refund_deposit method
        const refundTx = await escrowContract.methods.refund_deposit(emailHashField).send({
          ...options
        })
        
        this.emit("status", "sending", 60)
        
        const refundTxResult = await refundTx.wait({
          timeout: TESTNET_TIMEOUT,
        })
        
        this.emit("status", "success", 100, refundTxResult.txHash.toString())
        
        return {
          txHash: refundTxResult.txHash.toString()
        }
      } catch (timeStampError: any) {
        // Handle timestamp error (waiting period not passed)
        if (timeStampError.message?.includes("Refund is not allowed yet") || 
            (typeof timeStampError.message === 'string' && 
             (timeStampError.message.includes("invalid_type") && 
              timeStampError.message.includes("functionSelector")))) {
          
          // Provide a friendly message about waiting period
          const DEFAULT_WAITING_PERIOD = 100; // seconds, matching the contract
          throw new Error(`This payment cannot be refunded yet. Refunds are only available after a waiting period.`);
        }
        
        // Forward other errors
        throw timeStampError;
      }
    } catch (error) {
      console.error("Payment refund failed:", error)
      this.emit("status", "failed", 100, undefined)
      throw error
    }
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
      
      // Create the deployment method with clearly defined parameters
      const escrow = AccountEscrowContract.deployWithPublicKeys(
        pubKeys,
        admin as Wallet,
        amount,
        emailHash,
        admin.getAddress(),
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
        artifact: AccountEscrowContract.artifact,
      })
      
      console.log("Registering account with secret...")
      await pxe.registerAccount(secret, partialAddress)
      
      const deployOptions: SendMethodOptions = {
        nonce: options?.nonce,
        fee: options?.fee ? { 
          gasSettings: options.fee.gasSettings
        } : undefined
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
    if (email.startsWith('0x') && email.length === 66) {
      return Fr.fromString(email);
    }
    
    // If it looks like an email address, hash it
    if (email.includes('@')) {
      // Hash the email using the same process as in the Pay To Email component
      try {
        const emailBytes = stringToFixedByteArray(email, EMAIL_LEN);
        const emailFields = bytesToFields(emailBytes);
        const hash = poseidon2Hash(emailFields);
        return Fr.fromString(hash.toString());
      } catch (error) {
        console.error("Error hashing email:", error);
        // Fall back to using the email as a string if hashing fails
        return Fr.fromString(email);
      }
    }
    
    // Default case
    return Fr.fromString(email);
  }

  /**
   * Generate a payment link for sharing
   */
  public generatePaymentLink(
    escrowSecret: string,
    senderAddress: string,
    partialAddress: string
  ): string {
    // Create base URL with origin only
    const baseUrl = typeof window !== 'undefined' ? window.location.origin : '';
    if (!baseUrl) {
      throw new Error("Cannot generate payment link: window.location.origin is not available");
    }

    // Create URL parameters
    const params = new URLSearchParams();
    params.append("secret", escrowSecret);
    params.append("sender", senderAddress);
    params.append("partial", partialAddress);
    const queryString = params.toString();

    // Generate URL
    return `${baseUrl}/email_payments?${queryString}`;
  }
}