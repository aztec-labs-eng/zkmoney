// import { AccountWallet, AztecAddress, Fr, SendMethodOptions } from "@aztec/aztec.js"
// import { GasSettings } from "@aztec/stdlib/gas"
// import { EventEmitter } from "eventemitter3"
// import {
//   FEE_MULTIPLIER,
//   TESTNET_TIMEOUT,
//   createAsyncTransaction,
//   isValidBool,
//   IdentityTransactionResult,
//   simulatePublicCall,
//   QueueStatus,
//   TransactionProgress,
// } from "../utils/index.js"
// import { IdentityRegistryContract } from "../artifacts/IdentityRegistry.js"
// import { ContractService, DEFAULT_CONTRACTS } from "./index.js"
// import { ObsidionAccountWalletWithKey } from "../obsidion/ObsidionAccountWalletWithKey.js"

// export interface ContractProofData {
//   vkeys: {
//     vkey_a: bigint[]
//     vkey_b: bigint[]
//     vkey_c: bigint[]
//     vkey_d: bigint[]
//   }
//   proofs: {
//     proof_a: bigint[]
//     proof_b: bigint[]
//     proof_c: bigint[]
//     proof_d: bigint[]
//   }
//   vkey_hashes: {
//     vkey_hash_a: bigint
//     vkey_hash_b: bigint
//     vkey_hash_c: bigint
//     vkey_hash_d: bigint
//   }
//   public_inputs: {
//     input_a: bigint[]
//     input_b: bigint[]
//     input_c: bigint[]
//     input_d: bigint[]
//   }
// }

// let contractRegistrationInProgress = false

// export class IdentityRegistryService extends EventEmitter {
//   private contractService: ContractService = ContractService.getInstance()
//   private admin: AccountWallet
//   private identityRegistryAddress: AztecAddress | undefined
//   private identityRegistryContract: IdentityRegistryContract | undefined
//   private contractRegistrationPromise: Promise<void> | null = null

//   constructor(admin: AccountWallet, identityRegistryAddress?: AztecAddress) {
//     super()
//     this.admin = admin
//     this.identityRegistryAddress = identityRegistryAddress

//     // Try to get ContractService singleton instance
//     try {
//       if (!contractRegistrationInProgress) {
//         contractRegistrationInProgress = true
//         this.contractRegistrationPromise = this.contractService
//           .registerContractWithName(DEFAULT_CONTRACTS.identityRegistry)
//           .catch((error) => {
//             console.error("Failed to register contracts during initialization:", error)
//           })
//       }
//     } catch (error) {
//       console.log("ContractService not yet initialized, will try to fetch later if needed")
//     }
//   }

//   private async ensureContractsRegistered(): Promise<void> {
//     if (this.contractRegistrationPromise) {
//       await this.contractRegistrationPromise
//     }
//   }

//   public async getIdentityRegistry(): Promise<IdentityRegistryContract | undefined> {
//     if (this.identityRegistryContract) {
//       return this.identityRegistryContract
//     }

//     // If we still have no address, try ContractService as fallback
//     if (!this.identityRegistryAddress) {
//       try {
//         // Get address from ContractService
//         this.identityRegistryAddress = await this.contractService.getContractAddress(
//           DEFAULT_CONTRACTS.identityRegistry,
//         )
//         if (!this.identityRegistryAddress) {
//           throw new Error("Identity registry address not found")
//         }
//         console.log(
//           `Retrieved Identity Registry address from ContractService: ${this.identityRegistryAddress.toString()}`,
//         )
//       } catch (error) {
//         console.error("Error fetching Identity Registry address from ContractService:", error)
//         throw error
//       }
//     }

//     await this.ensureContractsRegistered()
//     try {
//       // Now try to get the artifact and create instance
//       const artifact = await this.contractService.getArtifactForContract(
//         DEFAULT_CONTRACTS.identityRegistry,
//       )
//       const identityRegistryInstance = await this.contractService.getContractWithArtifactAndAddress(
//         this.identityRegistryAddress,
//         this.admin,
//         artifact,
//       )
//       this.identityRegistryContract = identityRegistryInstance
//       return identityRegistryInstance
//     } catch (error) {
//       console.error("Error creating instance from existing address:", error)
//       throw error
//     }
//   }

//   public async deployIdentityRegistry(): Promise<IdentityRegistryContract> {
//     try {
//       const artifact = await this.contractService.getArtifactForContract(
//         DEFAULT_CONTRACTS.identityRegistry,
//       )

//       const deploy = IdentityRegistryContract.deploy(this.admin, artifact, this.admin.getAddress())

