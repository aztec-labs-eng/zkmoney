import type { Fr } from '@aztec-labs/foundation/curves/bn254';
import type { EthAddress } from '@aztec-labs/foundation/eth-address';
import type { AztecAddress } from '@aztec-labs/stdlib/aztec-address';

export interface ResolutionProofInput {
  day: number;
  nonce: number;
  /** The account's resolver shared secret, which the operator opened from the account's handover. */
  sharedSecret: Fr;
  /** The L1 account that owns the name. */
  account: EthAddress;
  userL2Address: AztecAddress;
}

export interface ResolutionProofOptions {
  logger?: (msg: string) => void;
  /** Proving thread count; absent → the bb default (min(16, cores)). */
  threads?: number;
  /** Native `noir-execute` binary solving the witness; absent → the wasm solver bundled with noir_js. */
  noirExecuteBinaryPath?: string;
}

export interface ResolutionProof {
  proof: Buffer;
  publicInputs: `0x${string}`[];
}
