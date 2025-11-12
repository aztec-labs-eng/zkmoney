// import {
//   AztecAddress,
//   BaseAccount,
//   BaseWallet,
//   ContractArtifact,
//   Fr,
//   SendInteractionOptions,
//   SentTx,
//   TxExecutionRequest,
// } from "@aztec/aztec.js"
// import { GasSettings } from "@aztec/stdlib/gas"
// import { EventEmitter } from "eventemitter3"
// import { poseidon2Hash } from "@zkpassport/poseidon2"
// import { EmailRegistryContract } from "../artifacts/EmailRegistry.js"
// import {
//   EmailRegistryStoreClient,
//   PublicKeyRegistry,
//   stringToFixedByteArray,
//   bytesToFields,
//   EMAIL_LEN,
//   processAud,
//   JwtInput,
//   encodeJwtInput,
// } from "../email/index.js"
// import { ObsidionAccountWithSecretKey } from "../obsidion/ObsidionAccountWithSecretKey.js"
// import {
//   FEE_MULTIPLIER,
//   TESTNET_TIMEOUT,
//   createAsyncTransaction,
//   isValidBool,
//   EmailTransactionResult,
//   EmailRemoveTransactionResult,
//   simulatePublicCall,
//   QueueStatus,
//   TransactionProgress,
// } from "../utils/index.js"
// import { ContractService, DEFAULT_CONTRACTS } from "./index.js"
// import { assert } from "ts-essentials"

// export const JWK_UPDATE_INTERVAL = 60 * 60 * 1000 // 1 hour
// let contractRegistrationInProgress = false
// export class EmailRegistryService extends EventEmitter {
//   private contractService: ContractService = ContractService.getInstance()
//   private wallet: BaseWallet
//   private user: BaseAccount
//   private admin: BaseAccount
//   private emailRegistryStoreClient: EmailRegistryStoreClient
//   private googleClientId: string
//   private emailRegistryAddress: AztecAddress | undefined
//   private emailRegistryContract: EmailRegistryContract | undefined
//   private contractRegistrationPromise: Promise<void> | null = null

//   constructor(
//     wallet: BaseWallet,
//     user: BaseAccount,
//     admin: BaseAccount,
//     backendUrl: string,
//     googleClientId: string,
//     networkId: string,
//     emailRegistryAddress?: AztecAddress,
//   ) {
//     super()
//     this.wallet = wallet
//     this.user = user
//     this.admin = admin
//     this.emailRegistryAddress = emailRegistryAddress
//     this.emailRegistryStoreClient = new EmailRegistryStoreClient(backendUrl, networkId)
//     this.googleClientId = googleClientId

//     //try to get ContractService singleton Instance
//     try {
//       if (!contractRegistrationInProgress) {
//         contractRegistrationInProgress = true
//         this.contractRegistrationPromise = this.contractService
//           .registerContractWithName(DEFAULT_CONTRACTS.emailRegistry)
//           .catch((error) => {
//             console.error("Error registering email registry contract:", error)
//           })
//       }
//     } catch (error) {
//       console.error("Error getting ContractService instance:", error)
//     }
//   }

//   private async ensureContractsRegistered(): Promise<void> {
//     if (this.contractRegistrationPromise) {
//       await this.contractRegistrationPromise
//     }
//   }

//   public async getEmailRegistry(): Promise<EmailRegistryContract | undefined> {
//     if (this.emailRegistryContract) {
//       return this.emailRegistryContract
//     }

//     // If we still don't have an address, try to get it from ContractService
//     if (!this.emailRegistryAddress) {
//       try {
//         //get address from contract service
//         this.emailRegistryAddress = await this.contractService.getContractAddress(
//           DEFAULT_CONTRACTS.emailRegistry,
//         )
//         if (!this.emailRegistryAddress) {
//           throw new Error("Email registry address not found")
//         }
//         console.log(`Fetched Email Registry contract at ${this.emailRegistryAddress.toString()}`)
//       } catch (error) {
//         console.error("Error fetching Email Registry contract from ContractService:", error)
//         throw error
//       }
//     }