//       const deployed = await deploy
//         .send({
//           from: this.admin.getAddress(),
//         })
//         .deployed({
//           timeout: TESTNET_TIMEOUT,
//         })
//       this.identityRegistryAddress = deployed.address
//       return deployed
//     } catch (error) {
//       console.error("Error deploying identity registry:", error)
//       throw error
//     }
//   }

//   public async checkOtherUserZkID(
//     account: ObsidionAccountWalletWithKey,
//     address: AztecAddress,
//   ): Promise<boolean> {
//     const identityRegistry = await this.getIdentityRegistry()
//     if (!identityRegistry) {
//       throw new Error("Identity registry not found")
//     }
//     const args = [address.toField()]
//     const valid = await this.simulateIsValidAddress(args, account, identityRegistry.address)
//     return valid
//   }

//   public async checkExistingzkID(account: ObsidionAccountWalletWithKey): Promise<boolean> {
//     const identityRegistry = await this.getIdentityRegistry()
//     if (!identityRegistry) {
//       throw new Error("Identity registry not found")
//     }
//     try {
//       const args = [account.getAddress().toField()]
//       const valid = await this.simulateIsValidAddress(args, account, identityRegistry.address)
//       return valid
//     } catch (error) {
//       console.error("Error checking if zkID is valid:", error)
//       throw error
//     }
//   }

//   public async add_zkID(
//     account: ObsidionAccountWalletWithKey | AccountWallet,
//     contractProofData: {
//       vkey: bigint[]
//       vkey_hash: bigint
//       proof: bigint[]
//       public_inputs: bigint[]
//     },
//     zk_id: bigint,
//     options?: SendMethodOptions,
//   ): Promise<IdentityTransactionResult> {
//     this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)
//     const identityRegistry = await this.getIdentityRegistry()
//     if (!identityRegistry) {
//       throw new Error("Identity registry not found")
//     }

//     return createAsyncTransaction(
//       // Initialize and send transaction
//       async () => {
//         try {
//           console.log("Adding user to identity registry...")
//           console.log("contractProofData: ", contractProofData)

//           // removes the unused committed inputs
//           const newContractProofData = {
//             vkey: contractProofData.vkey,
//             vkey_hash: contractProofData.vkey_hash,
//             proof: contractProofData.proof,
//             public_inputs: contractProofData.public_inputs,
//           }

//           const sendOptions: SendMethodOptions = options ?? (await this.sendOptionsAdmin())

//           this.emit(
//             "status",
//             QueueStatus.PROVING_AND_SENDING,
//             TransactionProgress.PROVING_AND_SENDING,
//           )

//           const tx = identityRegistry
//             .withWallet(account)
//             .methods.verify_zkID(newContractProofData, zk_id, true, false)
//             .send(sendOptions)

//           const txHash = (await tx.getTxHash()).toString()
//           console.log("txHash: ", txHash)

//           return { tx, txHash }
//         } catch (error: unknown) {
//           if (error instanceof Error && error.message?.includes("authenticator not installed")) {
//             throw new Error(
//               "This account needs to be set up with authentication before registering an email. Please create a new account first.",
//             )
//           }
//           console.error("Error adding zkID to registry initialization:", error)
//           this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
//           throw error
//         }
//       },
//       // Wait for transaction completion
//       async ({ tx, txHash }) => {
//         try {
//           this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

//           await tx.wait({
//             timeout: TESTNET_TIMEOUT,
//           })

//           this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)
//           console.log("success adding")
//           return { txHash }
//         } catch (error) {
//           console.error("Error adding zkID to registry during wait:", error)
//           this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
//           throw error
//         }
//       },
//     )
//   }

//   public async remove_zkID_with_proof(
//     account: ObsidionAccountWalletWithKey | AccountWallet,
//     contractProofData: {
//       vkey: bigint[]
//       vkey_hash: bigint
//       proof: bigint[]
//       public_inputs: bigint[]
//     },
//     zk_id: bigint,
//     options?: SendMethodOptions,
//   ): Promise<IdentityTransactionResult> {
//     this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)
//     const identityRegistry = await this.getIdentityRegistry()
//     if (!identityRegistry) {
//       throw new Error("Identity registry not found")
//     }

//     return createAsyncTransaction(
//       // Initialize and send transaction
//       async () => {
//         try {
//           console.log("Removing user from identity registry...")
//           const sendOptions: SendMethodOptions = options ?? (await this.sendOptionsAdmin())

