import {
  type Address,
  type Hex,
  type PublicClient,
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  getContractAddress,
  numberToHex,
  zeroHash,
} from 'viem';

import { DepositSIPAFactoryAbi, ISIPAFactoryAbi, SIPAAbi } from './artifacts.js';

const SIPA_FACTORY_ABI = [...ISIPAFactoryAbi, ...DepositSIPAFactoryAbi.filter(item => item.type === 'error')];

export interface SipaCloneArgs {
  intentHash: Hex;
  recoveryCommitment: Hex;
  resweepable: boolean;
}

export interface SipaDeployArgs extends SipaCloneArgs {
  implementation: Address;
}

export function encodeDeploySIPA(args: SipaCloneArgs): Hex {
  return encodeFunctionData({
    abi: ISIPAFactoryAbi,
    functionName: 'deploySIPA',
    args: [args.intentHash, args.recoveryCommitment, args.resweepable],
  });
}

export async function readSIPAImplementation(publicClient: PublicClient, sipaFactory: Address): Promise<Address> {
  return (await publicClient.readContract({
    address: sipaFactory,
    abi: ISIPAFactoryAbi,
    functionName: 'IMPLEMENTATION',
  } as any)) as Address;
}

export async function readSIPAFactoryOf(publicClient: PublicClient, sipa: Address): Promise<Address> {
  return (await publicClient.readContract({
    address: sipa,
    abi: SIPAAbi,
    functionName: 'SIPA_FACTORY',
  } as any)) as Address;
}

export async function readSIPAFactoryTable(publicClient: PublicClient, sipaFactory: Address): Promise<Address> {
  return (await publicClient.readContract({
    address: sipaFactory,
    abi: ISIPAFactoryAbi,
    functionName: 'FORWARDING_TABLE',
  } as any)) as Address;
}

export async function readIsSIPA(publicClient: PublicClient, sipaFactory: Address, sipa: Address): Promise<boolean> {
  return (await publicClient.readContract({
    address: sipaFactory,
    abi: ISIPAFactoryAbi,
    functionName: 'isSIPA',
    args: [sipa],
  } as any)) as boolean;
}

export async function predictSIPA(
  publicClient: PublicClient,
  sipaFactory: Address,
  args: SipaCloneArgs,
): Promise<Address> {
  return (await publicClient.readContract({
    address: sipaFactory,
    abi: SIPA_FACTORY_ABI,
    functionName: 'predictSIPA',
    args: [args.intentHash, args.recoveryCommitment, args.resweepable],
  } as any)) as Address;
}

const SIPA_ARGS = [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bool' }] as const;

export function computeSIPAAddress(sipaFactory: Address, args: SipaDeployArgs): Address {
  const encoded = encodeAbiParameters(SIPA_ARGS, [args.intentHash, args.recoveryCommitment, args.resweepable]);
  const argsLength = (encoded.length - 2) / 2;
  const bytecode = concatHex([
    '0x61',
    numberToHex(argsLength + 0x2d, { size: 2 }),
    '0x3d81600a3d39f3363d3d373d3d3d363d73',
    args.implementation,
    '0x5af43d82803e903d91602b57fd5bf3',
    encoded,
  ]);
  return getContractAddress({ opcode: 'CREATE2', from: sipaFactory, salt: zeroHash, bytecode });
}
