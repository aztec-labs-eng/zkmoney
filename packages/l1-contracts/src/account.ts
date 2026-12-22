import {
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type PublicClient,
  type WalletClient,
  concatHex,
  domainSeparator,
  encodeAbiParameters,
  encodeFunctionData,
  getContractAddress,
  getCreate2Address,
  keccak256,
  pad,
  parseAbiParameters,
  size,
  toBytes,
  toHex,
} from 'viem';

import { OxideAccountAbi, OxideAccountFactoryAbi } from './artifacts.js';
import { type ContractWriteResult, type WriteOptions, maybeWaitForReceipt } from '@oxide/l1-contracts/write_receipt.js';


export type R1PublicKeyArg = { qx: Hex; qy: Hex };
export type AuthKeyEntry = { key: R1PublicKeyArg; metadata: Hex };

export type WebAuthnAuthArg = {
  r: Hex;
  s: Hex;
  challengeIndex: bigint;
  typeIndex: bigint;
  authenticatorData: Hex;
  clientDataJSON: string;
};

export type Call = { target: Address; value: bigint; data: Hex };

const EXECUTE_BATCH_MODE = pad('0x01', { size: 32, dir: 'right' });


export async function predictAccountAddress(
  publicClient: PublicClient,
  factory: Address,
  bootstrap: Address,
): Promise<Address> {
  return (await publicClient.readContract({
    address: factory,
    abi: OxideAccountFactoryAbi,
    functionName: 'predictAccountAddress',
    args: [bootstrap],
  } as any)) as Address;
}

export function predictAccountAddressLocally(factory: Address, bootstrap: Address): Address {
  const implementation = getContractAddress({ from: factory, nonce: 1n });
  const args = encodeAbiParameters([{ type: 'address' }], [bootstrap]);
  const initCode = concatHex([
    '0x61',
    pad(toHex(size(args) + 0x2d), { size: 2 }),
    '0x3d81600a3d39f3363d3d373d3d3d363d73',
    implementation,
    '0x5af43d82803e903d91602b57fd5bf3',
    args,
  ]);
  return getCreate2Address({ from: factory, salt: pad('0x', { size: 32 }), bytecode: initCode });
}

export function encodeAccountInitCode(factory: Address, bootstrap: Address): Hex {
  return concatHex([
    factory,
    encodeFunctionData({ abi: OxideAccountFactoryAbi, functionName: 'deploy', args: [bootstrap] }),
  ]);
}

export async function deployAccount(
  walletClient: WalletClient,
  publicClient: PublicClient,
  factory: Address,
  bootstrap: Address,
  options: WriteOptions = {},
): Promise<{ account: Address } & ContractWriteResult> {
  const account = predictAccountAddressLocally(factory, bootstrap);
  const txHash = (await walletClient.writeContract({
    address: factory,
    abi: OxideAccountFactoryAbi,
    functionName: 'deploy',
    args: [bootstrap],
  } as any)) as Hex;
  return { account, ...(await maybeWaitForReceipt(publicClient, txHash, options)) };
}


export async function getBootstrapOwner(publicClient: PublicClient, account: Address): Promise<Address> {
  return (await publicClient.readContract({
    address: account,
    abi: OxideAccountAbi,
    functionName: 'bootstrapOwner',
  } as any)) as Address;
}

export async function getAuthKeys(publicClient: PublicClient, account: Address): Promise<AuthKeyEntry[]> {
  return (await publicClient.readContract({
    address: account,
    abi: OxideAccountAbi,
    functionName: 'getAuthKeys',
  } as any)) as AuthKeyEntry[];
}

export async function getAccountData(publicClient: PublicClient, account: Address, key: Hex): Promise<Hex> {
  return (await publicClient.readContract({
    address: account,
    abi: OxideAccountAbi,
    functionName: 'getData',
    args: [key],
  } as any)) as Hex;
}


const PERSONAL_SIGN_TYPEHASH = keccak256(toBytes('PersonalSign(bytes prefixed)'));

export function accountPersonalSignHash(account: Address, chainId: number, hash: Hex): Hex {
  const separator = domainSeparator({
    domain: { name: 'OxideAccount', version: '1', chainId, verifyingContract: account },
  });
  const structHash = keccak256(
    encodeAbiParameters(parseAbiParameters('bytes32, bytes32'), [PERSONAL_SIGN_TYPEHASH, hash]),
  );
  return keccak256(concatHex(['0x1901', separator, structHash]));
}


export function encodeR1UserOpSignature(keyIndex: bigint, auth: WebAuthnAuthArg): Hex {
  const encodedAuth = encodeAbiParameters(
    parseAbiParameters(
      'bytes32 r,bytes32 s,uint256 challengeIndex,uint256 typeIndex,bytes authenticatorData,string clientDataJSON',
    ),
    [auth.r, auth.s, auth.challengeIndex, auth.typeIndex, auth.authenticatorData, auth.clientDataJSON],
  );
  return concatHex([pad(toHex(keyIndex), { size: 32 }), encodedAuth]);
}

export function signK1UserOpHash(bootstrap: PrivateKeyAccount, userOpHash: Hex): Promise<Hex> {
  return bootstrap.sign({ hash: userOpHash });
}

export const DUMMY_K1_SIGNATURE: Hex =
  '0xfffffffffffffffffffffffffffffff0000000000000000000000000000000007aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1c';

export function dummyR1Signature(keyIndex: bigint): Hex {
  return encodeR1UserOpSignature(keyIndex, {
    r: `0x${'7a'.repeat(32)}`,
    s: `0x${'7a'.repeat(32)}`,
    challengeIndex: 23n,
    typeIndex: 1n,
    authenticatorData: concatHex([keccak256(toBytes('rpIdHash')), '0x05', '0x00000000']),
    clientDataJSON: `{"type":"webauthn.get","challenge":"${'A'.repeat(43)}"}`,
  });
}

export function encodeExecuteBatch(calls: Call[]): Hex {
  const executionData = encodeAbiParameters(parseAbiParameters('(address target,uint256 value,bytes data)[]'), [calls]);
  return encodeFunctionData({
    abi: OxideAccountAbi,
    functionName: 'execute',
    args: [EXECUTE_BATCH_MODE, executionData],
  });
}

export function encodeAddAuthKey(key: R1PublicKeyArg, metadata: Hex): Hex {
  return encodeFunctionData({ abi: OxideAccountAbi, functionName: 'addAuthKey', args: [key, metadata] });
}

export function encodeRemoveAuthKey(index: bigint, expectedKey: R1PublicKeyArg): Hex {
  return encodeFunctionData({ abi: OxideAccountAbi, functionName: 'removeAuthKey', args: [index, expectedKey] });
}

export function encodeSetData(key: Hex, value: Hex): Hex {
  return encodeFunctionData({ abi: OxideAccountAbi, functionName: 'setData', args: [key, value] });
}