//     await this.ensureContractsRegistered()

//     // At this point we should have an address, create and return the contract instance
//     try {
//       const artifact = await this.contractService.getArtifactForContract(
//         DEFAULT_CONTRACTS.emailRegistry,
//       )
//       const emailRegistryInstance = await this.contractService.getContractWithArtifactAndAddress(
//         this.emailRegistryAddress,
//         this.wallet,
//         artifact,
//       )
//       this.emailRegistryContract = emailRegistryInstance
//       return emailRegistryInstance
//     } catch (error) {
//       console.error("Error creating instance from existing address:", error)
//       throw error
//     }
//   }

//   public async registerEmail(
//     account: ObsidionAccountWithSecretKey | BaseAccount = this.user,
//     input: JwtInput,
//     preEmailHash: bigint,
//     subHash: bigint,
//     options?: SendInteractionOptions,
//     emailTxRequest?: TxExecutionRequest,
//   ): Promise<EmailTransactionResult> {
//     const emailRegistry = await this.getEmailRegistry()

//     if (!emailRegistry) {
//       throw new Error("Email registry not found")
//     }

//     console.log("Email registry:", emailRegistry.address.toString())
//     assert(emailRegistry, "Email registry not found")

//     this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)

//     try {
//       console.log("Updating JWK IDs...")
//       await this.updateContractJWK_ID(
//         false,
//         account instanceof ObsidionAccountWithSecretKey ? account : undefined,
//       )

//       console.log("JWK IDs updated, retrying validation...")
//       // Try the validation again
//       this.emit("status", QueueStatus.SIMULATING, TransactionProgress.SIMULATING)

//       if (!this.emailRegistryAddress) {
//         throw new Error("Email registry address not found")
//       }
//       let isNowValid
//       if (account instanceof ObsidionAccountWithSecretKey) {
//         const args = [Fr.fromString(input.jwk_id)]
//         isNowValid = await this.simulatePublicIsValidJwk(
//           args,
//           account,
//           this.emailRegistryAddress,
//           emailRegistry.artifact,
//         )
//         console.log("result", isNowValid)
//       } else {
//         isNowValid = await emailRegistry.methods
//           .is_valid_jwk(Fr.fromString(input.jwk_id))
//           .simulate({ from: this.admin.getAddress() })
//       }
//       console.log(`Rechecked JWK ID ${input.jwk_id} - Valid: ${isNowValid}`)

//       if (!isNowValid) {
//         throw new Error(
//           `JWT ID ${input.jwk_id} still not registered in contract after update. Please try again later.`,
//         )
//       }
//     } catch (error: unknown) {
//       if (error instanceof Error) {
//         throw new Error(
//           `JWT ID ${input.jwk_id} not registered in contract. Please ensure Google keys are properly synchronized.`,
//         )
//       }
//       throw error
//     }

//     try {
//       console.log("Starting email registration...")

//       // Decode the email being registered
//       const email = await this.decodeEmail(input)

//       // Send transaction to register email in contract
//       const sendOptions = await this._getDefaultSendOptions(account, options)
//       console.log("sendOptions", sendOptions)

//       return createAsyncTransaction(
//         // Initialize and send transaction
//         async () => {
//           try {
//             let txResponse: SentTx

//             // Emit proving status
//             // TODO: this status isn't showing up in account creation w/ email flow...
//             this.emit(
//               "status",
//               QueueStatus.PROVING_AND_SENDING,
//               TransactionProgress.PROVING_AND_SENDING,
//             )
//             if (emailTxRequest) {
//               const simulated = await this.wallet.simulateTx(emailTxRequest, true)
//               const proven = await account.proveTx(emailTxRequest, simulated.privateExecutionResult)

//               const sendTx = async () => account.sendTx(await proven.toTx())
//               txResponse = new SentTx(account, sendTx)
//             } else {
//               const call = emailRegistry
//                 .withWallet(account)
//                 .methods.add_email(encodeJwtInput(input))

