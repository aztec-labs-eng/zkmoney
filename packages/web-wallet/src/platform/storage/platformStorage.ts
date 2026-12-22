import type { WalletPlatform } from "@obsidion/front-core"
import { deviceLocks } from "./deviceLocks"
import { deviceStash } from "./rollupStorage"
import { tabStash } from "./tabStash"
import { walletStorage } from "./walletStorage"
import { webStorage } from "./WebStorageAdapter"

export const platformStorage: WalletPlatform["storage"] = {
  tabStash,
  deviceStash,
  wallet: walletStorage,
  account: webStorage,
  locks: deviceLocks,
}
