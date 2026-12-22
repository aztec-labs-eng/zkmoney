import {
  type Address,
  type Hex,
  type PublicClient,
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  getContractAddress,
  getCreate2Address,
  keccak256,
  pad,
  parseAbiItem,
  parseAbiParameters,
  size,
  toHex,
} from 'viem';

import { EscrowBaseAbi } from './artifacts.js';

const ESCROW_EXECUTED = parseAbiItem('event EscrowExecuted(address indexed escrow, address tipRecipient)');

export function assertRecoveryCommitment(recoveryCommitment: Hex): void {
  if (BigInt(recoveryCommitment) === 0n) {
    throw new Error('recoveryCommitment must be nonzero');
  }
}

export const MAX_ESCROW_ARGS_SIZE = 0xffff - 0x2d;

export function predictEscrowAddressLocally(factory: Address, encodedArgs: Hex): Address {
  if (size(encodedArgs) > MAX_ESCROW_ARGS_SIZE) {
    throw new Error(`escrow args of ${size(encodedArgs)} bytes are above the maximum of ${MAX_ESCROW_ARGS_SIZE}`);
  }
  const implementation = getContractAddress({ from: factory, nonce: 1n });
  const initCode = concatHex([
    '0x61',
    pad(toHex(size(encodedArgs) + 0x2d), { size: 2 }),
    '0x3d81600a3d39f3363d3d373d3d3d363d73',
    implementation,
    '0x5af43d82803e903d91602b57fd5bf3',
    encodedArgs,
  ]);
  return getCreate2Address({ from: factory, salt: pad('0x', { size: 32 }), bytecode: initCode });
}

export async function findEscrowExecutionTx(
  publicClient: PublicClient,
  factory: Address,
  escrow: Address,
  fromBlock: bigint,
  toBlock?: bigint,
): Promise<Hex | undefined> {
  const [log] = await publicClient.getLogs({
    address: factory,
    event: ESCROW_EXECUTED,
    args: { escrow },
    fromBlock,
    toBlock,
  });
  return log?.transactionHash;
}

interface EscrowRecoveryArgs {
  recoverySalt: Hex;
  account: Address;
  signature: Hex;
  target: Address;
  nonce: Hex;
  deadline: bigint;
}

export function escrowERC20RecoveryDigest(
  escrow: Address,
  chainId: bigint,
  target: Address,
  token: Address,
  nonce: Hex,
  deadline: bigint,
): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters('address, uint256, address, address, bytes32, uint256'), [
      escrow,
      chainId,
      target,
      token,
      nonce,
      deadline,
    ]),
  );
}

export function escrowETHRecoveryDigest(
  escrow: Address,
  chainId: bigint,
  target: Address,
  nonce: Hex,
  deadline: bigint,
): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters('address, uint256, address, bytes32, uint256'), [
      escrow,
      chainId,
      target,
      nonce,
      deadline,
    ]),
  );
}

export function encodeEscrowRecoverERC20(args: EscrowRecoveryArgs & { token: Address }): Hex {
  return encodeFunctionData({
    abi: EscrowBaseAbi,
    functionName: 'recoverERC20',
    args: [args.recoverySalt, args.account, args.signature, args.target, args.token, args.nonce, args.deadline],
  });
}

export function encodeEscrowRecoverETH(args: EscrowRecoveryArgs): Hex {
  return encodeFunctionData({
    abi: EscrowBaseAbi,
    functionName: 'recoverETH',
    args: [args.recoverySalt, args.account, args.signature, args.target, args.nonce, args.deadline],
  });
}