//               txResponse = call.send({ ...sendOptions })
//             }

//             // Get transaction hash immediately
//             const txHash = (await txResponse.getTxHash()).toString()

//             return { tx: txResponse, txHash, email }
//           } catch (error: unknown) {
//             if (error instanceof Error && error.message?.includes("authenticator not installed")) {
//               throw new Error(
//                 "This account needs to be set up with authentication before registering an email. Please create a new account first.",
//               )
//             }
//             console.error("Email registration initialization failed:", error)
//             this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
//             throw error
//           }
//         },
//         // Wait for transaction completion
//         async ({ tx, txHash, email }) => {
//           try {
//             // Mining step
//             this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

//             await tx.wait({
//               timeout: TESTNET_TIMEOUT,
//             })

//             this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)

//             await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)

//             return { txHash, email }
//           } catch (error) {
//             console.error("Email registration failed during wait:", error)
//             this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
//             throw new Error(error instanceof Error ? error.message : "Email registration failed")
//           }
//         },
//       )
//     } catch (error) {
//       console.error("Email registration failed:", error)
//       this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
//       throw new Error(error instanceof Error ? error.message : "Email registration failed")
//     }
//   }

//   public async changeEmail(
//     account: ObsidionAccountWithSecretKey | BaseAccount,
//     currentEmail: string,
//     input: JwtInput, // TODO: add type,
//     preEmailHash: bigint,
//     subHash: bigint,
//     options?: SendMethodOptions,
//   ): Promise<EmailTransactionResult> {
//     const emailRegistry = await this.getEmailRegistry()
//     if (!emailRegistry) {
//       throw new Error("Email registry not found")
//     }

//     this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)

//     const oldEmailHash = await this.getEmailHash(currentEmail)

//     try {
//       console.log("Starting email change...")
//       console.log("Account address:", account.getAddress().toString())

//       const sendOptions = await this._getDefaultSendOptions(account, options)

//       // Decode the new email being registered
//       const email = await this.decodeEmail(input)

//       return createAsyncTransaction(
//         // Initialize and send transaction
//         async () => {
//           try {
//             //this should get the status from the service
//             const call = emailRegistry
//               .withWallet(account)
//               .methods.change_email(oldEmailHash, encodeJwtInput(input))

//             this.emit(
//               "status",
//               QueueStatus.PROVING_AND_SENDING,
//               TransactionProgress.PROVING_AND_SENDING,
//             )

//             const txResponse = call.send({ ...sendOptions })

//             const txHash = (await txResponse.getTxHash()).toString()

//             return { tx: txResponse, txHash, email }
//           } catch (error) {
//             console.error("Email change initialization failed:", error)
//             this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
//             throw new Error(error instanceof Error ? error.message : "Email change failed")
//           }
//         },
//         // Wait for transaction completion
//         async ({ tx, txHash, email }) => {
//           try {
//             // Wait for transaction to be included in a block
//             this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

//             await tx.wait({
//               timeout: TESTNET_TIMEOUT,
//             })

//             this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)

//             console.log("Updating email in registry...")
//             await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)

//             return { txHash, email }
//           } catch (error) {
//             console.error("Email change failed during wait:", error)
//             this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
//             throw new Error(error instanceof Error ? error.message : "Email change failed")
//           }
//         },
//       )
//     } catch (error) {
//       console.error("Email change failed:", error)
//       this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
//       throw new Error(error instanceof Error ? error.message : "Email change failed")
//     }
//   }

//   public async removeEmail(
//     account: BaseAccount,
//     email: string,
//     options?: SendMethodOptions,
//   ): Promise<EmailRemoveTransactionResult> {
//     this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)

//     try {
//       const emailRegistry = await this.getEmailRegistry()
//       if (!emailRegistry) {
//         throw new Error("Email registry not found")
//       }

//       const emailHash = await this.getEmailHash(email)

//       const sendOptions = await this._getDefaultSendOptions(account, options)

//       this.emit("status", QueueStatus.SIMULATING, TransactionProgress.SIMULATING)

