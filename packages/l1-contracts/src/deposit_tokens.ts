// Mirror of the mainnet tokens of `MainnetAddresses.sol` and the paths of `SwapOnDepositLib.sol`. Keep in lockstep.
import { EthAddress } from '@aztec-labs/foundation/eth-address';

export const MAINNET_CHAIN_ID = 1n;

export const MAINNET_DAI = EthAddress.fromString('0x6B175474E89094C44Da98b954EedeAC495271d0F');
export const MAINNET_USDC = EthAddress.fromString('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
export const MAINNET_USDT = EthAddress.fromString('0xdAC17F958D2ee523a2206206994597C13D831ec7');
export const MAINNET_WETH = EthAddress.fromString('0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2');
export const MAINNET_WBTC = EthAddress.fromString('0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599');
export const MAINNET_CBBTC = EthAddress.fromString('0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf');

/** The token that a sweep names for the SIPA's ETH balance. The SIPA wraps it into WETH. */
export const NATIVE_ETH = EthAddress.fromString('0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE');

/** The tokens that a mainnet SIPA accepts. */
export const MAINNET_DEPOSIT_TOKENS = [MAINNET_DAI, MAINNET_USDC, MAINNET_USDT, MAINNET_CBBTC, NATIVE_ETH];

/** The largest loss a 3pool swap accepts, in basis points. Mirrors `ThreePoolLib.sol`. */
export const THREE_POOL_SWAP_MAX_SLIPPAGE_BPS = 100n;

/**
 * Tokens a SIPA may be funded with. On mainnet, each accepted token whose sweep pays out in DAI or in the Portal
 * underlying. On other chains, only the Portal underlying.
 */
export function depositTokensFor(chainId: bigint, portalToken: EthAddress): EthAddress[] {
  if (chainId !== MAINNET_CHAIN_ID) {
    return [portalToken];
  }
  const paysOut = (sent: EthAddress) =>
    [MAINNET_DAI, portalToken].some(payoutToken => payoutToken.equals(depositPayoutTokenFor(chainId, sent)));
  return unique([portalToken, ...MAINNET_DEPOSIT_TOKENS.filter(paysOut)]);
}

/**
 * The token a sweep of `sentToken` pays its fee in. Every SIPA swaps: on mainnet it swaps USDC and USDT to DAI, cbBTC
 * to WBTC and ETH to WETH before it routes the funds. Every other sweep pays in the sent token.
 */
export function depositPayoutTokenFor(chainId: bigint, sentToken: EthAddress): EthAddress {
  const swap = chainId === MAINNET_CHAIN_ID ? MAINNET_SWAPS.find(({ sent }) => sent.equals(sentToken)) : undefined;
  return swap?.payout ?? sentToken;
}

/** The swap of each mainnet sweep. */
const MAINNET_SWAPS = [
  { sent: MAINNET_USDC, payout: MAINNET_DAI },
  { sent: MAINNET_USDT, payout: MAINNET_DAI },
  { sent: MAINNET_CBBTC, payout: MAINNET_WBTC },
  { sent: NATIVE_ETH, payout: MAINNET_WETH },
];

function unique(tokens: EthAddress[]): EthAddress[] {
  return tokens.filter((token, index) => tokens.findIndex(other => other.equals(token)) === index);
}
