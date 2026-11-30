import { toBufferBE } from '@aztec-labs/foundation/bigint-buffer';
import type { Fr } from '@aztec-labs/foundation/curves/bn254';
import type { EthAddress } from '@aztec-labs/foundation/eth-address';

import { computeCloneAddress } from './sipa_address.js';

/** The address of an intent-factory SIPA; see `intent_sipa.ts`. */
export function computeIntentSIPAAddress(inputs: {
  sipaFactory: EthAddress;
  implementation: EthAddress;
  intentHash: Buffer;
  recoveryCommitment: Fr;
  rollupVersion: bigint;
  resweepable: boolean;
  forwardingTable: EthAddress;
}): EthAddress {
  if (inputs.recoveryCommitment.toBigInt() >= 1n << 248n) {
    throw new Error('SIPA recovery commitment must fit in 248 bits.');
  }
  if (inputs.intentHash.length !== 32 || inputs.rollupVersion < 0n || inputs.rollupVersion >= 2n ** 256n) {
    throw new Error('SIPA identity requires a 32-byte intent hash and a uint256 rollup version.');
  }
  const args = Buffer.concat([
    inputs.intentHash,
    inputs.recoveryCommitment.toBuffer(),
    toBufferBE(inputs.rollupVersion, 32),
    toBufferBE(inputs.resweepable ? 1n : 0n, 32),
    inputs.forwardingTable.toBuffer32(),
  ]);
  return computeCloneAddress(inputs.sipaFactory, inputs.implementation, args);
}
