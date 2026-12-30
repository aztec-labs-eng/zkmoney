// Address prediction and recovery encoding for `RecoveryEscrow` and its factory.
import {
  type Address,
  type Hex,
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  getContractAddress,
  getCreate2Address,
  keccak256,
  parseAbiParameters,
} from 'viem';

import { RecoveryEscrowFactoryAbi } from './artifacts.js';

/** The escrow that only the account opening `recoveryCommitment` can recover from, computed without RPC. */
export function predictRecoveryEscrow(factory: Address, recoveryCommitment: Hex): Address {
  // the implementation is the factory's first self-deploy (nonce 1)
  const implementation = getContractAddress({ from: factory, nonce: 1n });
  const bytecode = concatHex([
    '0x3d602d80600a3d3981f3363d3d373d3d3d363d73',
    implementation,
    '0x5af43d82803e903d91602b57fd5bf3',
  ]);
  return getCreate2Address({ from: factory, salt: recoveryCommitment, bytecode });
}

export interface EscrowRefundRecovery {
  recoverySalt: Hex;
  account: Address;
  /** Over the digest: `personal_sign` by an EOA, or ERC-1271 by an account with code. */
  signature: Hex;
  target: Address;
  /** `NATIVE_ETH` for ETH. */
  token: Address;
  /** Unix seconds. */
  deadline: bigint;
}

/** As `RecoveryEscrowFactory.recover` computes it. */
export function recoveryEscrowDigest(p: {
  escrow: Address;
  chainId: bigint;
  target: Address;
  token: Address;
  deadline: bigint;
}): Hex {
  return keccak256(
    encodeAbiParameters(parseAbiParameters('address, uint256, address, address, uint256'), [
      p.escrow,
      p.chainId,
      p.target,
      p.token,
      p.deadline,
    ]),
  );
}

/** Anyone can send it to the factory. */
export function encodeRecoveryEscrowRecover(r: EscrowRefundRecovery): Hex {
  return encodeFunctionData({
    abi: RecoveryEscrowFactoryAbi,
    functionName: 'recover',
    args: [r.recoverySalt, r.account, r.signature, r.target, r.token, r.deadline],
  });
}