//       return createAsyncTransaction(
//         // Initialize and send transaction
//         async () => {
//           try {
//             const removeEmailCall = emailRegistry
//               .withWallet(account)
//               .methods.remove_email(emailHash)

//             this.emit(
//               "status",
//               QueueStatus.PROVING_AND_SENDING,
//               TransactionProgress.PROVING_AND_SENDING,
//             )

//             const txResponse = removeEmailCall.send({ ...sendOptions })

//             // Get transaction hash immediately
//             const txHash = (await txResponse.getTxHash()).toString()

//             return { tx: txResponse, txHash }
//           } catch (error) {
//             console.error("Failed to remove email initialization:", error)
//             this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
//             throw new Error(error instanceof Error ? error.message : "Failed to remove email")
//           }
//         },
//         // Wait for transaction completion
//         async ({ tx, txHash }) => {
//           try {
//             this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

//             await tx.wait({
//               timeout: TESTNET_TIMEOUT,
//             })

//             this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)

//             return { txHash }
//           } catch (error) {
//             console.error("Failed to remove email during wait:", error)
//             this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
//             throw new Error(error instanceof Error ? error.message : "Failed to remove email")
//           }
//         },
//       )
//     } catch (err) {
//       console.error("Failed to remove email:", err)
//       this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
//       throw err
//     }
//   }

//   public async removeEmailWithProof(
//     account: BaseAccount,
//     input: JwtInput,
//     options?: SendMethodOptions,
//   ): Promise<EmailRemoveTransactionResult> {
//     const emailRegistry = await this.getEmailRegistry()
//     if (!emailRegistry) {
//       throw new Error("Email registry not found")
//     }
//     this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)

//     const sendOptions = await this._getDefaultSendOptions(account, options)
//     console.log("sendOptions", sendOptions)

//     return createAsyncTransaction(
//       async () => {
//         try {
//           const call = emailRegistry
//             .withWallet(account)
//             .methods.remove_email_with_proof(encodeJwtInput(input))
//           // Emit proving status
//           this.emit(
//             "status",
//             QueueStatus.PROVING_AND_SENDING,
//             TransactionProgress.PROVING_AND_SENDING,
//           )

//           const txResponse = call.send({ ...sendOptions })

//           // Get transaction hash immediately
//           const txHash = (await txResponse.getTxHash()).toString()

//           return { tx: txResponse, txHash }
//         } catch (error) {
//           console.error("Failed to remove email with proof initialization:", error)
//           this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
//           throw new Error(
//             error instanceof Error ? error.message : "Failed to remove email with proof",
//           )
//         }
//       },
//       // Wait for transaction completion
//       async ({ tx, txHash }) => {
//         try {
//           // Mining step
//           this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

//           await tx.wait({
//             timeout: TESTNET_TIMEOUT,
//           })

//           this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)

//           return { txHash }
//         } catch (error) {
//           console.error("Email registration failed during wait:", error)
//           this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
//           throw new Error(error instanceof Error ? error.message : "Email registration failed")
//         }
//       },
//     )
//   }

//   public async getRegisteredAddress(
//     email: string,
//     account: ObsidionAccountWithSecretKey | BaseAccount,
//   ): Promise<string | null> {
//     console.log("getRegisteredAddress: ", email, account.getAddress().toString())
//     try {
//       const emailRegistry = await this.getEmailRegistry()
//       if (!emailRegistry) {
//         throw new Error("Email registry not found")
//       }

//       // Hash the email using the same method as in the contract
//       const emailHash: Fr = (await this.getEmailHash(email)) as unknown as Fr
//       //TODO: This is gross and there is no way it works
//       console.log("emailHash: ", emailHash.toString())

//       let associatedAddress: string | null = null

//       if (account instanceof ObsidionAccountWithSecretKey) {
//         // Query the registry
//         const args = [emailHash]
//         const functionSignature = "get_associated_address(Field)"

//         const preassociatedAddress = await simulatePublicCall(
//           account,
//           emailRegistry.artifact,
//           functionSignature,
//           emailRegistry.address,
//           args,
//         )

