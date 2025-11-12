// import { hexToBytes } from "viem"
// import { type SignReturnType, SignParameters } from "webauthn-p256"
// import { assert } from "ts-essentials"
// import { AztecAddress } from "@aztec/stdlib/aztec-address"
// import { Fr } from "@aztec/foundation/fields"
// import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
// import { ObsidionAuthenticatorService, IWebAuthnAuthenticatorServiceStorage } from "./interfaces.js"
// import {
//   WebAuthnAuthenticator,
//   ObsidionAuthenticatorInterface,
// } from "../obsidion/authenticators/index.js"
// import { WebauthnModuleContract } from "../artifacts/WebauthnModule.js"
// import { ContractService, DEFAULT_CONTRACTS } from "./index.js"
// import { WebauthnData } from "../obsidion/authenticators/WebAuthnAuthenticator.js"

// let webAuthnLoginInProgress = false
// let deploymentInProgress: Promise<AztecAddress | undefined> | null = null
// let contractRegistrationInProgress = false

// export class WebAuthnAuthenticatorService implements ObsidionAuthenticatorService {
//   private contractService: ContractService = ContractService.getInstance()
//   private webauthnModuleAddress: AztecAddress | undefined
//   private authenticator: WebAuthnAuthenticator | undefined
//   private storage: IWebAuthnAuthenticatorServiceStorage
//   private deployer: AccountWallet | undefined
//   private userWallet: AccountWallet | undefined
//   private webauthnAPI: IWebAuthnAPI
//   private eventHandler: IEventHandler

//   constructor(
//     storage: IWebAuthnAuthenticatorServiceStorage,
//     webauthnAPI: IWebAuthnAPI,
//     eventHandler: IEventHandler,
//     options: {
//       deployer?: AccountWallet
//       userWallet?: AccountWallet
//     },
//   ) {
//     this.storage = storage
//     this.webauthnAPI = webauthnAPI
//     this.eventHandler = eventHandler

//     this.deployer = options.deployer
//     this.userWallet = options.userWallet

//     // Try to get ContractService singleton instance
//     try {
//       if (!contractRegistrationInProgress) {
//         contractRegistrationInProgress = true
//         this.contractService
//           .registerContractWithName(DEFAULT_CONTRACTS.webauthnModule)
//           .catch((error: any) => {
//             console.error("Failed to register contracts during initialization:", error)
//           })
//       }
//     } catch (error) {
//       console.log("ContractService not yet initialized, will try to fetch later if needed")
//     }
//   }

//   public async getModuleAddress(): Promise<AztecAddress | undefined> {
//     if (this.webauthnModuleAddress) {
//       return this.webauthnModuleAddress
//     }

//     const storedAddress = await this.contractService.getContractAddress(
//       DEFAULT_CONTRACTS.webauthnModule,
//     )
//     if (storedAddress) {
//       this.webauthnModuleAddress = storedAddress
//       return storedAddress
//     }

//     // If deployment is already in progress, wait for it instead of starting a new one
//     if (deploymentInProgress) {
//       return deploymentInProgress
//     }

//     // Start deployment and store the promise globally
//     deploymentInProgress = this.deployModule()

//     try {
//       const moduleAddress = await deploymentInProgress
//       if (!moduleAddress) return undefined

//       this.webauthnModuleAddress = moduleAddress

//       this.contractService.setContractAddress(DEFAULT_CONTRACTS.webauthnModule, moduleAddress)

//       return moduleAddress
//     } finally {
//       // Clear the global deployment promise when done
//       deploymentInProgress = null
//     }
//   }

//   private async deployModule(): Promise<AztecAddress | undefined> {
//     console.debug("deployWebAuthnModule...")

//     if (!this.deployer) {
//       throw new Error("Deployer not initialized")
//     }

//     try {
//       const artifact = await this.contractService.getArtifactForContract("webauthnModule")
//       const options = await getPaymentOptions(this.deployer.getAddress(), true)

//       const webauthnModuleAddress = (
//         await WebauthnModuleContract.deploy(this.deployer, artifact)
//           .send({
//             ...options,
//             skipInstancePublication: false,
//             skipInitialization: false,
//           })
//           .wait()
//       ).contract.address

//       return webauthnModuleAddress
//     } catch (error) {
//       console.error("Error deploying webauthn module: ", error)
//     }
//   }

//   public async getAuthenticator(): Promise<WebAuthnAuthenticator | undefined> {
//     if (this.authenticator) {
//       return this.authenticator
//     }

//     const webauthnCredential = await this.storage.getWebAuthnCredentialForCurrentAccount()
//     assert(webauthnCredential, "No webauthn data found for current account")

//     const webauthnModuleAddress = await this.getModuleAddress()
//     assert(webauthnModuleAddress, "No webauthn module address found")

