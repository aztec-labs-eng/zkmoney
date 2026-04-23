import { AccountState, WebAuthnData } from "src/types"
import { assert } from "ts-essentials"
import { NetworkStorage } from "./NetworkStorage"
import { ACCOUNT_STORAGE_KEY } from "./constants"
import { IStorageAdapter } from "./adapter"
import { globalEventEmitter } from "../services"
import { AUTH_TYPE } from "@obsidion/sdk"

/**
 * Single-account wallet storage keyed per network.
 *
 * wallet-mobile targets one account per network. The old tuple-map shape
 * (`[index, AccountState][] + currentIndex`) was collapsed to a direct
 * `AccountState | null` after multi-account support and the
 * switch/remove/rename flows were retired.
 */
type WalletData = Record<string, AccountState | null>

export class AccountStorage {
  private static instance: AccountStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): AccountStorage {
    if (!AccountStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      AccountStorage.instance = new AccountStorage(storage)
    }
    return AccountStorage.instance
  }

  private async readAll(): Promise<WalletData> {
    const data = await this.storage.getItem(ACCOUNT_STORAGE_KEY)
    if (!data) return {}
    return JSON.parse(data)
  }

  private async writeAll(walletData: WalletData): Promise<void> {
    await this.storage.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(walletData))
  }

  private async networkKey(): Promise<string> {
    return (await NetworkStorage.get().getNetwork()).name
  }

  /** Returns the account for the active network, or `undefined` if none exists yet. */
  public async getAccount(): Promise<AccountState | undefined> {
    const data = await this.readAll()
    const network = await this.networkKey()
    return data[network] ?? undefined
  }

  /** Returns whether an account is currently stored for the active network. */
  public async hasAccount(): Promise<boolean> {
    return (await this.getAccount()) !== undefined
  }

  /** Overwrite the stored account for the active network. */
  public async setAccount(accountState: AccountState): Promise<void> {
    const data = await this.readAll()
    const network = await this.networkKey()
    data[network] = accountState
    await this.writeAll(data)
  }

  /** Persist an update to the current account. Emits `emitAccountUpdated`. */
  public async updateAccount(accountState: AccountState): Promise<void> {
    const existing = await this.getAccount()
    assert(existing, "No account to update")
    assert(
      existing.completeAddress === accountState.completeAddress,
      "updateAccount cannot change completeAddress",
    )
    await this.setAccount(accountState)
    globalEventEmitter.emitAccountUpdated({ accountId: accountState.completeAddress })
  }

  /** Convenience: add a WebAuthn-backed account (also used by the test path — see TestAlphaAuthService). */
  public async addWebauthnAccount(
    name: string,
    completeAddress: string,
    webauthnData: WebAuthnData,
  ): Promise<void> {
    await this.setAccount({
      name,
      completeAddress,
      signKeyConfig: {
        type: AUTH_TYPE.WEB_AUTHN,
        webauthnData,
      },
      transactions: [],
    })
  }

  public async getWebAuthnDataForCurrentAccount(): Promise<WebAuthnData | undefined> {
    const account = await this.getAccount()
    return account?.signKeyConfig.webauthnData
  }

  public async getAccountName(): Promise<string> {
    const account = await this.getAccount()
    assert(account, "No account selected")
    return account.name
  }
}