//         console.log("preassociatedAddress: ", preassociatedAddress)

//         // Check if address has 10 or more leading zeros
//         const addrStr = preassociatedAddress.toString()
//         console.log("addrStr: ", addrStr)
//         if (addrStr.startsWith("0x") && addrStr.slice(2).startsWith("0".repeat(10))) {
//           return null
//         }

//         associatedAddress = preassociatedAddress ? preassociatedAddress.toString() : null
//       } else {
//         associatedAddress = await emailRegistry
//           .withWallet(account)
//           .methods.get_associated_address(emailHash)
//           .simulate({ from: this.admin.getAddress() })
//       }
//       return associatedAddress
//     } catch (error) {
//       console.error("Failed to get address from registry:", error)
//       return null
//     }
//   }

//   public async checkAndUpdateJWK_ID(account?: ObsidionAccountWithSecretKey) {
//     const storedJwkIds = await this.emailRegistryStoreClient.getJwksFromBackend()
//     if (!storedJwkIds) return

//     const lastUpdateds = storedJwkIds.map((jwkId) => jwkId.lastUpdated)
//     // if 24 hours have passed, update the contract
//     let shouldUpdate = false
//     for (const lastUpdated of lastUpdateds) {
//       if (Date.now() - Number(lastUpdated) > JWK_UPDATE_INTERVAL) {
//         shouldUpdate = true
//       }
//     }

//     if (shouldUpdate) await this.updateContractJWK_ID(false, account)
//   }

//   public async updateContractJWK_ID(init?: boolean, account?: ObsidionAccountWithSecretKey) {
//     const hashFields = await this.fetchGooglePublicKeys()
//     const emailRegistry = await this.getEmailRegistry()
//     if (!emailRegistry) {
//       throw new Error("Email registry not found")
//     }

//     // Check each hash and add if not already whitelisted
//     for (const hash of hashFields) {
//       let valid = false

//       if (account) {
//         const args = [hash]
//         valid = await this.simulatePublicIsValidJwk(
//           args,
//           account,
//           emailRegistry.address,
//           emailRegistry.artifact,
//         )
//       } else {
//         // Fallback to direct contract simulation if no account provided
//         valid = await emailRegistry
//           .withWallet(this.admin)
//           .methods.is_valid_jwk(hash)
//           .simulate({ from: this.admin.getAddress() })
//       }

//       if (!valid) {
//         const tx = await emailRegistry
//           .withWallet(this.admin)
//           .methods.add_jwk(hash)
//           .send({ from: this.admin.getAddress() })

//         await tx.wait({
//           timeout: TESTNET_TIMEOUT,
//         })

//         await this.emailRegistryStoreClient.addJwtToBackend(hash.toString())

//         console.log(`Added JWK ID: ${hash.toString()}`)
//       }
//     }

//     if (!init) {
//       // After adding new keys, check and remove old ones
//       await this.removeOldJWK_ID(hashFields)
//     }
//   }

//   public async checkEmailHash(email: string): Promise<boolean> {
//     try {
//       const preEmailHash = await this.getPreEmailHash(email)
//       const subHash = await this.emailRegistryStoreClient.getSubHashFromBackend(preEmailHash)
//       return subHash !== undefined
//     } catch (error) {
//       console.error("Failed to check email hash:", error)
//       return false
//     }
//   }

//   public async sendSubHashToBackend(preEmailHash: bigint, subHash: bigint) {
//     await this.emailRegistryStoreClient.sendSubHashToBackend(preEmailHash, subHash)
//   }

//   public async is_valid_jwk(
//     jwkId: Fr,
//     account?: ObsidionAccountWithSecretKey | BaseAccount,
//   ): Promise<boolean> {
//     const emailRegistry = await this.getEmailRegistry()
//     if (!emailRegistry) {
//       throw new Error("Email registry not found")
//     }
//     let valid
//     if (account instanceof ObsidionAccountWithSecretKey) {
//       const args = [jwkId]
//       valid = await this.simulatePublicIsValidJwk(
//         args,
//         account,
//         emailRegistry.address,
//         emailRegistry.artifact,
//       )
//     } else {
//       valid = await emailRegistry.methods
//         .is_valid_jwk(jwkId)
//         .simulate({ from: this.admin.getAddress() })
//     }
//     return valid
//   }