//     return new WebAuthnAuthenticator(
//       webauthnModuleAddress,
//       webauthnCredential.credentialId,
//       Buffer.from(webauthnCredential.pubkey, "hex"),
//     )
//   }

//   public clearAuthenticator() {
//     this.authenticator = undefined
//   }

//   public async getSecretKey(): Promise<Fr | undefined> {
//     const webauthnCredential = await this.storage.getWebAuthnCredentialForCurrentAccount()
//     assert(webauthnCredential, "No webauthn data found for current account")

//     let secretKeyString
//     if (this.storage.getIsSecretKeyStoredToLocalStorage()) {
//       secretKeyString = await this.storage.getSecretKeyForWebAuthn(webauthnCredential.credentialId)
//     } else {
//       // Check if WebAuthn is already in progress
//       if (webAuthnLoginInProgress) {
//         return undefined
//       }

//       try {
//         webAuthnLoginInProgress = true

//         // // Dispatch event to show the modal
//         // window.dispatchEvent(new CustomEvent("webauthn:showModal", { detail: true }))
//         this.eventHandler.showModal(true)

//         // Call the guessPublicKeys method
//         secretKeyString = (await this.webauthnAPI.guessPublicKeys(webauthnCredential.credentialId))
//           .userHandle
//       } catch (error) {
//         console.error("WebAuthn operation failed:", error)
//         return undefined
//       } finally {
//         // Clean up: hide the modal and reset the flag
//         // window.dispatchEvent(new CustomEvent("webauthn:showModal", { detail: false }))
//         this.eventHandler.showModal(false)
//         webAuthnLoginInProgress = false
//       }
//     }

//     if (!secretKeyString) {
//       throw new Error("No secret key found for current account")
//     }

//     return Fr.fromString(secretKeyString)
//   }

//   // only used in create flow
//   public async createAuthenticator(
//     secretKey: string,
//     address: string,
//   ): Promise<ObsidionAuthenticatorInterface | undefined> {
//     // Create new WebAuthn account
//     const webauthnCredential = await this.webauthnAPI.createNewWebauthnCredential(
//       secretKey,
//       address,
//     )

//     const webauthnModuleAddress = await this.getModuleAddress()
//     assert(webauthnModuleAddress, "No webauthn module address found")

//     if (webauthnCredential.userId === "") return

//     if (this.storage.getIsSecretKeyStoredToLocalStorage()) {
//       this.storage.setSecretKeyForWebAuthn(webauthnCredential.credentialId, secretKey)
//     }

//     this.authenticator = new WebAuthnAuthenticator(
//       webauthnModuleAddress,
//       webauthnCredential.credentialId,
//       webauthnCredential.pubkey,
//     )

//     return this.authenticator
//   }

//   /// only used in import flow
//   public async recoverAuthenticator(): Promise<
//     { authenticator: ObsidionAuthenticatorInterface; secretkey?: string } | undefined
//   > {
//     const credential = await this.webauthnAPI.recoverWebauthnCredential()

//     const webauthnModuleAddress = await this.getModuleAddress()
//     assert(webauthnModuleAddress, "No webauthn module address found")

//     assert(credential.publicKey, "No pubkey found")

//     this.authenticator = new WebAuthnAuthenticator(
//       webauthnModuleAddress,
//       credential.id,
//       Buffer.from(hexToBytes(credential.publicKey as `0x${string}`)),
//     )

//     if (this.storage.getIsSecretKeyStoredToLocalStorage()) {
//       await this.storage.setSecretKeyForWebAuthn(credential.id, credential.userHandle)
//     }

//     return {
//       authenticator: this.authenticator,
//       secretkey: credential.userHandle,
//     }
//   }

//   async rotate(newAuthKey: WebauthnData, options?: SendMethodOptions, wallet?: AccountWallet) {
//     wallet = wallet ?? this.userWallet

//     if (!wallet) {
//       throw new Error("User wallet not initialized")
//     }

//     if (!this.contractService) {
//       throw new Error("ContractService not initialized")
//     }

//     const signingPubKeysX = Array.from(newAuthKey.publicKey.subarray(0, 32), (byte) => BigInt(byte))
//     const signingPubKeysY = Array.from(newAuthKey.publicKey.subarray(32, 64), (byte) =>
//       BigInt(byte),
//     )

//     try {
//       const webauthnModule = await this.contractService.getContract("webauthnModule", wallet)

//       if (!webauthnModule) {
//         throw new Error("Webauthn module contract not found")
//       }

//       const module = webauthnModule as WebauthnModuleContract
//       const result = module.methods
//         .rotate(signingPubKeysX, signingPubKeysY)
//         .send({ ...options, from: wallet.getAddress() })
//       const tx = await result.wait()

