import AsyncStorage from "@react-native-async-storage/async-storage"
import { EthersAdapter } from "@reown/appkit-ethers-react-native"
import { createAppKit, type AppKitNetwork, type Storage } from "@reown/appkit-react-native"
import * as Application from "expo-application"

/** The mobile app's Reown project. Its dashboard allows each variant's bundle id. */
const PROJECT_ID = "5c279a09a046c07de82ed3b5f1379704"

const ethereum: AppKitNetwork = {
  id: 1,
  name: "Ethereum",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://cloudflare-eth.com"] } },
  blockExplorers: { default: { name: "Etherscan", url: "https://etherscan.io" } },
  chainNamespace: "eip155",
  caipNetworkId: "eip155:1",
}

const sepolia: AppKitNetwork = {
  id: 11155111,
  name: "Sepolia",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.sepolia.org"] } },
  blockExplorers: { default: { name: "Etherscan", url: "https://sepolia.etherscan.io" } },
  chainNamespace: "eip155",
  caipNetworkId: "eip155:11155111",
  testnet: true,
}

const storage: Storage = {
  getKeys: async () => [...(await AsyncStorage.getAllKeys())],
  getEntries: async () =>
    (await AsyncStorage.multiGet(await AsyncStorage.getAllKeys())).map(([key, value]) => [
      key,
      value === null ? undefined : JSON.parse(value),
    ]),
  getItem: async (key) => {
    const value = await AsyncStorage.getItem(key)
    return value === null ? undefined : JSON.parse(value)
  },
  setItem: (key, value) => AsyncStorage.setItem(key, JSON.stringify(value)),
  removeItem: (key) => AsyncStorage.removeItem(key),
}

/** The one AppKit: the wallet picker, the WalletConnect session and the deep links to the wallet. */
export const appKit = createAppKit({
  projectId: PROJECT_ID,
  metadata: {
    name: "zk.money",
    description: "Private payments on Ethereum",
    url: "https://zk.money",
    icons: ["https://zk.money/favicon.png"],
    redirect: { native: `${Application.applicationId}://` },
  },
  adapters: [new EthersAdapter()],
  networks: [ethereum, sepolia],
  storage,
  // Only the user's own wallet funds a deposit.
  features: { socials: false, swaps: false, onramp: false },
})
