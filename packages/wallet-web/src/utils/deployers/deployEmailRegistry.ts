// import { PXE, createLogger, Logger, Fr, deriveKeys, AccountWallet } from "@aztec/aztec.js"
// import { EmailRegistryContract } from "@obsidion/kernel"
// import { getPaymentOptions } from "../paymentOptions"
// import { EmailRegistryService } from "../zklogin/EmailRegistryService"
// export class EmailRegistryDeployer {
//   private logger: Logger
//   private admin: AccountWallet

//   constructor(admin: AccountWallet) {
//     this.admin = admin
//     this.logger = createLogger("EmailRegistry")
//   }

//   async deployEmailRegistry() {
//     console.log("Deploying new registry contract...")

//     const emailRegistrySecretKey = Fr.random()
//     const emailRegistryPublicKeys = (await deriveKeys(emailRegistrySecretKey)).publicKeys
//     const paymentOptions = await getPaymentOptions(this.admin)

//     const contract = EmailRegistryContract.deployWithPublicKeys(
//       emailRegistryPublicKeys,
//       this.admin,
//       this.admin.getCompleteAddress().address,
//     )

//     // TOODO: store registry address in backend...?

//     return await contract.send(paymentOptions).deployed()
//   }
// }

// export async function createEmailRegistryDeployer(admin: AccountWallet) {
//   return new EmailRegistryDeployer(admin)
// }