//       console.log("Rotation tx: ", tx.txHash.toString())
//       if (tx.status === TxStatus.SUCCESS) {
//         this.authenticator?.rotate(newAuthKey)
//       } else {
//         throw new Error("Rotation failed")
//       }
//     } catch (error) {
//       console.error("Error rotating auth key: ", error)
//     }
//   }
// }

// function getFormattedDate(): string {
//   const date = new Date()

//   const year = date.getFullYear()
//   const month = (date.getMonth() + 1).toString().padStart(2, "0") // Months are 0-based
//   const day = date.getDate().toString().padStart(2, "0")

//   return `${year}/${month}/${day}`
// }

// export interface IWebAuthnAPI {
//   createNewWebauthnCredential(
//     secretKey: string,
//     address: string,
//   ): Promise<{ userId: string; credentialId: string; pubkey: Buffer }>
//   recoverWebauthnCredential(
//     credentialId?: string,
//   ): Promise<{ publicKey: string; id: string; userHandle: string }>
//   guessPublicKeys(
//     credentialId?: string,
//   ): Promise<{ signature: SignReturnType; publicKeys: string[]; userHandle: string }>
// }

// export interface IEventHandler {
//   showModal: (show: boolean) => void
// }

// export class EventHandlerBrowser implements IEventHandler {
//   showModal(show: boolean) {
//     window.dispatchEvent(new CustomEvent("webauthn:showModal", { detail: show }))
//   }
// }

// export class EventHandlerNode implements IEventHandler {
//   showModal(show: boolean) {
//     console.log("not implemented")
//   }
// }

// export class WebAuthnAuthenticatorServiceStorageNode
//   implements IWebAuthnAuthenticatorServiceStorage
// {
//   private secretKeyMap: Map<string, string> = new Map()
//   private webauthnData:
//     | {
//         credentialId: string
//         pubkey: string
//       }
//     | undefined

//   constructor(webauthnData?: { credentialId: string; pubkey: string }) {
//     this.webauthnData = webauthnData
//   }

//   async getSecretKeyForWebAuthn(credentialId: string): Promise<string | undefined> {
//     return this.secretKeyMap.get(credentialId)
//   }

//   async setSecretKeyForWebAuthn(credentialId: string, secretKey: string): Promise<void> {
//     this.secretKeyMap.set(credentialId, secretKey)
//   }

//   async getWebAuthnCredentialForCurrentAccount(): Promise<
//     | {
//         credentialId: string
//         pubkey: string
//       }
//     | undefined
//   > {
//     return this.webauthnData
//   }

//   getIsSecretKeyStoredToLocalStorage(): boolean {
//     return false
//   }
// }

// export const createWebAuthnAuthenticatorService = (
//   options: {
//     webauthnData?: { credentialId: string; pubkey: string }
//     browserStorage?: IWebAuthnAuthenticatorServiceStorage
//     webauthnAPI?: IWebAuthnAPI
//   },
//   deployer?: AccountWallet,
//   userWallet?: AccountWallet,
// ) => {
//   if (typeof window !== "undefined" && options.browserStorage && options.webauthnAPI) {
//     return new WebAuthnAuthenticatorService(
//       options.browserStorage,
//       options.webauthnAPI,
//       new EventHandlerBrowser(),
//       {
//         deployer,
//         userWallet,
//       },
//     )
//   } else if (typeof window === "undefined" && options.webauthnData) {
//     return new WebAuthnAuthenticatorService(
//       new WebAuthnAuthenticatorServiceStorageNode(options.webauthnData),
//       new WebAuthnAPINode(),
//       new EventHandlerNode(),
//       {
//         deployer,
//         userWallet,
//       },
//     )
//   } else {
//     throw new Error("Invalid options")
//   }
// }

// export class WebAuthnAPINode implements IWebAuthnAPI {
//   async createNewWebauthnCredential(
//     secretKey: string,
//     address: string,
//   ): Promise<{ userId: string; credentialId: string; pubkey: Buffer }> {
//     throw new Error("Not implemented")
//   }

//   async recoverWebauthnCredential(
//     credentialId?: string,
//   ): Promise<{ publicKey: string; id: string; userHandle: string }> {
//     throw new Error("Not implemented")
//   }

//   async guessPublicKeys(
//     credentialId?: string,
//   ): Promise<{ signature: SignReturnType; publicKeys: string[]; userHandle: string }> {
//     throw new Error("Not implemented")
//   }

//   private async recoverSecp256r1PublicKeys(
//     signature: Pick<SignReturnType, "signature" | "webauthn">,
//   ) {
//     throw new Error("Not implemented")
//   }

//   private async sign(parameters: SignParameters): Promise<SignReturnType & { userHandle: string }> {
//     throw new Error("Not implemented")
//   }

//   private parseAsn1Signature(bytes: Uint8Array) {
//     throw new Error("Not implemented")
//   }

//   private arrayBufferToHex(buffer: ArrayBuffer): string {
//     throw new Error("Not implemented")
//   }
// }
