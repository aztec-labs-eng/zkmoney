import { EventEmitter } from "eventemitter3"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { EmailRegistryContract } from "../artifacts/EmailRegistry.js"
import {
  EmailRegistryStoreClient,
  stringToFixedByteArray,
  bytesToFields,
  EMAIL_LEN,
  JwtInput,
  encodeJwtInput,
} from "../email/index.js"
import { ObsidionAccount } from "../obsidion/ObsidionAccount.js"
import {
  TESTNET_TIMEOUT,
  createAsyncTransaction,
  EmailTransactionResult,
  EmailRemoveTransactionResult,
  QueueStatus,
  TransactionProgress,
} from "../utils/index.js"
import { ContractService } from "./contractService/ContractService.js"
import { DEFAULT_CONTRACTS } from "./contractService/index.js"
import { assert } from "ts-essentials"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SendInteractionOptions, SentTx } from "@aztec/aztec.js/contracts"
import { TxExecutionRequest } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { FieldLike } from "@aztec/aztec.js/abi"

let contractRegistrationInProgress = false
export class EmailRegistryService extends EventEmitter {
  private contractService: ContractService = ContractService.getInstance()
  private wallet: ObsidionWallet
  private emailRegistryStoreClient: EmailRegistryStoreClient
  public emailRegistryAddress: AztecAddress | undefined
  private emailRegistryContract: EmailRegistryContract | undefined
  private contractRegistrationPromise: Promise<void> | null = null

  constructor(
    wallet: ObsidionWallet,
    backendUrl: string,
    networkId: string,
    emailRegistryAddress?: AztecAddress,
  ) {
    super()
    this.wallet = wallet
    // this.admin = admin
    this.emailRegistryAddress = emailRegistryAddress
    this.emailRegistryStoreClient = new EmailRegistryStoreClient(backendUrl, networkId)
    //try to get ContractService singleton Instance
    try {
      if (!contractRegistrationInProgress) {
        contractRegistrationInProgress = true
        this.contractRegistrationPromise = this.contractService
          .registerContractWithName(DEFAULT_CONTRACTS.emailRegistry)
          .catch((error) => {
            console.error("Error registering email registry contract:", error)
          })
      }
    } catch (error) {
      console.error("Error getting ContractService instance:", error)
    }
  }

  private async ensureContractsRegistered(): Promise<void> {
    if (this.contractRegistrationPromise) {
      await this.contractRegistrationPromise
    }
  }

  public async getEmailRegistry(): Promise<EmailRegistryContract> {
    if (this.emailRegistryContract) {
      await this.ensureContractsRegistered()
      return this.emailRegistryContract
    }

    const contract = (await this.contractService.getContract(
      DEFAULT_CONTRACTS.emailRegistry,
      this.wallet,
    )) as EmailRegistryContract
    if (!contract) {
      throw new Error("Failed to get EmailRegistryContract")
    }

    this.emailRegistryContract = contract

    await this.ensureContractsRegistered()
    return this.emailRegistryContract
  }

  public async registerEmail(
    input: JwtInput,
    preEmailHash: bigint,
    subHash: bigint,
    account: ObsidionAccount | BaseAccount,
    options?: SendInteractionOptions,
    emailTxRequest?: TxExecutionRequest,
  ): Promise<EmailTransactionResult> {
    const emailRegistry = await this.getEmailRegistry()

    console.log("Email registry:", emailRegistry.address.toString())
    assert(emailRegistry, "Email registry not found")

    this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)

    try {
      // console.log("Updating JWK IDs...")
      // await this.updateContractJWK_ID(false) // this is not longer handled client side

      // console.log("JWK IDs updated, retrying validation...")
      // Try the validation again
      this.emit("status", QueueStatus.SIMULATING, TransactionProgress.SIMULATING)

      let isNowValid

      isNowValid = await this.simulatePublicIsValidJwk(input.jwk_id, account)
      console.log(`Rechecked JWK ID ${input.jwk_id} - Valid: ${isNowValid}`)

      if (!isNowValid) {
        throw new Error(
          `JWT ID ${input.jwk_id} still not registered in contract after update. Please try again later.`,
        )
      }
    } catch (error: unknown) {
      if (error instanceof Error) {
        throw new Error(
          `JWT ID ${input.jwk_id} not registered in contract. Please ensure Google keys are properly synchronized.`,
        )
      }
      throw error
    }

