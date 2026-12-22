import type { Address, Hex, PublicClient, WalletClient } from 'viem';

import { AccountMetadataControllerAbi, RegistrationControllerAbi } from './artifacts.js';
import { maybeWaitForReceipt } from '@oxide/l1-contracts/write_receipt.js';

export async function readRegistrationFee(publicClient: PublicClient, controller: Address): Promise<bigint> {
  return (await publicClient.readContract({
    address: controller,
    abi: RegistrationControllerAbi,
    functionName: 'REGISTRATION_FEE',
  })) as bigint;
}

export async function readIsRegistrationFactory(
  publicClient: PublicClient,
  controller: Address,
  sipaFactory: Address,
): Promise<boolean> {
  return (await publicClient.readContract({
    address: controller,
    abi: RegistrationControllerAbi,
    functionName: 'isRegistrationFactory',
    args: [sipaFactory],
  })) as boolean;
}

export async function readRegistrationMin(publicClient: PublicClient, controller: Address): Promise<bigint> {
  return (await publicClient.readContract({
    address: controller,
    abi: RegistrationControllerAbi,
    functionName: 'REGISTRATION_MIN',
  })) as bigint;
}

export async function readMetadataStateHash(
  publicClient: PublicClient,
  controller: Address,
  owner: Address,
): Promise<Hex> {
  return await publicClient.readContract({
    address: controller,
    abi: AccountMetadataControllerAbi,
    functionName: 'metadataStateHash',
    args: [owner],
  });
}

export async function setRegistrationFactory(
  walletClient: WalletClient,
  publicClient: PublicClient,
  controller: Address,
  sipaFactory: Address,
  allowed: boolean,
): Promise<void> {
  const hash = await walletClient.writeContract({
    address: controller,
    abi: RegistrationControllerAbi,
    functionName: 'setRegistrationFactory',
    args: [sipaFactory, allowed],
  } as any);
  await maybeWaitForReceipt(publicClient, hash, { waitForReceipt: true });
}
