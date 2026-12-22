import { EthAddress } from '@aztec-labs/foundation/eth-address';

import { type ContractFunctionParameters, erc20Abi, multicall3Abi } from 'viem';

import { MULTICALL3_ADDRESS } from './sipa_sweep_operation.js';

export const MAINNET_CHAIN_ID = 1n;

export const MAINNET_DAI = EthAddress.fromString('0x6B175474E89094C44Da98b954EedeAC495271d0F');
export const MAINNET_USDC = EthAddress.fromString('0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48');
export const MAINNET_USDT = EthAddress.fromString('0xdAC17F958D2ee523a2206206994597C13D831ec7');
export const MAINNET_WETH = EthAddress.fromString('0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2');
export const MAINNET_WBTC = EthAddress.fromString('0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599');
export const MAINNET_CBBTC = EthAddress.fromString('0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf');

export const NATIVE_ETH = EthAddress.fromString('0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE');

export function depositTokenBalanceRead(token: EthAddress, holder: EthAddress): ContractFunctionParameters {
  if (token.equals(NATIVE_ETH)) {
    return {
      address: MULTICALL3_ADDRESS,
      abi: multicall3Abi,
      functionName: 'getEthBalance',
      args: [holder.toString()],
    };
  }
  return { address: token.toString(), abi: erc20Abi, functionName: 'balanceOf', args: [holder.toString()] };
}

export const MAINNET_DEPOSIT_TOKENS = [MAINNET_DAI, MAINNET_USDC, MAINNET_USDT, MAINNET_CBBTC, NATIVE_ETH];

export const THREE_POOL_SWAP_MAX_SLIPPAGE_BPS = 100n;

export function depositTokensFor(chainId: bigint, portalToken: EthAddress): EthAddress[] {
  if (chainId !== MAINNET_CHAIN_ID) {
    return [portalToken];
  }
  const paysOut = (sent: EthAddress) =>
    [MAINNET_DAI, portalToken].some(payoutToken => payoutToken.equals(depositPayoutTokenFor(chainId, sent)));
  return unique([portalToken, ...MAINNET_DEPOSIT_TOKENS.filter(paysOut)]);
}

export function sweepTokensFor(chainId: bigint, payoutTokens: readonly EthAddress[]): EthAddress[] {
  const candidates = chainId === MAINNET_CHAIN_ID ? [...payoutTokens, ...MAINNET_DEPOSIT_TOKENS] : [...payoutTokens];
  const paysOut = (token: EthAddress) =>
    payoutTokens.some(payoutToken => payoutToken.equals(depositPayoutTokenFor(chainId, token)));
  return unique(candidates.filter(paysOut));
}

export function depositPayoutTokenFor(chainId: bigint, sentToken: EthAddress): EthAddress {
  return mainnetSwapOf(chainId, sentToken)?.payout ?? sentToken;
}

export function depositPayoutPerSentFor(chainId: bigint, sentToken: EthAddress): bigint {
  return mainnetSwapOf(chainId, sentToken)?.payoutPerSent ?? 1n;
}

const MAINNET_SWAPS = [
  { sent: MAINNET_USDC, payout: MAINNET_DAI, payoutPerSent: 10n ** 12n },
  { sent: MAINNET_USDT, payout: MAINNET_DAI, payoutPerSent: 10n ** 12n },
  { sent: MAINNET_CBBTC, payout: MAINNET_WBTC, payoutPerSent: 1n },
  { sent: NATIVE_ETH, payout: MAINNET_WETH, payoutPerSent: 1n },
];

function mainnetSwapOf(chainId: bigint, sentToken: EthAddress) {
  return chainId === MAINNET_CHAIN_ID ? MAINNET_SWAPS.find(swap => swap.sent.equals(sentToken)) : undefined;
}

function unique(tokens: EthAddress[]): EthAddress[] {
  return tokens.filter((token, index) => tokens.findIndex(other => other.equals(token)) === index);
}