    try {
      console.log("Starting email registration...")

      // Decode the email being registered
      const email = await this.decodeEmail(input)

      // Send transaction to register email in contract
      const sendOptions =
        options ?? (await this.wallet.getDefaultPaymentOptions(account.getAddress(), false))
      console.log("sendOptions", sendOptions)

      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            let txResponse: SentTx

            // Emit proving status
            // TODO: this status isn't showing up in account creation w/ email flow...
            this.emit(
              "status",
              QueueStatus.PROVING_AND_SENDING,
              TransactionProgress.PROVING_AND_SENDING,
            )
            if (emailTxRequest) {
              // TODO: should think if its good to allow email registry to have access to proveTx here.
              const provenTx = await this.wallet.pxe.proveTx(emailTxRequest)
              const tx = await provenTx.toTx()
              await this.wallet.node.sendTx(tx)
              txResponse = new SentTx(this.wallet.node, async () => tx.getTxHash())
            } else {
              console.log("calling add_email...")
              const call = emailRegistry
                .withWallet(this.wallet)
                .methods.add_email(encodeJwtInput(input))

              console.log("calling send...")
              txResponse = call.send(sendOptions)
            }

            // Get transaction hash immediately
            const txHash = (await txResponse.getTxHash()).toString()
            console.log("txHash: ", txHash.toString())

            return { tx: txResponse, txHash, email }
          } catch (error: unknown) {
            if (error instanceof Error && error.message?.includes("authenticator not installed")) {
              throw new Error(
                "This account needs to be set up with authentication before registering an email. Please create a new account first.",
              )
            }
            console.error("Email registration initialization failed:", error)
            this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash, email }) => {
          try {
            // Mining step
            this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

            await tx.wait({
              timeout: TESTNET_TIMEOUT,
            })

            this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)

            await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)

            return { txHash, email }
          } catch (error) {
            console.error("Email registration failed during wait:", error)
            this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
            throw new Error(error instanceof Error ? error.message : "Email registration failed")
          }
        },
      )
    } catch (error) {
      console.error("Email registration failed:", error)
      this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
      throw new Error(error instanceof Error ? error.message : "Email registration failed")
    }
  }

  public async changeEmail(
    currentEmail: string,
    input: JwtInput, // TODO: add type,
    preEmailHash: bigint,
    subHash: bigint,
    account: ObsidionAccount | BaseAccount,
    options?: SendInteractionOptions,
  ): Promise<EmailTransactionResult> {
    const emailRegistry = await this.getEmailRegistry()

    this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)

    const oldEmailHash = await this.getEmailHash(currentEmail)

    try {
      console.log("Starting email change...")
      console.log("Account address:", account.getAddress().toString())

      const sendOptions =
        options ?? (await this.wallet.getDefaultPaymentOptions(account.getAddress(), false))

      // Decode the new email being registered
      const email = await this.decodeEmail(input)

      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            //this should get the status from the service
            const call = emailRegistry
              .withWallet(this.wallet)
              .methods.change_email(oldEmailHash, encodeJwtInput(input))

            this.emit(
              "status",
              QueueStatus.PROVING_AND_SENDING,
              TransactionProgress.PROVING_AND_SENDING,
            )

            const txResponse = call.send({ ...sendOptions })

            const txHash = (await txResponse.getTxHash()).toString()

            return { tx: txResponse, txHash, email }
          } catch (error) {
            console.error("Email change initialization failed:", error)
            this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
            throw new Error(error instanceof Error ? error.message : "Email change failed")
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash, email }) => {
          try {
            // Wait for transaction to be included in a block
            this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

            await tx.wait({
              timeout: TESTNET_TIMEOUT,
            })

            this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)

            console.log("Updating email in registry...")
            await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)

            return { txHash, email }
          } catch (error) {
            console.error("Email change failed during wait:", error)
            this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
            throw new Error(error instanceof Error ? error.message : "Email change failed")
          }
        },
      )
    } catch (error) {
      console.error("Email change failed:", error)
      this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
      throw new Error(error instanceof Error ? error.message : "Email change failed")
    }
  }

  public async removeEmail(
    email: string,
    account: ObsidionAccount | BaseAccount,
    options?: SendInteractionOptions,
  ): Promise<EmailRemoveTransactionResult> {
    this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)

    try {
      const emailRegistry = await this.getEmailRegistry()

      const emailHash = await this.getEmailHash(email)

      const sendOptions =
        options ?? (await this.wallet.getDefaultPaymentOptions(account.getAddress(), false))

      this.emit("status", QueueStatus.SIMULATING, TransactionProgress.SIMULATING)

      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            const removeEmailCall = emailRegistry
              .withWallet(this.wallet)
              .methods.remove_email(emailHash)

            this.emit(
              "status",
              QueueStatus.PROVING_AND_SENDING,
              TransactionProgress.PROVING_AND_SENDING,
            )

            const txResponse = removeEmailCall.send({ ...sendOptions })

            // Get transaction hash immediately
            const txHash = (await txResponse.getTxHash()).toString()

            return { tx: txResponse, txHash }
          } catch (error) {
            console.error("Failed to remove email initialization:", error)
            this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
            throw new Error(error instanceof Error ? error.message : "Failed to remove email")
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash }) => {
          try {
            this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

            await tx.wait({
              timeout: TESTNET_TIMEOUT,
            })

            this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)

            return { txHash }
          } catch (error) {
            console.error("Failed to remove email during wait:", error)
            this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
            throw new Error(error instanceof Error ? error.message : "Failed to remove email")
          }
        },
      )
    } catch (err) {
      console.error("Failed to remove email:", err)
      this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
      throw err
    }
  }

  public async removeEmailWithProof(
    input: JwtInput,
    account: ObsidionAccount | BaseAccount,
    options?: SendInteractionOptions,
  ): Promise<EmailRemoveTransactionResult> {
    const emailRegistry = await this.getEmailRegistry()

    this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)

    const sendOptions =
      options ?? (await this.wallet.getDefaultPaymentOptions(account.getAddress(), false))
    console.log("sendOptions", sendOptions)

    return createAsyncTransaction(
      async () => {
        try {
          const call = emailRegistry
            .withWallet(this.wallet)
            .methods.remove_email_with_proof(encodeJwtInput(input))
          // Emit proving status
          this.emit(
            "status",
            QueueStatus.PROVING_AND_SENDING,
            TransactionProgress.PROVING_AND_SENDING,
          )

          const txResponse = call.send({ ...sendOptions })

          // Get transaction hash immediately
          const txHash = (await txResponse.getTxHash()).toString()

          return { tx: txResponse, txHash }
        } catch (error) {
          console.error("Failed to remove email with proof initialization:", error)
          this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
          throw new Error(
            error instanceof Error ? error.message : "Failed to remove email with proof",
          )
        }
      },
      // Wait for transaction completion
      async ({ tx, txHash }) => {
        try {
          // Mining step
          this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })

          this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)

          return { txHash }
        } catch (error) {
          console.error("Email registration failed during wait:", error)
          this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
          throw new Error(error instanceof Error ? error.message : "Email registration failed")
        }
      },
    )
  }

  public async getRegisteredAddress(
    email: string,
    account: ObsidionAccount | BaseAccount,
  ): Promise<string | null> {
    try {
      const emailRegistry = await this.getEmailRegistry()

      // Hash the email using the same method as in the contract
      const emailHash = await this.getEmailHash(email)

      // Query the registry
      const preassociatedAddress = await emailRegistry.methods
        .get_associated_address(emailHash)
        .simulate({ from: account.getAddress() })


      // Check if address has 10 or more leading zeros
      // TODO: If this is because an empty storage slot is just the zero address?
      const addrStr = preassociatedAddress.toString()
      if (addrStr.startsWith("0x") && addrStr.slice(2).startsWith("0".repeat(10))) {
        return null
      }

      const associatedAddress = preassociatedAddress ? preassociatedAddress.toString() : null

      return associatedAddress
    } catch (error) {
      console.error("Failed to get address from registry:", error)
      return null
    }
  }

  public async checkEmailHash(email: string): Promise<boolean> {
    try {
      const preEmailHash = await this.getPreEmailHash(email)
      const subHash = await this.emailRegistryStoreClient.getSubHashFromBackend(preEmailHash)
      return subHash !== undefined
    } catch (error) {
      console.error("Failed to check email hash:", error)
      return false
    }
  }

  public async sendSubHashToBackend(preEmailHash: bigint, subHash: bigint) {
    await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)
  }


  // TODO: Good one for neverthrow if it can throw an exception
  private async getEmailHash(email: string) {
    const preEmailHash = await this.getPreEmailHash(email)
    const subHash = await this.emailRegistryStoreClient.getSubHashFromBackend(preEmailHash)
    assert(subHash !== null, "Sub hash not found")
    const emailHash = poseidon2Hash([BigInt(subHash), preEmailHash])
    return emailHash
  }

  async getPreEmailHash(email: string): Promise<bigint> {
    const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
    const emailFields = bytesToFields(emailBytes)
    const preEmailHash = poseidon2Hash(emailFields)
    return preEmailHash
  }

  /**
   * Simulates the public is_valid_jwk function.
   * @param jwkId - The jwk_id to check.
   * @param account - The account to simulate the function from.
   * @returns True if the jwk_id is valid, false otherwise.
   */
  private async simulatePublicIsValidJwk(jwkId: FieldLike, account: ObsidionAccount | BaseAccount): Promise<boolean> {
    const emailRegistry = await this.getEmailRegistry()

    const valid = await emailRegistry.methods
      .is_valid_jwk(jwkId)
      .simulate({ from: account.getAddress() })

    return valid
  }

  /**
   * Decodes the email from the JwtInput.
   * @param processedJwt - The JwtInput to decode.
   * @returns The email inside the jwt
   */
  public async decodeEmail(processedJwt: JwtInput): Promise<string> {
    const decoder = new TextDecoder()
    const nullIndex = processedJwt.email_bytes.indexOf(0)
    const cleanBytes =
      nullIndex === -1 ? processedJwt.email_bytes : processedJwt.email_bytes.slice(0, nullIndex)
    return decoder.decode(cleanBytes)
  }
}
