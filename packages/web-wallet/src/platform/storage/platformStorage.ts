import type { WalletPlatform } from "@obsidion/front-core"
import { deviceLocks } from "./deviceLocks"
import { deviceStash } from "./rollupStorage"
import { tabStash } from "./tabStash"
import { walletStorage } from "./walletStorage"
import { webStorage } from "./WebStorageAdapter"

/**
 * The page platform's storage: the tab's stash, the device's stash, the device's wallet store, the
 * account's storage and the device's locks.
 */
export const platformStorage: WalletPlatform["storage"] = {
  tabStash,
  deviceStash,
  wallet: walletStorage,
  account: webStorage,
  locks: deviceLocks,
}
