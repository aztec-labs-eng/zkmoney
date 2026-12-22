import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAbiItem,
  parseAbi,
} from 'viem';

import { SwapEscrowFactoryAbi, SwapEscrowFactoryBytecode } from './artifacts.js';
import { deployContract } from './deploy/deploy_contract.js';
import { assertRecoveryCommitment, predictEscrowAddressLocally } from './escrow.js';

export { SwapEscrowAbi, SwapEscrowBytecode, SwapEscrowFactoryAbi, SwapEscrowFactoryBytecode } from './artifacts.js';
export { MockUniversalRouterAbi, MockUniversalRouterBytecode } from './artifacts.js';
export { MockCurve3PoolAbi, MockCurve3PoolBytecode } from './artifacts.js';
export { MockUniswapV2PairAbi, MockUniswapV2PairBytecode, MockWETH9Abi, MockWETH9Bytecode } from './artifacts.js';

export const LegacySwapEscrowEventsAbi = parseAbi([
  'event SwapEscrowExecuted(address indexed escrow, address tipRecipient)',
  'event SwapEscrowRecovered(address indexed token, address indexed target, uint256 amount)',
]);

export enum SwapRoute {
  USDC = 0,
  USDT = 1,
  ETH = 2,
  DAI = 3,
}

export const MAX_DAI_FOR_GAS = 50n * 10n ** 18n;

export interface SwapEscrowArgs {
  route: SwapRoute;
  recipient: Address;
  daiForGas: bigint;
  minEthForGas: bigint;
  recoveryCommitment: Hex;
  relayerTip: bigint;
  nonce: Hex;
}

export function assertSwapEscrowArgs(args: SwapEscrowArgs): void {
  assertRecoveryCommitment(args.recoveryCommitment);
}

export function encodeSwapEscrowArgs(args: SwapEscrowArgs): Hex {
  assertSwapEscrowArgs(args);
  return encodeAbiParameters(getAbiItem({ abi: SwapEscrowFactoryAbi, name: 'predictEscrowAddress' }).inputs, [args]);
}

export async function predictSwapEscrowAddress(
  publicClient: Pick<PublicClient, 'readContract'>,
  factory: Address,
  args: SwapEscrowArgs,
): Promise<Address> {
  return (await publicClient.readContract({
    address: factory,
    abi: SwapEscrowFactoryAbi,
    functionName: 'predictEscrowAddress',
    args: [args],
  } as any)) as Address;
}

export function predictSwapEscrowAddressLocally(factory: Address, args: SwapEscrowArgs): Address {
  return predictEscrowAddressLocally(factory, encodeSwapEscrowArgs(args));
}

export function encodeSwapEscrowDeploy(args: SwapEscrowArgs): Hex {
  assertSwapEscrowArgs(args);
  return encodeFunctionData({ abi: SwapEscrowFactoryAbi, functionName: 'deployAndExecute', args: [args] });
}

export interface LegacySwapEscrowArgs {
  route: SwapRoute;
  recipient: Address;
  recoveryCommitment: Hex;
  relayerTip: bigint;
  nonce: Hex;
}

export const LegacySwapEscrowFactoryAbi = parseAbi([
  'struct Args { uint8 route; address recipient; bytes32 recoveryCommitment; uint256 relayerTip; bytes32 nonce; }',
  'function deployAndExecute(Args _args) returns (address escrow)',
  'function deploy(Args _args) returns (address escrow)',
  'function predictEscrowAddress(Args _args) view returns (address)',
]);

export function encodeLegacySwapEscrowArgs(args: LegacySwapEscrowArgs): Hex {
  assertRecoveryCommitment(args.recoveryCommitment);
  return encodeAbiParameters(getAbiItem({ abi: LegacySwapEscrowFactoryAbi, name: 'predictEscrowAddress' }).inputs, [
    args,
  ]);
}

export function predictLegacySwapEscrowAddressLocally(factory: Address, args: LegacySwapEscrowArgs): Address {
  return predictEscrowAddressLocally(factory, encodeLegacySwapEscrowArgs(args));
}

export function encodeLegacySwapEscrowDeploy(args: LegacySwapEscrowArgs): Hex {
  assertRecoveryCommitment(args.recoveryCommitment);
  return encodeFunctionData({ abi: LegacySwapEscrowFactoryAbi, functionName: 'deployAndExecute', args: [args] });
}

export async function deploySwapEscrowFactory(
  walletClient: WalletClient,
  publicClient: PublicClient,
  tokens: {
    dai: Address;
    usdc: Address;
    usdt: Address;
    weth: Address;
    router: Address;
    threePool: Address;
    ethUsdFeed: Address;
    daiWethPair: Address;
  },
): Promise<Address> {
  return await deployContract(walletClient, publicClient, SwapEscrowFactoryAbi, SwapEscrowFactoryBytecode, [
    tokens.dai,
    tokens.usdc,
    tokens.usdt,
    tokens.weth,
    tokens.router,
    tokens.threePool,
    tokens.ethUsdFeed,
    tokens.daiWethPair,
  ]);
}
