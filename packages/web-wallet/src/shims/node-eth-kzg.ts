import { WalletError } from "@obsidion/core/errors"

export const BYTES_PER_FIELD_ELEMENT = 32
export const BYTES_PER_BLOB = 4096 * BYTES_PER_FIELD_ELEMENT
export const BYTES_PER_COMMITMENT = 48

export class DasContextJs {
  static create(_opts?: unknown): DasContextJs {
    throw new WalletError(
      "invariant",
      "@crate-crypto/node-eth-kzg is not available in the browser (KZG is server-side)",
    )
  }
  private constructor() {}
}
