// import { AztecAddress, deriveKeys, Fr, type PXE } from "@aztec/aztec.js"
// import { EmailRegistryContract } from "@obsidion/kernel"
// import { initalisePXE, getDefaultFeeOptions, getTestAccount } from "../utils/helpers"
// import RegistryStore from "../utils/registryStore"
// import { PublicKeyRegistry } from "../utils/PublicKeyRegistry"
// import { Base64 } from "ox"
// import dotenv from "dotenv"

// dotenv.config()

// export class EmailRegistryService {
//   public contract: EmailRegistryContract | null = null
//   private pxe: PXE | null = null

//   async initialize() {
//     if (!this.pxe) {
//       this.pxe = await initalisePXE()
//     }
//     return this.pxe
//   }

//   async getOrDeployContract() {
//     if (!this.pxe) throw new Error("PXE not initialized")

//     const registryAddress = RegistryStore.getAddress() || process.env.REGISTRY_CONTRACT_ADDRESS
//     const account = await getTestAccount(this.pxe)

//     if (!registryAddress) {
//       console.log("Deploying new registry contract...")
//       const contract = await this.deployContract(account)
//       RegistryStore.setAddress(contract.address.toString())
//       this.contract = contract
//     } else {
//       this.contract = await EmailRegistryContract.at(
//         AztecAddress.fromString(registryAddress),
//         account,
//       )
//     }

//     return this.contract
//   }

//   private async deployContract(account: any) {
//     if (!this.pxe) throw new Error("PXE not initialized")

//     const emailRegistrySecretKey = Fr.random()
//     const emailRegistryPublicKeys = (await deriveKeys(emailRegistrySecretKey)).publicKeys
//     const paymentOptions = await getDefaultFeeOptions(this.pxe)

//     const contract = EmailRegistryContract.deployWithPublicKeys(
//       emailRegistryPublicKeys,
//       account,
//       account.getCompleteAddress().address,
//     )

//     return await contract.send(paymentOptions).deployed()
//   }

//   public async updateContractJWK_ID(contract: EmailRegistryContract) {
//     if (!this.pxe) throw new Error("PXE not initialized")
//     if (!contract) throw new Error("Registry address is required")

//     const account = await this.getObsidionAccount()
//     const hashFields = await this.fetchGooglePublicKeys()

//     // Check each hash and add if not already whitelisted
//     for (const hash of hashFields) {
//       const isValid = await contract.withWallet(account).methods.is_valid_jwk(hash).simulate()

//       if (!isValid) {
//         await contract.withWallet(account).methods.add_jwk(hash).send().wait()
//         // Store the new JWK ID
//         RegistryStore.addJwkId(hash.toString())

//         console.log(`Added JWK ID: ${hash.toString()}`)
//       }
//     }

//     // After adding new keys, check and remove old ones
//     await this.removeOldJWK_ID(contract)
//   }

//   //TODO: not working correctly
//   private async removeOldJWK_ID(contract: EmailRegistryContract) {
//     if (!this.pxe) throw new Error("PXE not initialized")
//     if (!contract) throw new Error("Registry address is required")

//     const account = await this.getObsidionAccount()
//     const currentGoogleKeys = await this.fetchGooglePublicKeys()
//     const convertedCurrentGoogleKeys = currentGoogleKeys.map((key) => `${key.toString()}`)
//     console.log("currentGoogleKeys", convertedCurrentGoogleKeys)
//     const storedJwkIds = RegistryStore.getJwkIds()
//     console.log("storedJwkIds", storedJwkIds)

//     // Convert current Google keys to strings for comparison

//     // Check each stored JWK ID and remove only the outdated ones
//     for (const storedJwkId of storedJwkIds) {
//       if (!convertedCurrentGoogleKeys.includes(storedJwkId)) {
//         const isStillValid = await contract
//           .withWallet(account)
//           .methods.is_valid_jwk(Fr.fromString(storedJwkId))
//           .simulate()

//         if (isStillValid) {
//           console.log("removing", storedJwkId)
//           await contract
//             .withWallet(account)
//             .methods.remove_jwk(Fr.fromString(storedJwkId))
//             .send()
//             .wait()
//           RegistryStore.removeJwkId(storedJwkId) // Remove only this specific JWK ID
//         }
//       }
//     }

//     // Add any new keys that aren't already stored
//     convertedCurrentGoogleKeys.forEach((key) => {
//       if (!storedJwkIds.includes(key as `0x${string}`)) {
//         RegistryStore.addJwkId(key as `0x${string}`)
//       }
//     })
//   }

//   // private async getObsidionAccount() {
//   //   if (!this.pxe) throw new Error("PXE not initialized")
//   //   return await getTestAccount(this.pxe)
//   // }

//   public async fetchGooglePublicKeys(): Promise<Fr[]> {
//     const publicKeyRegistry = new PublicKeyRegistry()
//     const response = await fetch("https://www.googleapis.com/oauth2/v3/certs")
//     const { keys } = await response.json()

//     const firstkey = keys[0]
//     const secondkey = keys[1]

//     const first_jwk_id = await publicKeyRegistry.deriveJwkId(
//       Base64.toBytes(firstkey.n),
//       Base64.toBytes(firstkey.e),
//     )
//     const second_jwk_id = await publicKeyRegistry.deriveJwkId(
//       Base64.toBytes(secondkey.n),
//       Base64.toBytes(secondkey.e),
//     )

//     const hashFields = [Fr.fromString(first_jwk_id), Fr.fromString(second_jwk_id)]

//     return hashFields
//   }

//   public async addAudToContract(aud: string) {
//     const publicKeyRegistry = new PublicKeyRegistry()
//     if (!this.pxe) throw new Error("PXE not initialized")
//     if (!this.contract) throw new Error("Contract not initialized")

//     const account = await this.getObsidionAccount()

//     //check if aud is already in the contract
//     const audHash = await publicKeyRegistry.processAud(aud)
//     try {
//       const isAudInContract = await this.contract
//         .withWallet(account)
//         .methods.is_aud_allowed(Fr.fromString(audHash))
//         .simulate()
//       if (isAudInContract) {
//         console.log("Aud already in contract")
//         return
//       }

//       await this.contract.withWallet(account).methods.add_aud(Fr.fromString(audHash)).send().wait()
//       console.log("Aud added to contract")
//     } catch (error) {
//       console.error("Error adding aud to contract:", error)
//     }
//   }

//   public async removeAudFromContract(aud: string) {
//     const publicKeyRegistry = new PublicKeyRegistry()
//     if (!this.pxe) throw new Error("PXE not initialized")
//     if (!this.contract) throw new Error("Contract not initialized")

//     const account = await this.getObsidionAccount()

//     try {
//       const audHash = await publicKeyRegistry.processAud(aud)
//       await this.contract
//         .withWallet(account)
//         .methods.remove_aud(Fr.fromString(audHash))
//         .send()
//         .wait()
//       console.log("Aud removed from contract")
//     } catch (error) {
//       console.error("Error removing aud from contract:", error)
//     }
//   }

//   public async getContractAddress() {
//     if (!this.contract) throw new Error("Contract not initialized")
//     return this.contract.address.toString()
//   }
// }
