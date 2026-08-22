import { erc20Abi, formatUnits, type Address } from "viem"
import { Network, readDepositFee } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import daiIcon from "../../assets/deposit/dai.svg"
import usdcIcon from "../../assets/deposit/USDCToken.svg"
import usdtIcon from "../../assets/deposit/USDTToken.svg"
import testIcon from "../../assets/deposit/ethereum.webp"

export interface DepositTokenOption {
  /** Unset = the manifest token (`l1Addresses.<network>.token` in the oxide tuple). */
  address?: Address
  symbol: string
  decimals: number
  icon: string
}

/**
 * Picker entries per network. The first entry is always the manifest token the pool settles in: DAI
 * on mainnet, the registry's deployed test ERC-20 elsewhere. USDC/USDT are swapped to DAI via the
 * Curve 3pool in `Pool.sol` on `chainid == 1` only — on Sepolia the stables are the standard
 * faucet deployments (Circle USDC, Aave v3 DAI/USDT) and strand until `recoverERC20`.
 */
export function depositTokensFor(network: Network): DepositTokenOption[] {
  switch (network) {
    case Network.MAINNET:
      return [
        { symbol: "DAI", decimals: 18, icon: daiIcon },
        {
          address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
          symbol: "USDC",
          decimals: 6,
          icon: usdcIcon,
        },
        {
          address: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
          symbol: "USDT",
          decimals: 6,
          icon: usdtIcon,
        },
      ]
    case Network.TESTNET:
      return [
        { symbol: "TEST", decimals: 18, icon: testIcon },
        {
          address: "0xFF34B3d4Aee8ddCd6F9AFFFB6Fe49bD371b8a357",
          symbol: "DAI",
          decimals: 18,
          icon: daiIcon,
        },
        {
          address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
          symbol: "USDC",
          decimals: 6,
          icon: usdcIcon,
        },
        {
          address: "0xaA8E23Fb1079EA71e0a56F48a2aA51851D8433D0",
          symbol: "USDT",
          decimals: 6,
          icon: usdtIcon,
        },
      ]
    default:
      return [{ symbol: "TEST", decimals: 18, icon: testIcon }]
  }
}

/** Protocol deposit fee (display units) and the manifest token address. */
export async function loadDepositDisplayFacts(): Promise<{ fee: string; token: Address }> {
  const config = getConfig()
  const publicClient = l1PublicClient(config)
  const tuple = await getOxideTuple(config)
  const token = requireTupleField(tuple, "token") as Address
  const [decimals, fee] = await Promise.all([
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    readDepositFee(publicClient, requireTupleField(tuple, "depositFeeStore") as Address, token),
  ])
  return { fee: formatUnits(fee, decimals), token }
}
