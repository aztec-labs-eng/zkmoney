import { AUTO_ADD_EMAIL_RECIPIENTS_KEY } from "./constants"
import { IStorageAdapter } from "./adapter"

export class UserPreferencesStorage {
  private static instance: UserPreferencesStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): UserPreferencesStorage {
    if (!UserPreferencesStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      UserPreferencesStorage.instance = new UserPreferencesStorage(storage)
      console.log("UserPreferencesStorage instance created")
    }
    return UserPreferencesStorage.instance
  }

  public async getAutoAddEmailRecipients(): Promise<boolean> {
    const saved = await this.storage.getItem(AUTO_ADD_EMAIL_RECIPIENTS_KEY)
    if (saved !== null) {
      return JSON.parse(saved)
    }
    // Set default value in storage if it doesn't exist
    await this.setAutoAddEmailRecipients(true)
    return true
  }

  public async setAutoAddEmailRecipients(value: boolean): Promise<void> {
    await this.storage.setItem(AUTO_ADD_EMAIL_RECIPIENTS_KEY, JSON.stringify(value))
  }
}
