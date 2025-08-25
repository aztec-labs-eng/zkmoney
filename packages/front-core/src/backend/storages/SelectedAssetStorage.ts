import { SELECTED_ASSET_KEY } from "./constants"
import { IStorageAdapter } from "./adapter"
import { Asset } from "src/types"

export class SelectedAssetStorage {
  private static instance: SelectedAssetStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): SelectedAssetStorage {
    if (!SelectedAssetStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      SelectedAssetStorage.instance = new SelectedAssetStorage(storage)
      console.log("SelectedAssetStorage instance created")
    }
    return SelectedAssetStorage.instance
  }

  public async getSelectedAsset(): Promise<Asset | undefined> {
    const saved = await this.storage.getItem(SELECTED_ASSET_KEY)
    if (saved !== null) {
      return JSON.parse(saved)
    }
    // Set default value in storage if it doesn't exist
    await this.setSelectedAsset(undefined)
    return undefined
  }

  public async setSelectedAsset(value: Asset | undefined): Promise<void> {
    if (!value) return
    await this.storage.setItem(SELECTED_ASSET_KEY, JSON.stringify(value))
  }
}
