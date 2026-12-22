import {
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAbiItem,
} from 'viem';

import { AcrossBridgeEscrowFactoryAbi, AcrossBridgeEscrowFactoryBytecode } from './artifacts.js';
import { deployContract } from './deploy/deploy_contract.js';
import { assertRecoveryCommitment, predictEscrowAddressLocally } from './escrow.js';

export {
  AcrossBridgeEscrowAbi,
  AcrossBridgeEscrowBytecode,
  AcrossBridgeEscrowFactoryAbi,
  AcrossBridgeEscrowFactoryBytecode,
} from './artifacts.js';
export { MockAcrossSpokePoolAbi, MockAcrossSpokePoolBytecode } from './artifacts.js';

export const ACROSS_INPUT_TOKEN_DECIMALS = 6;

export interface AcrossBridgeEscrowArgs {
  acrossInputToken: Address;
  destinationChainId: bigint;
  recipient: Address;
  acrossOutputToken: Address;
  acrossOutputTokenDecimals: number;
  acrossFee: bigint;
  recoveryCommitment: Hex;
  relayerTip: bigint;
  nonce: Hex;
}

export function encodeAcrossBridgeEscrowArgs(args: AcrossBridgeEscrowArgs): Hex {
  assertAcrossBridgeEscrowArgs(args);
  return encodeAbiParameters(getAbiItem({ abi: AcrossBridgeEscrowFactoryAbi, name: 'predictEscrowAddress' }).inputs, [
    args,
  ]);
}

export async function predictAcrossBridgeEscrowAddress(
  publicClient: PublicClient,
  factory: Address,
  args: AcrossBridgeEscrowArgs,
): Promise<Address> {
  return (await publicClient.readContract({
    address: factory,
    abi: AcrossBridgeEscrowFactoryAbi,
    functionName: 'predictEscrowAddress',
    args: [args],
  } as any)) as Address;
}

export function predictAcrossBridgeEscrowAddressLocally(factory: Address, args: AcrossBridgeEscrowArgs): Address {
  return predictEscrowAddressLocally(factory, encodeAcrossBridgeEscrowArgs(args));
}

export function encodeAcrossBridgeEscrowDeploy(args: AcrossBridgeEscrowArgs): Hex {
  assertAcrossBridgeEscrowArgs(args);
  return encodeFunctionData({ abi: AcrossBridgeEscrowFactoryAbi, functionName: 'deployAndExecute', args: [args] });
}

export function assertAcrossOutputTokenDecimals(acrossOutputTokenDecimals: number): void {
  if (acrossOutputTokenDecimals < ACROSS_INPUT_TOKEN_DECIMALS) {
    throw new Error(
      `acrossOutputTokenDecimals (${acrossOutputTokenDecimals}) must be at least ${ACROSS_INPUT_TOKEN_DECIMALS}`,
    );
  }
}

export async function deployAcrossBridgeEscrowFactory(
  walletClient: WalletClient,
  publicClient: PublicClient,
  contracts: { dai: Address; usdc: Address; usdt: Address; threePool: Address; spokePool: Address },
): Promise<Address> {
  return await deployContract(
    walletClient,
    publicClient,
    AcrossBridgeEscrowFactoryAbi,
    AcrossBridgeEscrowFactoryBytecode,
    [contracts.dai, contracts.usdc, contracts.usdt, contracts.threePool, contracts.spokePool],
  );
}

function assertAcrossBridgeEscrowArgs(args: AcrossBridgeEscrowArgs): void {
  assertRecoveryCommitment(args.recoveryCommitment);
  if (BigInt(args.recipient) === 0n) {
    throw new Error('AcrossBridgeEscrowArgs: recipient must be nonzero');
  }
  assertAcrossOutputTokenDecimals(args.acrossOutputTokenDecimals);
}
