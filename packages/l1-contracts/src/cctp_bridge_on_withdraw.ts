import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAbiItem,
} from 'viem';

import { CCTPBridgeEscrowFactoryAbi, CCTPBridgeEscrowFactoryBytecode } from './artifacts.js';
import { deployContract } from './deploy/deploy_contract.js';
import { assertRecoveryCommitment, predictEscrowAddressLocally } from './escrow.js';

export {
  CCTPBridgeEscrowAbi,
  CCTPBridgeEscrowBytecode,
  CCTPBridgeEscrowFactoryAbi,
  CCTPBridgeEscrowFactoryBytecode,
} from './artifacts.js';
export { MockTokenMessengerV2Abi, MockTokenMessengerV2Bytecode } from './artifacts.js';

export enum CctpBridgeRoute {
  Direct = 0,
  HyperCoreSpot = 1,
}

export const CCTP_HYPEREVM_DOMAIN = 19;

export enum CctpFinality {
  Fast = 1000,
  Standard = 2000,
}

export interface CctpBridgeEscrowArgs {
  route: CctpBridgeRoute;
  destinationDomain: number;
  recipient: Address;
  minFinalityThreshold: number;
  maxFee: bigint;
  recoveryCommitment: Hex;
  relayerTip: bigint;
  nonce: Hex;
}

export function encodeCctpBridgeEscrowArgs(args: CctpBridgeEscrowArgs): Hex {
  assertCctpBridgeEscrowArgs(args);
  return encodeAbiParameters(getAbiItem({ abi: CCTPBridgeEscrowFactoryAbi, name: 'predictEscrowAddress' }).inputs, [
    args,
  ]);
}

export async function predictCctpBridgeEscrowAddress(
  publicClient: PublicClient,
  factory: Address,
  args: CctpBridgeEscrowArgs,
): Promise<Address> {
  return (await publicClient.readContract({
    address: factory,
    abi: CCTPBridgeEscrowFactoryAbi,
    functionName: 'predictEscrowAddress',
    args: [args],
  } as any)) as Address;
}

export function predictCctpBridgeEscrowAddressLocally(factory: Address, args: CctpBridgeEscrowArgs): Address {
  return predictEscrowAddressLocally(factory, encodeCctpBridgeEscrowArgs(args));
}

export function encodeCctpBridgeEscrowDeploy(args: CctpBridgeEscrowArgs): Hex {
  assertCctpBridgeEscrowArgs(args);
  return encodeFunctionData({ abi: CCTPBridgeEscrowFactoryAbi, functionName: 'deployAndExecute', args: [args] });
}

export async function deployCctpBridgeEscrowFactory(
  walletClient: WalletClient,
  publicClient: PublicClient,
  contracts: {
    dai: Address;
    usdc: Address;
    threePool: Address;
    tokenMessenger: Address;
    hyperEvmCctpForwarder: Address;
  },
): Promise<Address> {
  return await deployContract(walletClient, publicClient, CCTPBridgeEscrowFactoryAbi, CCTPBridgeEscrowFactoryBytecode, [
    contracts.dai,
    contracts.usdc,
    contracts.threePool,
    contracts.tokenMessenger,
    contracts.hyperEvmCctpForwarder,
  ]);
}

function assertCctpBridgeEscrowArgs(args: CctpBridgeEscrowArgs): void {
  assertRecoveryCommitment(args.recoveryCommitment);
  if (BigInt(args.recipient) === 0n) {
    throw new Error('CctpBridgeEscrowArgs: recipient must be nonzero');
  }
  if (args.route === CctpBridgeRoute.HyperCoreSpot && args.destinationDomain !== CCTP_HYPEREVM_DOMAIN) {
    throw new Error(`CctpBridgeEscrowArgs: HyperCoreSpot must burn to domain ${CCTP_HYPEREVM_DOMAIN}`);
  }
  if (args.route !== CctpBridgeRoute.Direct && args.route !== CctpBridgeRoute.HyperCoreSpot) {
    throw new Error(`CctpBridgeEscrowArgs: unknown route ${args.route}`);
  }
}
