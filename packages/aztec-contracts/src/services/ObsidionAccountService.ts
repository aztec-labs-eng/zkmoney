// import { Fr } from "@aztec/foundation/fields"
// import { AztecAddress } from "@aztec/stdlib/aztec-address"
// import { CompleteAddress } from "@aztec/stdlib/contract"
// import { AztecNode } from "@aztec/aztec.js/node"
// import { DeployMethod } from "@aztec/aztec.js/contracts"
// import { publishInstance } from "@aztec/aztec.js/deployment"
// import { publishContractClass } from "@aztec/aztec.js/deployment"
// import { AccountManager } from "@aztec/aztec.js/wallet"
// import { getAccountContractAddress, type Salt } from "@aztec/aztec.js/account"
// import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/entrypoints/payload"
// import {
//   ObsidionAccountContractClass,
//   ObsidionAccountWithSecretKey,
//   ObsidionAccount,
//   ObsidionAuthenticatorInterface,
//   ObsidionWallet,
// } from "../obsidion/index.js"
// import { ObsidionAccountContract } from "../artifacts/ObsidionAccount.js"
// import { PXE } from "@aztec/pxe/server"

// export type CreateObsidionAccountWalletOptions = {
//   salt?: Fr
//   timeout?: number
//   updateStatus?: (status: string) => void
// }

// export type GetObsidionAccountWalletOptions = {
//   completeAddress?: CompleteAddress
//   register?: boolean
// }

// // /**
// //  * Creates an Account that relies on an ECDSA signing key for authentication.
// //  * @param pxe - An PXE server instance.
// //  * @param secretKey - Secret key used to derive all the keystore keys.
// //  * @param authWitnessProvider - Auth witness provider instance.
// //  * @param fpcAddress - Obsidian FPC address paying for the fees.
// //  * @param salt - Deployment salt. optional.
// //  */

// export class ObsidionAccountService {
//   private wallet: ObsidionWallet

//   constructor(wallet: ObsidionWallet) {
//     this.wallet = wallet
//   }

//   public async createObsidionAccountWallet(
//     secretKey: Fr,
//     authWitnessProvider: ObsidionAuthenticatorInterface,
//     options?: CreateObsidionAccountWalletOptions,
//   ): Promise<ObsidionAccountWithSecretKey> {
//     const { updateStatus } = options ?? {}

//     updateStatus?.(`Crafting account...`)
//     const SALT = options?.salt ?? (await authWitnessProvider.getSalt())

//     console.log("Creating obsidion account with params:", {
//       secretKey: secretKey.toString(),
//       authWitnessProvider: {
//         type: authWitnessProvider.constructor.name,
//       },
//       salt: SALT?.toString(),
//     })

//     const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
//       authWitnessProvider,
//     )

//     const accountManager = await AccountManager.create(
//       this.wallet,
//       secretKey,
//       obsidionAccountContractClass,
//       SALT,
//     )

//     console.log("accountManager address: ", accountManager.address.toString())

//     // Note: wonder if this registration is needed here when registerAccount is done in getDeployPayloadPromise
//     // If registerContract is also done under the hood, we can remove this
//     // await accountManager.register()

//     // Instanciate ObsidionAccountWalletWithKey
//     const obsidionAccount = new ObsidionAccountWithSecretKey(
//       this.wallet,
//       new ObsidionAccount(
//         authWitnessProvider,
//         await accountManager.getCompleteAddress(),
//         await this.wallet.node.getNodeInfo(),
//         {
//           deployPayloadPromise: this.getDeployPayloadPromise(
//             accountManager,
//             obsidionAccountContractClass,
//           ),
//           accountClassId: accountManager.getInstance().currentContractClassId,
//         },
//       ),
//       secretKey,
//       this.wallet.node,
//       await obsidionAccountContractClass.getContractArtifact(),
//       SALT,
//     )

//     return obsidionAccount
//   }

//   public async getObsidionAccountWallet(
//     secretKey: Fr,
//     authWitnessProvider: ObsidionAuthenticatorInterface,
//     salt: Salt, // now this is init arg hash but still called salt
//     options: GetObsidionAccountWalletOptions,
//   ): Promise<ObsidionAccountWithSecretKey> {
//     const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
//       authWitnessProvider,
//       options.register ? secretKey : undefined,
//     )

//     const accountManager = await AccountManager.create(
//       this.wallet,
//       secretKey,
//       obsidionAccountContractClass,
//       salt,
//     )

//     const compAddress = options.completeAddress ?? (await accountManager.getCompleteAddress())

//     const isInitialPubkeys = await authWitnessProvider.getIsInitialPubkeys(this.wallet.node, [
//       accountManager.address.toField(),
//     ])

//     return new ObsidionAccountWithSecretKey(
//       this.wallet,
//       new ObsidionAccount(authWitnessProvider, compAddress, await this.wallet.node.getNodeInfo(), {
//         // if the contract is publicly deployed, we don't need to deploy it again
//         deployPayloadPromise: (await this.wallet.pxe.getContractMetadata(accountManager.address))
//           .isContractPublished
//           ? undefined
//           : this.getDeployPayloadPromise(accountManager, obsidionAccountContractClass),

//         /// TODO: isInitialPubkeys === true -> pass accountClassId
//         accountClassId: isInitialPubkeys
//           ? accountManager.getInstance().currentContractClassId
//           : undefined,
//       }),
//       secretKey,
//       this.wallet.node,
//       await obsidionAccountContractClass.getContractArtifact(),
//       salt,
//     )
//   }

//   private async getDeployPayloadPromise(
//     accountManager: AccountManager,
//     accContractClass: ObsidionAccountContractClass,
//   ): Promise<ExecutionPayload> {
//     const artifact = await accContractClass.getContractArtifact()
//     const deployMethod = new DeployMethod(
//       accountManager.getInstance().publicKeys,
//       this.wallet,
//       artifact,
//       (address) => ObsidionAccountContract.at(address, artifact, this.wallet),
//     )

//     const instance = await deployMethod.getInstance({
//       skipInitialization: true,
//       skipInstancePublication: false,
//       // class already published -> skip class publication and vice versa
//       // skipClassPublication: isContractClassPubliclyRegistered,
//       contractAddressSalt: new Fr(accountManager.salt),
//     })

//     const calls: ExecutionPayload[] = []

//     /// In testnet where l1 chain id is 11155111, class has already been registered so we can skip this.
//     if ((await this.wallet.node.getChainId()) === 31337) {
//       const classRegister = await publishContractClass(this.wallet, artifact)
//       calls.push(await classRegister.request())
//     }

//     const publicDeploy = await publishInstance(this.wallet, instance)
//     calls.push(await publicDeploy.request())

//     return mergeExecutionPayloads(calls)
//   }

//   /**
//    * Precomputes the account address for a given secret key and salt.
//    * @param secretKey - Secret key used to derive all the keystore keys.
//    * @param authWitnessProvider - Auth witness provider instance.
//    */
//   public async precomputeAccountAddress(
//     secretKey: Fr,
//     authWitnessProvider: ObsidionAuthenticatorInterface,
//   ): Promise<AztecAddress> {
//     const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
//       authWitnessProvider,
//     )

//     const salt = await authWitnessProvider.getSalt()
//     return await getAccountContractAddress(obsidionAccountContractClass, secretKey, salt)
//   }
// }
