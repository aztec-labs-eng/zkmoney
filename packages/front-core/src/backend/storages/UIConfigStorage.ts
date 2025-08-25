import { UI_CONFIG_STORAGE_KEY } from "./constants"
import { IStorageAdapter } from "./adapter"
import { TokenAction } from "src/types"

export interface UIConfig {
  selectedAction: TokenAction | undefined
  selectedPage: string | undefined
  isHeaderOpen: boolean
  isDarkMode: boolean
  showNotes: boolean
  showGetInfo: boolean
  selectedSettingPage: string | undefined
}

const defaultUIConfig: UIConfig = {
  selectedAction: undefined,
  selectedPage: undefined,
  isHeaderOpen: true,
  isDarkMode: true,
  showNotes: false,
  showGetInfo: false,
  selectedSettingPage: "general",
}

export class UIConfigStorage {
  private static instance: UIConfigStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): UIConfigStorage {
    if (!UIConfigStorage.instance) {
      if (!storage) {
        throw new Error("First call to getInstance requires parameter")
      }

      UIConfigStorage.instance = new UIConfigStorage(storage)
      console.log("UIConfigStorage instance created")
    }
    return UIConfigStorage.instance
  }

  public async getUIConfig(): Promise<UIConfig> {
    const saved = await this.storage.getItem(UI_CONFIG_STORAGE_KEY)
    if (saved !== null) {
      const config = JSON.parse(saved)
      // Merge with defaults to handle missing properties
      return { ...defaultUIConfig, ...config }
    }
    // Set default value in storage if it doesn't exist
    await this.setUIConfig(defaultUIConfig)
    return defaultUIConfig
  }

  public async setUIConfig(config: UIConfig): Promise<void> {
    await this.storage.setItem(UI_CONFIG_STORAGE_KEY, JSON.stringify(config))
  }

  public async updateUIConfig(partialConfig: Partial<UIConfig>): Promise<void> {
    const currentConfig = await this.getUIConfig()
    const updatedConfig = { ...currentConfig, ...partialConfig }
    await this.setUIConfig(updatedConfig)
  }
}