//   private async removeOldJWK_ID(googlePublicKeys: Fr[], account?: ObsidionAccountWithSecretKey) {
//     const convertedCurrentGoogleKeys = googlePublicKeys.map((key) => `${key.toString()}`)
//     console.log("currentGoogleKeys", convertedCurrentGoogleKeys)

//     const jwkResponse = await this.emailRegistryStoreClient.getJwksFromBackend()
//     if (!jwkResponse || !jwkResponse.length) {
//       console.log("No stored JWK IDs found")
//       return
//     }

//     const storedJwkIds = jwkResponse.map((jwkId) => jwkId.id)
//     console.log("storedJwkIds", storedJwkIds)

//     // Check each stored JWK ID and remove only the outdated ones
//     for (const storedJwkId of storedJwkIds) {
//       if (!convertedCurrentGoogleKeys.includes(storedJwkId)) {
//         const emailRegistry = await this.getEmailRegistry()
//         if (!emailRegistry) {
//           throw new Error("Email registry not found")
//         }
//         let isStillValid: boolean
//         if (account) {
//           const args = [Fr.fromString(storedJwkId)]
//           isStillValid = await this.simulatePublicIsValidJwk(
//             args,
//             account,
//             emailRegistry.address,
//             emailRegistry.artifact,
//           )
//         } else {
//           isStillValid = await emailRegistry
//             .withWallet(this.admin)
//             .methods.is_valid_jwk(Fr.fromString(storedJwkId))
//             .simulate({ from: this.admin.getAddress() })
//         }

//         if (isStillValid) {
//           console.log("removing", storedJwkId)
//           const tx = await emailRegistry
//             .withWallet(this.admin)
//             .methods.remove_jwk(Fr.fromString(storedJwkId))
//             .send({ from: this.admin.getAddress() })

//           await tx.wait({
//             timeout: TESTNET_TIMEOUT,
//           })

//           await this.emailRegistryStoreClient.removeJwtFromBackend(storedJwkId)
//         }
//       }
//     }

//     // Add any new keys that aren't already stored
//     convertedCurrentGoogleKeys.forEach(async (key) => {
//       if (!storedJwkIds.includes(key as `0x${string}`)) {
//         await this.emailRegistryStoreClient.addJwtToBackend(key as `0x${string}`)
//       }
//     })
//   }

//   public async addAudToContract() {
//     //check if aud is already in the contract
//     const audHashFr = Fr.fromString(processAud(this.googleClientId))
//     const emailRegistry = await this.getEmailRegistry()
//     if (!emailRegistry) {
//       throw new Error("Email registry not found")
//     }

//     try {
//       const isAudInContract = await emailRegistry.methods
//         .is_aud_allowed(audHashFr)
//         .simulate({ from: this.admin.getAddress() })
//       if (isAudInContract) {
//         console.log("Aud already in contract")
//         return
//       }

//       const tx = emailRegistry.methods.add_aud(audHashFr).send({ from: this.admin.getAddress() })
//       await tx.wait({
//         timeout: TESTNET_TIMEOUT,
//       })
//       console.log("Aud added to contract")
//     } catch (error) {
//       console.error("Error adding aud to contract:", error)
//     }
//   }

//   public async removeAudFromContract(aud: string) {
//     const emailRegistry = await this.getEmailRegistry()
//     if (!emailRegistry) {
//       throw new Error("Email registry not found")
//     }
//     try {
//       const tx = emailRegistry.methods
//         .remove_aud(Fr.fromString(processAud(aud)))
//         .send({ from: this.admin.getAddress() })
//       await tx.wait({
//         timeout: TESTNET_TIMEOUT,
//       })
//       console.log("Aud removed from contract")
//     } catch (error) {
//       console.error("Error removing aud from contract:", error)
//     }
//   }

