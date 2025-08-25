import { SECRET_KEY_STORAGE_KEY } from "./constants"
import { IStorageAdapter } from "./adapter"

export class SecretKeyStorage {
  private static instance: SecretKeyStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): SecretKeyStorage {
    if (!SecretKeyStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      SecretKeyStorage.instance = new SecretKeyStorage(storage)
      console.log("SecretKeyStorage instance created")
    }
    return SecretKeyStorage.instance
  }

  public async getSecretKey(webauthnCredentialId: string): Promise<string | undefined> {
    const saved = await this.storage.getItem(SECRET_KEY_STORAGE_KEY)
    if (saved !== null) {
      const secretKeys = JSON.parse(saved)
      return secretKeys[webauthnCredentialId]
    }
    // Set default value in storage if it doesn't exist
    await this.setSecretKey(webauthnCredentialId, "")
    return undefined
  }

  public async setSecretKey(webauthnCredentialId: string, value: string): Promise<void> {
    const saved = await this.storage.getItem(SECRET_KEY_STORAGE_KEY)
    if (saved !== null) {
      const secretKeys = JSON.parse(saved)
      if (value === "") {
        delete secretKeys[webauthnCredentialId]
      } else {
        secretKeys[webauthnCredentialId] = value
      }
      await this.storage.setItem(SECRET_KEY_STORAGE_KEY, JSON.stringify(secretKeys))
    } else {
      await this.storage.setItem(
        SECRET_KEY_STORAGE_KEY,
        JSON.stringify({ [webauthnCredentialId]: value }),
      )
    }
  }
}
