import { AztecAddress } from "@aztec/aztec.js"
import { IDevModeAuthenticatorServiceStorage } from "@obsidion/kernel"
import { AccountStorage } from "src/backend/storages"

export class DevModeAuthenticatorServiceStorageBrowser
  implements IDevModeAuthenticatorServiceStorage
{
  constructor(private accountStorage: AccountStorage) {}

  private devModuleAddress: AztecAddress | undefined

  getDevModuleAddress(): AztecAddress | undefined {
    return this.devModuleAddress
  }

  setDevModuleAddress(address: AztecAddress): void {
    this.devModuleAddress = address
  }

  getDevKeyForCurrentAccount(): string | undefined {
    return this.accountStorage.getDevKeyForCurrentAccount()
  }

  setDevKeyForCurrentAccount(key: string) {
    throw new Error("Not implemented")
  }
}
