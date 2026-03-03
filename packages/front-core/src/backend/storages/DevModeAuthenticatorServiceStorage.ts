// Old module-based dev-mode authenticator storage.
// Commented out for alpha -- the IDevModeAuthenticatorServiceStorage interface
// is no longer exported from @obsidion/sdk after the alpha refactor.
// Only wallet-web used this; it will need its own alpha update.

// import { AztecAddress } from "@aztec/stdlib/aztec-address"
// import { IDevModeAuthenticatorServiceStorage } from "@obsidion/sdk"
// import { AccountStorage } from "src/backend/storages"
//
// export class DevModeAuthenticatorServiceStorageBrowser
//   implements IDevModeAuthenticatorServiceStorage
// {
//   private devModuleAddress: AztecAddress | undefined
//
//   getDevModuleAddress(): AztecAddress | undefined {
//     return this.devModuleAddress
//   }
//
//   setDevModuleAddress(address: AztecAddress): void {
//     this.devModuleAddress = address
//   }
//
//   async getDevKeyForCurrentAccount(): Promise<string | undefined> {
//     return await AccountStorage.get().getDevKeyForCurrentAccount()
//   }
//
//   async setDevKeyForCurrentAccount(key: string) {
//     const currentAccount = await AccountStorage.get().getCurrentAccount()
//     if (!currentAccount) return
//     await AccountStorage.get().addDevAccount(
//       currentAccount.name,
//       currentAccount.completeAddress,
//       key,
//     )
//   }
// }
