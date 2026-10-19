import type { Address } from "viem"

/**
 * Source chains the wheel offers. Ethereum is the destination for every route and also sits in
 * the wheel as the "already on L1" case (a direct deposit, no bridge).
 *
 * `cctpDomain` is Circle's CCTP V2 domain for the chain (Ethereum = 0). USDC addresses are the
 * Circle-issued native token per developers.circle.com/stablecoins/usdc-contract-addresses. Only
 * Ethereum carries USDT and DAI: off Ethereum the page bridges USDC alone, since CCTP moves USDC
 * only and zk.money swaps USDC to DAI on entry anyway.
 */
export interface SourceChain {
  id: number
  key: string
  name: string
  /** Short label for the wheel. */
  short: string
  cctpDomain?: number
  rpc: string
  explorer: string
  nativeSymbol: string
  usdc: Address
  usdt?: Address
  dai?: Address
  /** Brand mark, served from public/chains. */
  logo: string
}

export const ETHEREUM_CHAIN_ID = 1
export const ETHEREUM_CCTP_DOMAIN = 0

const CHAINS: readonly Omit<SourceChain, "logo">[] = [
  {
    id: 1,
    key: "ethereum",
    name: "Ethereum",
    short: "Ethereum",
    cctpDomain: 0,
    rpc: import.meta.env?.VITE_ETH_RPC || "https://ethereum-rpc.publicnode.com",
    explorer: "https://etherscan.io",
    nativeSymbol: "ETH",
    usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    usdt: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
    dai: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  },
  {
    id: 8453,
    key: "base",
    name: "Base",
    short: "Base",
    cctpDomain: 6,
    rpc: "https://mainnet.base.org",
    explorer: "https://basescan.org",
    nativeSymbol: "ETH",
    usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  },
  {
    id: 42161,
    key: "arbitrum",
    name: "Arbitrum One",
    short: "Arbitrum",
    cctpDomain: 3,
    rpc: "https://arb1.arbitrum.io/rpc",
    explorer: "https://arbiscan.io",
    nativeSymbol: "ETH",
    usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
  },
  {
    id: 10,
    key: "optimism",
    name: "OP Mainnet",
    short: "OP",
    cctpDomain: 2,
    rpc: "https://mainnet.optimism.io",
    explorer: "https://optimistic.etherscan.io",
    nativeSymbol: "ETH",
    usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
  },
  {
    id: 137,
    key: "polygon",
    name: "Polygon PoS",
    short: "Polygon",
    cctpDomain: 7,
    rpc: "https://polygon-rpc.com",
    explorer: "https://polygonscan.com",
    nativeSymbol: "POL",
    usdc: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
  },
  {
    id: 43114,
    key: "avalanche",
    name: "Avalanche C-Chain",
    short: "Avalanche",
    cctpDomain: 1,
    rpc: "https://api.avax.network/ext/bc/C/rpc",
    explorer: "https://snowtrace.io",
    nativeSymbol: "AVAX",
    usdc: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E",
  },
  {
    id: 130,
    key: "unichain",
    name: "Unichain",
    short: "Unichain",
    cctpDomain: 10,
    rpc: "https://mainnet.unichain.org",
    explorer: "https://uniscan.xyz",
    nativeSymbol: "ETH",
    usdc: "0x078D782b760474a361dDA0AF3839290b0EF57AD6",
  },
  {
    id: 59144,
    key: "linea",
    name: "Linea",
    short: "Linea",
    cctpDomain: 11,
    rpc: "https://rpc.linea.build",
    explorer: "https://lineascan.build",
    nativeSymbol: "ETH",
    usdc: "0x176211869cA2b568f2A7D4EE941E073a821EE1ff",
  },
  {
    id: 146,
    key: "sonic",
    name: "Sonic",
    short: "Sonic",
    cctpDomain: 13,
    rpc: "https://rpc.soniclabs.com",
    explorer: "https://sonicscan.org",
    nativeSymbol: "S",
    usdc: "0x29219dd400f2Bf60E5a23d13Be72B486D4038894",
  },
  {
    id: 480,
    key: "worldchain",
    name: "World Chain",
    short: "World",
    cctpDomain: 14,
    rpc: "https://worldchain-mainnet.g.alchemy.com/public",
    explorer: "https://worldscan.org",
    nativeSymbol: "ETH",
    usdc: "0x79A02482A880bCE3F13e09Da970dC34db4CD24d1",
  },
  {
    id: 1329,
    key: "sei",
    name: "Sei",
    short: "Sei",
    cctpDomain: 16,
    rpc: "https://evm-rpc.sei-apis.com",
    explorer: "https://seitrace.com",
    nativeSymbol: "SEI",
    usdc: "0xe15fC38F6D8c56aF07bbCBe3BAf5708A2Bf42392",
  },
  {
    id: 999,
    key: "hyperevm",
    name: "HyperEVM",
    short: "HyperEVM",
    cctpDomain: 19,
    rpc: "https://rpc.hyperliquid.xyz/evm",
    explorer: "https://hyperevmscan.io",
    nativeSymbol: "HYPE",
    usdc: "0xb88339CB7199b77E23DB6E890353E22632Ba630f",
  },
  {
    id: 143,
    key: "monad",
    name: "Monad",
    short: "Monad",
    cctpDomain: 15,
    rpc: "https://rpc.monad.xyz",
    explorer: "https://monadexplorer.com",
    nativeSymbol: "MON",
    usdc: "0x754704Bc059F8C67012fEd69BC8A327a5aafb603",
  },
  {
    id: 57073,
    key: "ink",
    name: "Ink",
    short: "Ink",
    cctpDomain: 21,
    rpc: "https://rpc-gel.inkonchain.com",
    explorer: "https://explorer.inkonchain.com",
    nativeSymbol: "ETH",
    usdc: "0x2D270e6886d130D724215A266106e6832161EAEd",
  },
]

export const SOURCE_CHAINS: readonly SourceChain[] = CHAINS.map((c) => ({
  ...c,
  logo: `/chains/${c.key}.svg`,
}))

export function chainById(id: number): SourceChain | undefined {
  return SOURCE_CHAINS.find((c) => c.id === id)
}

export const ETHEREUM = SOURCE_CHAINS[0]
