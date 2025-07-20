import { StorageAdapter } from "./interfaces"
import { AUTO_ADD_EMAIL_RECIPIENTS_KEY } from "./constants"

export class UserPreferencesStorage {
  private static instance: UserPreferencesStorage | null = null
  private adapter: StorageAdapter

  private constructor(adapter: StorageAdapter) {
    this.adapter = adapter
  }

  public static getInstance(adapter: StorageAdapter): UserPreferencesStorage {
    if (!UserPreferencesStorage.instance) {
      UserPreferencesStorage.instance = new UserPreferencesStorage(adapter)
    }
    return UserPreferencesStorage.instance
  }

  public getAutoAddEmailRecipients(): boolean {
    const saved = this.adapter.getItem(AUTO_ADD_EMAIL_RECIPIENTS_KEY)
    if (saved !== null) {
      return JSON.parse(saved)
    }
    // Set default value in storage if it doesn't exist
    this.setAutoAddEmailRecipients(true)
    return true
  }

  public setAutoAddEmailRecipients(value: boolean): void {
    this.adapter.setItem(AUTO_ADD_EMAIL_RECIPIENTS_KEY, JSON.stringify(value))
  }

  public clear(): void {
    this.adapter.removeItem(AUTO_ADD_EMAIL_RECIPIENTS_KEY)
  }
}