//           // removes the unused committed inputs
//           const newContractProofData = {
//             vkey: contractProofData.vkey,
//             vkey_hash: contractProofData.vkey_hash,
//             proof: contractProofData.proof,
//             public_inputs: contractProofData.public_inputs,
//           }

//           this.emit(
//             "status",
//             QueueStatus.PROVING_AND_SENDING,
//             TransactionProgress.PROVING_AND_SENDING,
//           )

//           const tx = identityRegistry
//             .withWallet(account)
//             .methods.verify_zkID(newContractProofData, zk_id, false, true)
//             .send(sendOptions)

//           const txHash = (await tx.getTxHash()).toString()

//           return { tx, txHash }
//         } catch (error) {
//           console.error("Error removing zkID from registry initialization:", error)
//           this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
//           throw error
//         }
//       },
//       // Wait for transaction completion
//       async ({ tx, txHash }) => {
//         try {
//           this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

//           await tx.wait({
//             timeout: TESTNET_TIMEOUT,
//           })

//           this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)

//           return { txHash }
//         } catch (error) {
//           console.error("Error removing zkID from registry during wait:", error)
//           this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
//           throw error
//         }
//       },
//     )
//   }

//   public async remove_zkID_with_address(
//     account: ObsidionAccountWalletWithKey,
//     options?: SendMethodOptions,
//   ): Promise<IdentityTransactionResult> {
//     this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)
//     const identityRegistry = await this.getIdentityRegistry()
//     if (!identityRegistry) {
//       throw new Error("Identity registry not found")
//     }

//     return createAsyncTransaction(
//       // Initialize and send transaction
//       async () => {
//         try {
//           console.log("Removing user from identity registry...")
//           const sendOptions: SendMethodOptions = options ?? (await this.sendOptionsAdmin())

//           this.emit(
//             "status",
//             QueueStatus.PROVING_AND_SENDING,
//             TransactionProgress.PROVING_AND_SENDING,
//           )

//           const tx = identityRegistry
//             .withWallet(account)
//             .methods.remove_zkID_with_address()
//             .send(sendOptions)

//           const txHash = (await tx.getTxHash()).toString()

//           return { tx, txHash }
//         } catch (error) {
//           console.error("Error removing zkID from registry initialization:", error)
//           this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
//           throw error
//         }
//       },
//       // Wait for transaction completion
//       async ({ tx, txHash }) => {
//         try {
//           this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

//           await tx.wait({
//             timeout: TESTNET_TIMEOUT,
//           })

//           this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)

//           return { txHash }
//         } catch (error) {
//           console.error("Error removing zkID from registry during wait:", error)
//           this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
//           throw error
//         }
//       },
//     )
//   }

//   public async is_valid_zkID(
//     account: ObsidionAccountWalletWithKey | AccountWallet,
//     zk_id: bigint,
//   ): Promise<boolean> {
//     const identityRegistry = await this.getIdentityRegistry()
//     if (!identityRegistry) {
//       throw new Error("Identity registry not found")
//     }
//     try {
//       let isValid: boolean
//       if (account instanceof ObsidionAccountWalletWithKey) {
//         //turn zkid from string to 0x bigint
//         const args = [Fr.fromString(zk_id.toString())]
//         isValid = await this.simulatePublicIsValidZkID(args, account, identityRegistry.address)
//       } else {
//         isValid = await identityRegistry.methods.is_valid_zkID(zk_id).simulate({
//           from: this.admin.getAddress(),
//         })
//       }
//       console.log("isValid: ", isValid)
//       return isValid
//     } catch (error) {
//       console.error("Error checking if zkID is valid:", error)
//       throw error
//     }
//   }

//   public async get_address_from_zkID(
//     account: ObsidionAccountWalletWithKey | AccountWallet,
//     zk_id: bigint,
//   ): Promise<AztecAddress> {
//     const identityRegistry = await this.getIdentityRegistry()
//     if (!identityRegistry) {
//       throw new Error("Identity registry not found")
//     }

//     try {
//       let address: AztecAddress
//       if (account instanceof ObsidionAccountWalletWithKey) {
//         const args = [Fr.fromString(zk_id.toString())]
//         const response = await this.simulatePublicGetAddressFromZkID(
//           args,
//           account,
//           identityRegistry.address,
//         )
//         if (!response) {
//           throw new Error("Failed to simulate public get_address_from_zkID")
//         }
//         const initResponse = response.toString()
//         address = AztecAddress.fromString(initResponse)
//       } else {
//         address = await identityRegistry
//           .withWallet(account)
//           .methods.get_address_from_zkID(zk_id)
//           .simulate({ from: this.admin.getAddress() })
//       }
//       console.log("address: ", address)
//       return address
//     } catch (error) {
//       console.error("Error getting address from zkID:", error)
//       throw error
//     }
//   }