//   public async fetchGooglePublicKeys(): Promise<Fr[]> {
//     const publicKeyRegistry = new PublicKeyRegistry()
//     const publicKeys = await publicKeyRegistry.getPublicKeys()
//     return publicKeys.map((key) => Fr.fromString(key.hash))
//   }

//   // no need for fee options as admin has fees
//   async deployEmailRegistry() {
//     console.log("Deploying new registry contract...")

//     const artifact = await this.contractService.getArtifactForContract(
//       DEFAULT_CONTRACTS.emailRegistry,
//     )

//     const contract = EmailRegistryContract.deploy(this.admin, artifact, this.admin.getAddress())

//     const deployed = await contract
//       .send({
//         from: this.admin.getAddress(),
//       })
//       .deployed({
//         timeout: TESTNET_TIMEOUT,
//       })
//     this.emailRegistryAddress = deployed.address
//     console.log("Email registry deployed to address:", deployed.address)
//     return deployed
//   }

//   async deployEmailRegistryAndInitialize() {
//     if (!this.contractService) {
//       throw new Error("Contract service not found")
//     }

//     console.log("Deploying and initializing Email Registry contract...")
//     // Deploy the contract
//     const emailRegistry = await this.deployEmailRegistry()
//     this.emailRegistryAddress = emailRegistry.address

//     // After deployment, get a contract instance
//     const emailRegistryInstance = await this.getEmailRegistry()
//     if (!emailRegistryInstance) {
//       throw new Error("Failed to get email registry instance after deployment")
//     }

//     // Initialize with Google keys
//     console.log("Adding JWT keys to contract...")
//     await this.updateContractJWK_ID(true)

//     // Add audience
//     console.log("Adding audience to contract...")
//     await this.addAudToContract()

//     return emailRegistry
//   }

//   private async getEmailHash(email: string) {
//     const preEmailHash = await this.getPreEmailHash(email)
//     const subHash = await this.emailRegistryStoreClient.getSubHashFromBackend(preEmailHash)
//     assert(subHash !== null, "Sub hash not found")
//     const emailHash = poseidon2Hash([BigInt(subHash), preEmailHash])
//     console.log("emailHash", emailHash)
//     return emailHash
//   }

//   async getPreEmailHash(email: string) {
//     const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
//     const emailFields = bytesToFields(emailBytes)
//     const preEmailHash = poseidon2Hash(emailFields)
//     return preEmailHash
//   }

//   private async simulatePublicIsValidJwk(
//     args: Fr[],
//     account: ObsidionAccountWithSecretKey,
//     contractAddress: AztecAddress,
//     artifact: ContractArtifact,
//   ): Promise<boolean> {
//     const functionSignature = "is_valid_jwk(Field)"
//     const response = await simulatePublicCall(
//       account,
//       artifact,
//       functionSignature,
//       contractAddress,
//       args,
//     )
//     if (!response) {
//       throw new Error("Failed to simulate public is_valid_jwk")
//     }
//     const valid = isValidBool(response)
//     return valid
//   }

//   public async decodeEmail(processedJwt: JwtInput) {
//     const decoder = new TextDecoder()
//     const nullIndex = processedJwt.email_bytes.indexOf(0)
//     const cleanBytes =
//       nullIndex === -1 ? processedJwt.email_bytes : processedJwt.email_bytes.slice(0, nullIndex)
//     return decoder.decode(cleanBytes)
//   }

//   private async _getDefaultSendOptions(
//     account: ObsidionAccountWithSecretKey | BaseAccount,
//     existingOptions?: SendMethodOptions,
//   ): Promise<SendMethodOptions> {
//     if (existingOptions) {
//       return existingOptions
//     }
//     return {
//       from: account.getAddress(),
//       fee: {
//         gasSettings: GasSettings.default({
//           maxFeesPerGas: (await account.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
//         }),
//       },
//       txNonce: Fr.random(),
//       cancellable: true,
//     }
//   }
// }
