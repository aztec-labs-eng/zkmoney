import { IS_ANYTHING_IN_QUEUE_KEY } from "./constants"
import { IStorageAdapter } from "./adapter"

export class TxServiceStorage {
  private static instance: TxServiceStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): TxServiceStorage {
    if (!TxServiceStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      TxServiceStorage.instance = new TxServiceStorage(storage)
      console.log("TxServiceStorage instance created")
    }
    return TxServiceStorage.instance
  }

  public async getIsAnythingInQueue(): Promise<boolean> {
    const saved = await this.storage.getItem(IS_ANYTHING_IN_QUEUE_KEY)
    if (saved !== null) {
      return JSON.parse(saved)
    }
    // Set default value in storage if it doesn't exist
    await this.setIsAnythingInQueue(false)
    return false
  }

  public async setIsAnythingInQueue(value: boolean): Promise<void> {
    await this.storage.setItem(IS_ANYTHING_IN_QUEUE_KEY, JSON.stringify(value))
  }
}