//   public async get_zkID_from_address(
//     account: ObsidionAccountWalletWithKey | AccountWallet,
//   ): Promise<any> {
//     const identityRegistry = await this.getIdentityRegistry()
//     if (!identityRegistry) {
//       throw new Error("Identity registry not found")
//     }

//     try {
//       let zkID: Fr
//       const address = account.getAddress()
//       if (account instanceof ObsidionAccountWalletWithKey) {
//         const args = [address.toField()]
//         const response = await this.simulatePublicGetZkIDFromAddress(
//           args,
//           account,
//           identityRegistry.address,
//         )
//         if (!response) {
//           throw new Error("Failed to simulate public get_zkID_from_address")
//         }
//         const initResponse = response.toString()
//         zkID = Fr.fromString(initResponse)
//       } else {
//         zkID = await identityRegistry
//           .withWallet(account)
//           .methods.get_zkID_from_address(address)
//           .simulate({ from: this.admin.getAddress() })
//         console.log("zkID: ", zkID)
//         return zkID
//       }
//     } catch (error) {
//       console.error("Error getting zkID from address:", error)
//       throw error
//     }
//   }

//   private async simulatePublicIsValidZkID(
//     args: Fr[],
//     account: ObsidionAccountWalletWithKey,
//     contractAddress: AztecAddress,
//   ): Promise<boolean> {
//     const identityRegistry = await this.getIdentityRegistry()
//     if (!identityRegistry) {
//       throw new Error("Identity registry not found")
//     }
//     const functionSignature = "is_valid_zkID(Field)"
//     const response = await simulatePublicCall(
//       account,
//       identityRegistry.artifact,
//       functionSignature,
//       contractAddress,
//       args,
//     )
//     if (!response) {
//       throw new Error("Failed to simulate public is_valid_zkID")
//     }
//     const valid = isValidBool(response)
//     return valid
//   }

//   private async simulatePublicGetZkIDFromAddress(
//     args: Fr[],
//     account: ObsidionAccountWalletWithKey,
//     contractAddress: AztecAddress,
//   ): Promise<Fr[][]> {
//     const identityRegistry = await this.getIdentityRegistry()
//     if (!identityRegistry) {
//       throw new Error("Identity registry not found")
//     }
//     const functionSignature = "get_zkID_from_address((Field))"
//     const response = await simulatePublicCall(
//       account,
//       identityRegistry.artifact,
//       functionSignature,
//       contractAddress,
//       args,
//     )
//     if (!response) {
//       throw new Error("Failed to simulate public get_zkID_from_address")
//     }
//     return response
//   }

//   private async simulatePublicGetAddressFromZkID(
//     args: Fr[],
//     account: ObsidionAccountWalletWithKey,
//     contractAddress: AztecAddress,
//   ): Promise<Fr[][]> {
//     const identityRegistry = await this.getIdentityRegistry()
//     if (!identityRegistry) {
//       throw new Error("Identity registry not found")
//     }
//     const functionSignature = "get_address_from_zkID((Field))"
//     const response = await simulatePublicCall(
//       account,
//       identityRegistry.artifact,
//       functionSignature,
//       contractAddress,
//       args,
//     )
//     if (!response) {
//       throw new Error("Failed to simulate public get_address_from_zkID")
//     }
//     console.log("response: ", response)
//     return response
//   }

//   private async simulateIsValidAddress(
//     args: Fr[],
//     account: ObsidionAccountWalletWithKey,
//     contractAddress: AztecAddress,
//   ): Promise<boolean> {
//     const identityRegistry = await this.getIdentityRegistry()
//     if (!identityRegistry) {
//       throw new Error("Identity registry not found")
//     }
//     const functionSignature = "is_valid_address((Field))"
//     const response = await simulatePublicCall(
//       account,
//       identityRegistry.artifact,
//       functionSignature,
//       contractAddress,
//       args,
//     )
//     if (!response) {
//       throw new Error("Failed to simulate public is_valid_address")
//     }
//     const valid = isValidBool(response)
//     return valid
//   }

//   private async sendOptionsAdmin(options?: SendMethodOptions) {
//     const sendOptions: SendMethodOptions = options ?? {
//       from: this.admin.getAddress(),
//       fee: {
//         gasSettings: GasSettings.default({
//           maxFeesPerGas: (await this.admin.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
//         }),
//       },
//       txNonce: Fr.random(),
//       cancellable: true,
//     }

//     return sendOptions
//   }
// }
