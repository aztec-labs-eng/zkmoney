import { getDefaultConfig } from "@rainbow-me/rainbowkit"
import { defineChain } from "viem"
import { sepolia } from "wagmi/chains"

const anvil = defineChain({
  id: 31337,
  name: "Anvil",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: { http: ["http://localhost:8545"] },
  },
})

export const config = getDefaultConfig({
  appName: "Obsidion Paylink",
  projectId: import.meta.env.VITE_WALLETCONNECT_PROJECT_ID ?? "PLACEHOLDER",
  chains: [anvil, sepolia],
})
