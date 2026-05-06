import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

/**
 * Function selector used as the Poseidon2 domain separator.
 * Must match the global in obsidion_fpc/main.nr.
 */
export const QUOTE_SELECTOR = 0xa2a04078

export interface QuoteParams {
  fpcAddress: AztecAddress
  acceptedAsset: AztecAddress
  fjFeeAmount: bigint
  aaPaymentAmount: bigint
  validUntil: bigint
  userAddress: AztecAddress
}

/**
 * Operator signer for ObsidionFPC quote flow.
 */
export class ObsidionSigner {
  private privateKey: GrumpkinScalar
  private schnorr: Schnorr

  constructor(privateKeyBytes: Buffer) {
    this.privateKey = GrumpkinScalar.fromBuffer(privateKeyBytes)
    this.schnorr = new Schnorr()
  }

  /**
   * Get the Grumpkin public key (x, y as 32-byte Buffers).
   */
  async getPublicKey(): Promise<{ x: Buffer; y: Buffer }> {
    const pubKey = await this.schnorr.computePublicKey(this.privateKey)
    const buf = pubKey.toBuffer()
    return {
      x: Buffer.from(buf.subarray(0, 32)),
      y: Buffer.from(buf.subarray(32, 64)),
    }
  }

  /**
   * Get public key as Fr values (for contract constructor).
   */
  async getPublicKeyFr(): Promise<{ x: Fr; y: Fr }> {
    const pk = await this.getPublicKey()
    return {
      x: Fr.fromBuffer(pk.x),
      y: Fr.fromBuffer(pk.y),
    }
  }

  /**
   * Compute the Poseidon2 hash for a quote.
   * Must match lib.nr's assert_valid_quote with QUOTE_SELECTOR.
   */
  static async computeQuoteHash(params: QuoteParams): Promise<Fr> {
    return poseidon2HashWithSeparator(
      [
        params.fpcAddress.toField(),
        params.acceptedAsset.toField(),
        new Fr(params.fjFeeAmount),
        new Fr(params.aaPaymentAmount),
        new Fr(params.validUntil),
        params.userAddress.toField(),
      ],
      QUOTE_SELECTOR,
    )
  }

  /**
   * Sign a quote.
   *
   * @returns 64-byte Schnorr signature
   */
  async signQuote(params: QuoteParams): Promise<Buffer> {
    const quoteHash = await ObsidionSigner.computeQuoteHash(params)
    const signature = await this.schnorr.constructSignature(quoteHash.toBuffer(), this.privateKey)
    return Buffer.from(signature.toBuffer())
  }
}
