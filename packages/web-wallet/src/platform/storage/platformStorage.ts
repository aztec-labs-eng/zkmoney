import type { WalletPlatform } from "@obsidion/front-core"
import { deviceStash } from "./rollupStorage"
import { tabStash } from "./tabStash"
import { walletStorage } from "./walletStorage"
import { webStorage } from "./WebStorageAdapter"

/**
 * The page platform's storage: the tab's stash, the device's stash, the device's wallet store and
 * the account's storage.
 */
export const platformStorage: WalletPlatform["storage"] = {
  tabStash,
  deviceStash,
  wallet: walletStorage,
  account: webStorage,
}
