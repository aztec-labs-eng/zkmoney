import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { computeInnerAuthWitHash } from "@aztec/stdlib/auth-witness"

/** Must match QUOTE_DOMAIN_SEPARATOR in FPCMultiAsset main.nr ("FPC" = 0x465043) */
const QUOTE_DOMAIN_SEPARATOR = Fr.fromHexString("0x465043")

export interface QuoteParams {
  fpcAddress: AztecAddress
  acceptedAsset: AztecAddress
  fjFeeAmount: bigint
  aaPaymentAmount: bigint
  validUntil: bigint
  userAddress: AztecAddress
}

/**
 * Signs quote messages for FPCMultiAsset transactions.
 *
 * Quote hash preimage (must match assert_valid_quote in main.nr):
 *   computeInnerAuthWitHash([DOMAIN_SEP, fpc_address, accepted_asset,
 *     fj_fee_amount, aa_payment_amount, valid_until, user_address])
 */
export class QuoteSigner {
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
   * Compute the quote hash matching the contract's hash computation.
   */
  static async computeQuoteHash(params: QuoteParams): Promise<Fr> {
    return computeInnerAuthWitHash([
      QUOTE_DOMAIN_SEPARATOR,
      params.fpcAddress.toField(),
      params.acceptedAsset.toField(),
      new Fr(params.fjFeeAmount),
      new Fr(params.aaPaymentAmount),
      new Fr(params.validUntil),
      params.userAddress.toField(),
    ])
  }

  /**
   * Sign a quote.
   *
   * @returns 64-byte Schnorr signature
   */
  async signQuote(params: QuoteParams): Promise<Buffer> {
    const quoteHash = await QuoteSigner.computeQuoteHash(params)
    const signature = await this.schnorr.constructSignature(quoteHash.toBuffer(), this.privateKey)
    return Buffer.from(signature.toBuffer())
  }
}
