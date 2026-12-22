import { type Address, type Hex, type PublicClient, type WalletClient, concatHex, pad, toHex } from 'viem';

import { EntryPointAbi, OxidePaymasterAbi } from './artifacts.js';
import type { PackedUserOperation } from './entrypoint.js';

export function packPaymasterAndData(
  paymaster: Address,
  verificationGasLimit: bigint,
  postOpGasLimit: bigint,
  data: Hex = '0x',
): Hex {
  return concatHex([
    paymaster,
    pad(toHex(verificationGasLimit), { size: 16 }),
    pad(toHex(postOpGasLimit), { size: 16 }),
    data,
  ]);
}

export function encodeOxidePaymasterData(validUntil: bigint, validAfter: bigint, signature: Hex = '0x'): Hex {
  return concatHex([pad(toHex(validUntil), { size: 6 }), pad(toHex(validAfter), { size: 6 }), signature]);
}

export async function getPaymasterHash(
  publicClient: PublicClient,
  paymaster: Address,
  userOp: PackedUserOperation,
  validUntil: bigint,
  validAfter: bigint,
): Promise<Hex> {
  return (await publicClient.readContract({
    address: paymaster,
    abi: OxidePaymasterAbi,
    functionName: 'getHash',
    args: [userOp, Number(validUntil), Number(validAfter)],
  } as any)) as Hex;
}

export async function fundPaymaster(
  walletClient: WalletClient,
  publicClient: PublicClient,
  paymaster: Address,
  value: bigint,
): Promise<void> {
  const hash = await walletClient.writeContract({
    address: paymaster,
    abi: OxidePaymasterAbi,
    functionName: 'deposit',
    value,
  } as any);
  await publicClient.waitForTransactionReceipt({ hash });
}

export async function getPaymasterDeposit(
  publicClient: PublicClient,
  entryPoint: Address,
  paymaster: Address,
): Promise<bigint> {
  return (await publicClient.readContract({
    address: entryPoint,
    abi: EntryPointAbi,
    functionName: 'balanceOf',
    args: [paymaster],
  } as any)) as bigint;
}
