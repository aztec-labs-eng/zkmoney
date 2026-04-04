import "@walletconnect/react-native-compat"

import AsyncStorage from "@react-native-async-storage/async-storage"
import { EthersAdapter } from "@reown/appkit-ethers-react-native"
import { createAppKit, type Storage } from "@reown/appkit-react-native"

import { APP_METADATA, TARGET_CHAIN, WALLETCONNECT_PROJECT_ID } from "./config"

console.log("[AppKit] Project ID:", WALLETCONNECT_PROJECT_ID ? `${WALLETCONNECT_PROJECT_ID.slice(0, 8)}...` : "EMPTY!")

const ethersAdapter = new EthersAdapter()

const storage: Storage = {
  getItem: async (key: string) => {
    const raw = await AsyncStorage.getItem(key)
    if (raw == null) return undefined
    try {
      return JSON.parse(raw)
    } catch {
      return raw
    }
  },
  setItem: async (key: string, value: unknown) => {
    const serialized = typeof value === "string" ? value : JSON.stringify(value)
    await AsyncStorage.setItem(key, serialized)
  },
  removeItem: async (key: string) => {
    await AsyncStorage.removeItem(key)
  },
  getKeys: async () => {
    const keys = await AsyncStorage.getAllKeys()
    return [...keys]
  },
  getEntries: async () => {
    const keys = await AsyncStorage.getAllKeys()
    const pairs = await AsyncStorage.multiGet([...keys])
    return pairs.map(([k, v]) => {
      if (v == null) return [k, ""]
      try {
        return [k, JSON.parse(v)]
      } catch {
        return [k, v]
      }
    })
  },
} as Storage

export const appKit = createAppKit({
  projectId: WALLETCONNECT_PROJECT_ID,
  metadata: APP_METADATA,
  networks: [TARGET_CHAIN],
  defaultNetwork: TARGET_CHAIN,
  adapters: [ethersAdapter],
  storage,
  featuredWalletIds: [
    "1ae92b26df02f0abca6304df07debccd18262fdf5fe82daa81593582dac9a369", // Rainbow
    "c57ca95b47569778a828d19178114f4db188b89b763c899ba0be274e97267d96", // MetaMask
    "4622a2b2d6af1c9844944291e5e7351a6aa24cd7b23099efac1b2fd875da31a0", // Trust Wallet
  ],
})

export {
  AppKitButton,
  AppKitProvider,
  useAccount,
  useAppKit,
  useProvider,
} from "@reown/appkit-react-native"

export { AppKit as AppKitModal } from "@reown/appkit-react-native"

export { ConnectionsController } from "@reown/appkit-core-react-native"
export { CoreHelperUtil } from "@reown/appkit-core-react-native"
export { StorageUtil } from "@reown/appkit-core-react-native"
export { WcController } from "@reown/appkit-core-react-native"
