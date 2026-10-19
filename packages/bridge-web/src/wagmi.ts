import { http, createConfig } from "wagmi"
import { injected, walletConnect } from "wagmi/connectors"
import { type Chain, defineChain } from "viem"
import { SOURCE_CHAINS, type SourceChain } from "./config/chains"

function toChain(c: SourceChain): Chain {
  return defineChain({
    id: c.id,
    name: c.name,
    nativeCurrency: { name: c.nativeSymbol, symbol: c.nativeSymbol, decimals: 18 },
    rpcUrls: { default: { http: [c.rpc] } },
    blockExplorers: { default: { name: "Explorer", url: c.explorer } },
  })
}

const chains = SOURCE_CHAINS.map(toChain) as unknown as readonly [Chain, ...Chain[]]

const wcProjectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID as string | undefined

export const wagmiConfig = createConfig({
  chains,
  connectors: [
    injected(),
    ...(wcProjectId
      ? [walletConnect({ projectId: wcProjectId, metadata: { name: "Bridge to zk.money", description: "Bridge USDC, USDT or DAI into zk.money", url: "https://bridge.zk.money", icons: [] } })]
      : []),
  ],
  transports: Object.fromEntries(SOURCE_CHAINS.map((c) => [c.id, http(c.rpc)])),
})
