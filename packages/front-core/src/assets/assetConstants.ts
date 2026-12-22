import { DEFAULT_DECIMALS, tokenDecimalsForNetwork, type Network } from "@obsidion/sdk"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import daiLogo from "./dai.png"
import unknownLogo from "./unknown.png"

export const resolveAssetConstants = (network: Network) => ({
  DAI: {
    name: WALLET_TOKEN_SYMBOL,
    symbol: WALLET_TOKEN_SYMBOL,
    color: "green",
    logo: daiLogo,
    price: 1.0,
    change: 0,
    changeAmount: 0,
    decimals: tokenDecimalsForNetwork(network),
  },
  ANY: {
    name: "Unknown",
    symbol: "??",
    color: "gray",
    logo: unknownLogo,
    price: 1.0,
    change: 0,
    changeAmount: 0,
    decimals: DEFAULT_DECIMALS,
  },
})

export type AssetConstants = ReturnType<typeof resolveAssetConstants>
