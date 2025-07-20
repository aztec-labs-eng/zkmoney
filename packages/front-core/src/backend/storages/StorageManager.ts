import { StorageAdapter } from "./interfaces"
import { NetworkStorage } from "./NetworkStorage"
import { AccountStorage } from "./AccountStorage"
import { BalanceStorage } from "./BalanceStorage"
import { TokenStorage } from "./TokenStorage"
import { EmailStorage, LastJwkIdUpdateStorage } from "./EmailStorage"
import { IdentityStorage } from "./IdentityStorage"
import { ConnectionStorage } from "./ConnectionStorage"
import { UserPreferencesStorage } from "./UserPreferencesStorage"

export class StorageManager {
  private static instance: StorageManager | null = null

  public readonly network: NetworkStorage
  public readonly account: AccountStorage
  public readonly balance: BalanceStorage
  public readonly token: TokenStorage
  public readonly email: EmailStorage
  public readonly identity: IdentityStorage
  public readonly connection: ConnectionStorage
  public readonly preferences: UserPreferencesStorage
  public readonly lastJwkIdUpdate: LastJwkIdUpdateStorage

  private constructor(adapter: StorageAdapter, networkType: string = "testnet") {
    // Initialize in dependency order
    this.network = NetworkStorage.getInstance(adapter, networkType)
    this.account = AccountStorage.getInstance(adapter, this.network)
    this.balance = BalanceStorage.getInstance(adapter)
    this.token = TokenStorage.getInstance(adapter, this.network, this.account, this.balance)
    this.email = EmailStorage.getInstance(adapter)
    this.identity = IdentityStorage.getInstance(adapter)
    this.connection = ConnectionStorage.getInstance(adapter, this.account)
    this.preferences = UserPreferencesStorage.getInstance(adapter)
    this.lastJwkIdUpdate = LastJwkIdUpdateStorage.getInstance(adapter, this.network)
  }

  public static initialize(
    adapter: StorageAdapter,
    networkType: string = "testnet",
  ): StorageManager {
    if (!StorageManager.instance) {
      StorageManager.instance = new StorageManager(adapter, networkType)
    }
    return StorageManager.instance
  }

  public static getInstance(): StorageManager {
    if (!StorageManager.instance) {
      throw new Error("StorageManager not initialized. Call StorageManager.initialize() first.")
    }
    return StorageManager.instance
  }

  public static reset(): void {
    StorageManager.instance = null
  }
}

// Convenience function for quick access
export const storage = () => StorageManager.getInstance()
