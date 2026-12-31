/**
 * Stands in for `@crate-crypto/node-eth-kzg`, a native Node addon that `@aztec-labs/blob-lib`
 * imports. No wallet flow computes a KZG commitment, so only the EIP-4844 sizes are real.
 */
import { WalletError } from "@obsidion/core/errors"

export const BYTES_PER_FIELD_ELEMENT = 32
export const BYTES_PER_BLOB = 4096 * BYTES_PER_FIELD_ELEMENT
export const BYTES_PER_COMMITMENT = 48

export class DasContextJs {
  static create(_opts?: unknown): DasContextJs {
    throw new WalletError("invariant", "@crate-crypto/node-eth-kzg does not run in a web view")
  }
  private constructor() {}
}
